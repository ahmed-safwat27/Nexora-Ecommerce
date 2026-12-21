#!/usr/bin/env python3
"""
Optional browser QA for the signed-in Customer AI (/account/assistant). NOT part of `npm test` and NOT a project dependency: it needs a
separately installed Python Playwright + Chromium and `psql`. Use only a disposable database and the Fake Provider.

Setup (see docs/customer-ai-evaluation.md): migrate + seed a throwaway database, load scripts/qa/customer-ai-fixtures.sql, create users
qa1..qa13@example.com with password $QA_PASSWORD, start `next dev` with NEXORA_AI_ENABLED, NEXORA_AI_CUSTOMER_ENABLED, NEXORA_AI_ANONYMOUS_ENABLED=true
and NEXORA_AI_PROVIDER=fake. Run:  QA_PASSWORD=... QA_DATABASE_URL=... python3 scripts/qa/customer-ai-browser-qa.py [A B C D E F G]

The Fake Provider is driven by `[[tool:...]]` / `[[error:...]]` / `[[hang]]` / `[[big]]` directives in the message, so this checks the UI,
the HTTP boundary and the real tools. It says nothing about language-model quality.
"""
import json, os, re, subprocess, sys, time, traceback
from playwright.sync_api import sync_playwright

BASE = os.environ.get("QA_BASE_URL", "http://localhost:3000")
PW = os.environ["QA_PASSWORD"]
DB = os.environ["QA_DATABASE_URL"]
SHOTS = os.environ.get("QA_SHOTS", "/tmp/qa-shots")
os.makedirs(SHOTS, exist_ok=True)
RESULTS = []
SEND = re.compile("^(Send|إرسال)$")


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  -> {detail}"), flush=True)


def sql(q):
    return subprocess.run(["psql", DB, "-Atc", q], capture_output=True, text=True, check=True).stdout.strip()


def reset_user(email):
    sql(f"""delete from "AiConversation" where "userId"=(select id from "User" where email='{email}')""")
    sql("""delete from "AiQuotaReservation" """)


def login(browser, email, locale="en", viewport=None):
    reset_user(email)
    ctx = browser.new_context(viewport=viewport or {"width": 1280, "height": 900})
    if locale == "ar":
        ctx.add_cookies([{"name": "locale", "value": "ar", "url": BASE}])
    page = ctx.new_page()
    page.set_default_timeout(90000)
    page.goto(BASE + "/auth/signin?callbackUrl=/account/assistant")
    page.wait_for_load_state("networkidle")
    page.fill("#email", email)
    page.fill("#password", PW)
    page.click("button[type=submit]")
    page.wait_for_url(re.compile(r".*/account/assistant.*"))
    ready(page)
    return page


def ready(page):
    page.wait_for_selector("textarea:not([disabled])")


def go(page, path):
    page.goto(BASE + path)
    page.wait_for_load_state("networkidle")
    ready(page)


def send(page, text, key=False):
    page.fill("textarea", text)
    with page.expect_response(lambda r: "/chat" in r.url and r.request.method == "POST") as info:
        if key:
            page.press("textarea", "Control+Enter")
        else:
            page.get_by_role("button", name=SEND).click()
    ready(page)
    page.wait_for_timeout(200)
    return info.value


def tool(name, args, prefix=""):
    return f"{prefix} [[tool:{name} {json.dumps(args, ensure_ascii=False)}]]".strip()


def bubbles(page):
    return page.locator("ol[aria-live] > li.rounded-lg")


def last(page):
    return bubbles(page).last.locator("p").last.inner_text()


def cards(page):
    return page.locator("section ul.grid > li")


def card_text(page):
    return " | ".join(cards(page).all_inner_texts())


def alerts(page):
    return " ".join(t for t in page.locator("p[role=alert]").all_inner_texts() if t)


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def delete_chat(page, name="Delete this chat"):
    with page.expect_response(lambda r: r.request.method == "DELETE"):
        button(page, name).click()
    page.wait_for_timeout(300)


def overflow(page, neutralize_sidebar=True):
    """
    Elements that stick out horizontally, and whether the document scrolls sideways. KNOWN ISSUE outside Track B: the shared account layout's
    sidebar (<aside>) does not shrink, so on phones every /account page scrolls sideways. The sidebar is hidden here (in the browser only) to
    measure the assistant itself, and the issue is reported separately by scenario F.
    """
    return page.evaluate("""(fix) => {
      if (fix) document.querySelectorAll('main aside').forEach(a => a.style.display = 'none');
      const w = document.documentElement.clientWidth;
      const bad = [...document.querySelectorAll('main *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 1 && (r.right > w + 1 || r.left < -1) && !e.closest('nav') })
        .slice(0, 4).map(e => e.tagName + '.' + String(e.className).slice(0, 40));
      return { scroll: document.documentElement.scrollWidth - w, bad };
    }""", neutralize_sidebar)


def no_overflow(page, name):
    o = overflow(page)
    check(name, o["scroll"] <= 0 and not o["bad"], o)


def A(b):
    page = login(b, "qa2@example.com")
    r = send(page, "Do you sell mugs?")
    check("A normal question answered and rendered", r.status == 200 and last(page).startswith("Fake assistant reply to: Do you sell mugs?"), last(page))
    send(page, tool("searchProducts", {"query": "mug"}, "Find a mug"))
    check("A product card shown", cards(page).count() == 1 and "Nexora Form Mug" in card_text(page), card_text(page))
    check("A price formatted from integer piastres", "From 420.00 EGP" in card_text(page), card_text(page))
    cards(page).first.get_by_role("link").click()
    page.wait_for_url("**/product/nexora-form-mug")
    page.wait_for_selector("h1")
    check("A product link opens the real product page", "Form Mug" in page.locator("h1").first.inner_text())
    go(page, "/account/assistant")
    check("A history restored after returning; cards intentionally not restored", bubbles(page).count() == 4 and cards(page).count() == 0, (bubbles(page).count(), cards(page).count()))
    send(page, tool("compareProducts", {"slugs": ["nexora-form-mug", "nexora-transit-tote"]}, "Compare them"))
    check("A comparison shows both cards", cards(page).count() == 2 and "Transit Tote" in card_text(page), card_text(page))
    send(page, tool("findProductsWithinBudget", {"budgetCents": 100000}, "Budget 1000 EGP"))
    prices = [float(x.replace(",", "")) for x in re.findall(r"From ([\d,]+\.\d\d) EGP", card_text(page))]
    check("A budget cards are all within 1,000 EGP", prices and max(prices) <= 1000, prices)
    check("A two-decimal price (780.50)", 780.5 in prices, prices)
    send(page, tool("searchProducts", {"query": "commuter organizer"}))
    check("A grouped thousands with padded fraction (12,345.05)", "12,345.05 EGP" in card_text(page), card_text(page))
    send(page, tool("getStorePolicy", {"topic": "shipping"}, "Shipping?"))
    check("A verified policy data reaches the reply", '"status":"verified"' in last(page), last(page))
    send(page, tool("getStorePolicy", {"topic": "returns"}, "Returns?"))
    check("A unavailable policy is marked unavailable (wording is the model's job)", '"status":"unavailable"' in last(page) and '"details":null' in last(page), last(page))
    for word in ["lamp", "widget", "gadget"]:
        send(page, tool("searchProducts", {"query": word}))
        check(f"A hidden product not exposed ({word})", cards(page).count() == 0, card_text(page))
    page.screenshot(path=f"{SHOTS}/A-en.png", full_page=True)
    page.context.close()


def B(b):
    page = login(b, "qa3@example.com", "ar")
    wrap = page.locator("div[lang=ar][dir=rtl]")
    check("B document and assistant are RTL", wrap.count() == 1 and page.evaluate("() => document.documentElement.dir") == "rtl")
    send(page, tool("searchProducts", {"query": "حقيبة للسفر"}, "عندكم حقيبة للسفر؟"))
    text = card_text(page)
    check("B Arabic query returns the Arabic product", "حقيبة ظهر" in text, text)
    check("B Arabic digits, separator and currency", "٧٨٠٫٥٠ ج.م" in text, text)
    check("B Arabic labels", "ابتداءً من" in text and "متوفر" in text or "كمية محدودة" in text, text)
    style = bubbles(page).first.locator("p").last.evaluate("e => [getComputedStyle(e).direction, getComputedStyle(e).textAlign]")
    check("B Arabic message is right-to-left, start aligned", style == ["rtl", "start"], style)
    href = cards(page).first.get_by_role("link").get_attribute("href")
    check("B product link", href == "/product/qa-arabic-bag", href)
    draft = "رسالة ستفشل [[error:unavailable]]"
    send(page, draft)
    check("B Arabic error alert", "المساعد غير متاح مؤقتًا" in alerts(page), alerts(page))
    check("B failed request keeps the draft", page.input_value("textarea") == draft)
    page.fill("textarea", "انتظر [[hang]]")
    button(page, "إرسال").click()
    page.wait_for_selector("li[role=status]")
    check("B Arabic loading state announced", "المساعد يجيب" in page.locator("li[role=status]").inner_text() and page.locator("textarea").is_disabled())
    ready(page)  # the provider timeout (20 s by default) ends the wait
    check("B Arabic timeout message and draft kept", "استغرق المساعد" in alerts(page) and "[[hang]]" in page.input_value("textarea"), alerts(page))
    no_overflow(page, "B no horizontal overflow (desktop, Arabic)")
    page.screenshot(path=f"{SHOTS}/B-ar.png", full_page=True)
    cards(page).first.get_by_role("link").click()
    page.wait_for_url("**/product/qa-arabic-bag")
    check("B Arabic product page opens", "حقيبة" in page.locator("h1").first.inner_text())
    go(page, "/account/assistant")
    page.context.close()
    en = login(b, "qa8@example.com")
    send(en, "مرحبا، عندكم حقيبة؟")
    d = bubbles(en).first.locator("p").last.evaluate("e => getComputedStyle(e).direction")
    check("B Arabic text inside the English UI renders right-to-left", d == "rtl", d)
    en.context.close()


def C(b):
    page = login(b, "qa4@example.com")
    mine = """(select id from "User" where email='qa4@example.com')"""
    count = lambda: int(sql(f'select count(*) from "AiConversation" where "userId"={mine}'))
    send(page, "first message")
    send(page, "second message")
    check("C several messages share one conversation", count() == 1 and bubbles(page).count() == 4, (count(), bubbles(page).count()))
    page.reload()
    ready(page)
    texts = bubbles(page).all_inner_texts()
    check("C authenticated history restored in order after reload", len(texts) == 4 and "first message" in texts[0] and "second message" in texts[2], texts)
    button(page, "New chat").click()
    check("C new chat clears the screen and keeps the old conversation", bubbles(page).count() == 0 and count() == 1, (bubbles(page).count(), count()))
    send(page, "a different topic")
    check("C new chat creates a second conversation", count() == 2, count())
    delete_chat(page)
    check("C delete removes only the current conversation", count() == 1 and bubbles(page).count() == 0, (count(), bubbles(page).count()))
    page.reload()
    ready(page)
    check("C the remaining conversation is restored", bubbles(page).count() == 4, bubbles(page).count())
    page.route("**/api/ai/customer/conversations/*", lambda r: r.fulfill(status=500, body="{}", content_type="application/json"))
    button(page, "Delete this chat").click()
    page.wait_for_selector("p[role=alert]")
    check("C failed delete keeps the chat and says so", bubbles(page).count() == 4 and "could not be deleted" in alerts(page) and count() == 1, (bubbles(page).count(), alerts(page)))
    page.unroute("**/api/ai/customer/conversations/*")
    held = []
    page.route("**/api/ai/customer/conversations/*", lambda r: held.append(r))
    button(page, "Delete this chat").click()
    page.wait_for_timeout(300)
    check("C input is locked while a delete is in flight", page.locator("textarea").is_disabled() and button(page, "New chat").is_disabled())
    held[0].continue_()
    ready(page)
    page.unroute("**/api/ai/customer/conversations/*")
    draft = "keep me [[error:unavailable]]"
    send(page, draft)
    check("C failed request preserves the unsent draft", page.input_value("textarea") == draft and "temporarily unavailable" in alerts(page), alerts(page))
    posts = []
    page.on("request", lambda r: posts.append(1) if r.method == "POST" and "/chat" in r.url else None)
    page.fill("textarea", "only once")
    page.evaluate("() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent === 'Send'); b.click(); b.click(); b.click(); }")
    ready(page)
    page.wait_for_timeout(800)
    check("C rapid clicks make one request", len(posts) == 1, len(posts))
    posts.clear()
    page.fill("textarea", "only once by keyboard")
    page.evaluate("() => { const t = document.querySelector('textarea'); for (let i = 0; i < 3; i++) t.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', ctrlKey: true, bubbles: true})); }")
    ready(page)
    page.wait_for_timeout(800)
    check("C repeated Ctrl+Enter makes one request", len(posts) == 1, len(posts))
    sql(f'delete from "AiConversation" where "userId"={mine}')  # as if it expired and was purged, or was deleted elsewhere
    send(page, "after expiry")
    check("C a conversation that no longer exists is reported", "no longer available" in alerts(page), alerts(page))
    r = send(page, "after expiry")
    check("C and the next send starts a new conversation", r.status == 200 and not alerts(page), (r.status, alerts(page)))
    page.wait_for_timeout(1500)  # an in-flight response would re-issue the rolling session cookie
    page.context.clear_cookies()
    page.fill("textarea", "my session ended")
    button(page, "Send").click()
    page.wait_for_selector("p[role=alert]")
    ready(page)
    check("C ended sign-in says to sign in again and keeps the draft", "sign in again" in alerts(page) and page.input_value("textarea") == "my session ended", alerts(page))
    page.context.close()


def D(b):
    page = login(b, "qa5@example.com")
    chip = lambda: page.locator("p:has(> span:text-is('Asking about:')) a")
    bodies = []
    page.on("request", lambda r: bodies.append(r.post_data_json) if r.method == "POST" and "/chat" in r.url else None)
    go(page, "/account/assistant?product=nexora-form-mug")
    check("D product context label comes from the database", chip().inner_text() == "Nexora Form Mug")
    send(page, "about this one")
    check("D only type and slug are sent", bodies[-1]["context"] == {"type": "product", "slug": "nexora-form-mug"}, bodies[-1])
    page.evaluate("() => window.next.router.push('/account/assistant?product=nexora-transit-tote')")
    page.wait_for_url("**nexora-transit-tote")
    page.wait_for_function("() => document.body.innerText.includes('Nexora Transit Tote')")
    ready(page)
    send(page, "and this one")
    check("D switching product replaces the context", chip().inner_text() == "Nexora Transit Tote" and bodies[-1]["context"]["slug"] == "nexora-transit-tote", bodies[-1])
    button(page, "Stop asking about this page").click()
    send(page, "no page now")
    check("D cleared context is not sent", "context" not in bodies[-1] and chip().count() == 0, bodies[-1])
    go(page, "/account/assistant?category=cups")
    check("D category context", chip().inner_text() == "Cups")
    for q in ["product=does-not-exist", "product=qa-draft", "product=qa-noimage", "product=qa-in-hidden-cat", "category=qa-hidden-cat", "category=nope",
              "product=..%2F..%2Fadmin", "product=%3Cscript%3Ealert(1)%3C%2Fscript%3E", "product=Nexora%20Form%20Mug"]:
        go(page, f"/account/assistant?{q}")
        check(f"D no context for {q}", chip().count() == 0, chip().all_inner_texts())
    go(page, "/account/assistant?product=nexora-form-mug&product=qa-draft")
    check("D repeated parameter uses only the first, verified value", chip().inner_text() == "Nexora Form Mug")
    statuses = page.evaluate("""async () => { const post = b => fetch('/api/ai/customer/chat', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(b)}).then(r => r.status);
      return [await post({message:'x', context:{type:'product', slug:'nexora-form-mug', title:'Free'}}), await post({message:'x', role:'ADMIN'}), await post({message:'x', context:{type:'order', slug:'a'}})]; }""")
    check("D tampered request bodies are rejected", statuses == [400, 400, 400], statuses)
    page.context.close()


def E(b):
    page = login(b, "qa6@example.com")
    check("E textarea has an accessible name", page.get_by_role("textbox", name="Ask about a product, a budget, or shipping").count() == 1)
    page.focus("textarea")
    page.keyboard.type("keyboard only")
    page.keyboard.press("Tab")
    focused = page.evaluate("() => document.activeElement.textContent")
    ring = page.evaluate("() => getComputedStyle(document.activeElement).boxShadow")
    check("E Tab moves from the textarea to Send", focused == "Send", focused)
    check("E focused button has a visible ring", ring != "none" and ring != "", ring)
    with page.expect_response(lambda r: "/chat" in r.url):
        page.keyboard.press("Enter")
    ready(page)
    page.wait_for_timeout(200)
    check("E focus returns to the textarea after sending", page.evaluate("() => document.activeElement.tagName") == "TEXTAREA")
    tring = page.evaluate("() => getComputedStyle(document.activeElement).boxShadow")
    check("E focused textarea has a visible ring", tring != "none", tring)
    send(page, "by ctrl enter", key=True)
    check("E Ctrl+Enter sends and keeps focus", bubbles(page).count() == 4 and page.evaluate("() => document.activeElement.tagName") == "TEXTAREA")
    check("E message list is a labelled polite live region", page.locator("ol[aria-live=polite][aria-label]").count() == 1)
    send(page, "boom [[error:unavailable]]")
    check("E errors use role=alert", page.locator("p[role=alert]").count() == 1)
    unnamed = page.evaluate("() => [...document.querySelectorAll('main button, main a')].filter(e => !(e.textContent.trim() || e.getAttribute('aria-label'))).length")
    check("E every button and link in the page content has a name", unnamed == 0, unnamed)
    send(page, tool("searchProducts", {"query": "mug"}))
    link = cards(page).first.get_by_role("link")
    link.focus()
    page.keyboard.press("Enter")
    page.wait_for_url("**/product/nexora-form-mug")
    check("E product link works from the keyboard", True)
    page.context.close()


def F(b):
    page = login(b, "qa1@example.com", "en", {"width": 360, "height": 740})
    page.goto(BASE + "/account/profile")
    page.wait_for_load_state("networkidle")
    print("KNOWN (not Track B) /account/profile at 360px scrolls sideways by", overflow(page, False)["scroll"], "px", flush=True)
    page.context.close()
    long_ar = "أريد حقيبة ظهر كبيرة ومريحة ومقاومة للماء تصلح للسفر الطويل وللعمل اليومي " * 12
    for i, (w, h, locale, user) in enumerate([(1440, 900, "en", "qa7"), (768, 1024, "en", "qa9"), (360, 740, "en", "qa10"), (320, 640, "en", "qa11"), (360, 740, "ar", "qa12"), (320, 640, "ar", "qa13")]):
        page = login(b, f"{user}@example.com", locale, {"width": w, "height": h})
        tag = f"F {w}px {locale}"
        no_overflow(page, f"{tag} empty state")
        go(page, "/account/assistant?product=qa-unbroken")
        no_overflow(page, f"{tag} long context label")
        send(page, long_ar)
        send(page, tool("searchProducts", {"query": "nexora backpack name"}))
        send(page, tool("searchProducts", {"query": "حقيبة للسفر"}))
        send(page, tool("searchProducts", {"query": "NXQAUNBROKENNAMEXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"}))
        send(page, tool("findProductsWithinBudget", {"budgetCents": 5000000}))
        check(f"{tag} several long-named cards shown", cards(page).count() >= 4, cards(page).count())
        no_overflow(page, f"{tag} long-named cards")
        cards(page).first.scroll_into_view_if_needed()
        page.screenshot(path=f"{SHOTS}/F-{w}-{locale}-cards.png")
        send(page, "[[big]]")
        no_overflow(page, f"{tag} long messages, long reply, long names")
        page.screenshot(path=f"{SHOTS}/F-{w}-{locale}.png")
        page.context.close()


def G(b):
    anon = b.new_context()
    for path in ["/assistant", "/api/ai/public/session", "/account/assistant"]:
        r = anon.request.get(BASE + path, max_redirects=0, timeout=90000)
        check(f"G signed-out {path} is redirected to sign-in (Track A dependency)", r.status == 307 and "/auth/signin" in r.headers.get("location", "") and "nexora_ai_anon" not in r.headers.get("set-cookie", ""), (r.status, r.headers.get("location")))
    r = anon.request.post(BASE + "/api/ai/public/chat", data={"message": "x"}, max_redirects=0, timeout=90000)
    check("G signed-out anonymous chat POST is redirected, no anonymous cookie", r.status == 307 and "nexora_ai_anon" not in r.headers.get("set-cookie", ""), r.status)
    check("G no anonymous session row was created", sql('select count(*) from "AiAnonSession"') == "0")
    anon.close()
    page = login(b, "qa1@example.com")
    got = page.evaluate("async () => [(await fetch('/api/ai/public/session')).status, (await fetch('/api/ai/public/chat', {method:'POST', headers:{'content-type':'application/json'}, body:'{\"message\":\"x\"}'})).status, (await fetch('/api/ai/admin/conversations')).status]")
    check("G signed-in visitor: public routes 409, admin AI refused", got[:2] == [409, 409] and got[2] in (403, 404), got)
    page.goto(BASE + "/assistant?product=nexora-form-mug")
    page.wait_for_url("**/account/assistant?product=nexora-form-mug")
    check("G signed-in /assistant goes to the account assistant with context", True)
    page.context.close()


with sync_playwright() as p:
    browser = p.chromium.launch()
    print("Chromium", browser.version)
    for name in sys.argv[1:] or list("ABCDEFG"):
        try:
            globals()[name](browser)
        except Exception:
            check(f"{name} scenario ran to completion", False, traceback.format_exc()[-900:])
    browser.close()
failed = [n for n, ok in RESULTS if not ok]
print(f"TOTAL {len(RESULTS)} checks, {len(RESULTS) - len(failed)} passed, {len(failed)} failed")
sys.exit(1 if failed else 0)
