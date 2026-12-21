# Nexora Intelligence: provider evaluation (input to the owner's decision)

Prepared during AI-1, 2026-12-05. **No provider is selected, recommended or committed to.** The choice, the commercial terms and the data
processing agreement belong to the project owner. The code needs only an adapter file per provider (`lib/intelligence/provider/`), so
this decision does not block or reshape anything built so far.

**Disclosure.** This document was written by an Anthropic model (Claude). Anthropic is one of the candidates. To limit bias, every
provider is held to the same evidence rule below, and no provider is ranked.

## 1. How to read the evidence

Prices and data terms were read from each vendor's own documentation on 2026-12-05 (the OpenAI and Google pages were served from the
fetch tool's stored copies, the OpenAI copy dated 2026-12-04; the Google copy carried no date). Every claim carries a tag:

- **[O]** read on the vendor's official documentation or pricing page in this session.
- **[S]** secondary source only (blog, aggregator, community post); not verified against the vendor.
- **[N]** not verified in this evaluation. These are the open items in section 8.

Vendor price lists change often and several are time-limited promotions; re-check before signing anything.

## 2. Candidates

Direct APIs from Anthropic, OpenAI, Google (Gemini API) and Mistral. Cloud resellers (Amazon Bedrock, Google Cloud, Microsoft Foundry)
were not evaluated in detail; Anthropic's pages state that Claude is also sold through Bedrock, Google Cloud and Foundry **[O]**, and
OpenAI's pricing page states OpenAI models are sold through Amazon Bedrock and Azure **[O]**. They matter mainly for billing,
regions and fallback (section 7). Cohere and open-weight Arabic-centric models were seen in Arabic research (section 3) but not priced.

## 3. Arabic and English quality

- **No vendor documentation can settle this.** Vendors claim multilingual support; none of the pages read publishes an Egyptian-Arabic
  tool-calling evaluation **[O]**.
- Independent work exists but is thin and not directly comparable: a July 2026 preprint with human subject-matter experts found three
  frontier models scored much higher on Egyptian than Iraqi prompts, and that errors on Egyptian prompts were dominated by confident
  hallucination rather than omission **[S: arXiv 2607.00139, 70 Egyptian prompts, three models that do not include every candidate here]**.
  A 2026 dialect-translation study found GPT-5 and Gemini 2.5 Pro strongest among those it tested **[S: arXiv 2605.00119, older generation]**.
  A national Iraqi benchmark reports MSA tests are saturated, with several systems at or near 100 **[S: arXiv 2609.13980]**.
- **Reading:** Modern Standard Arabic is unlikely to separate the candidates; Egyptian dialect, Arabic-English code-switching, product names
  and numerals (Arabic-Indic vs Western digits) are where they will differ, and nobody has published the comparison Nexora needs.
- **Recommendation for the decision:** judge on a Nexora-specific evaluation set, not on vendor claims (section 9).

## 4. Capabilities that the AI-1 pipeline depends on

| Capability | Anthropic | OpenAI | Google (Gemini API) | Mistral |
| --- | --- | --- | --- | --- |
| Tool calling | Yes **[O]**; `tool_use` blocks with typed inputs | Yes **[O]**; function tools with JSON-schema parameters | Yes **[O]**; function calls returned with a unique `id` | Yes **[S]** (function calling, `tool_choice`, `parallel_tool_calls` listed by third parties); GLM-5.4 hosted by Mistral states function calling **[O]** |
| Schema-guaranteed tool arguments | **Strict tool use**: grammar-constrained sampling, "tool inputs match your schema, name always valid" **[O]** | `strict: true` on function definitions **[O]**; Azure notes strict mode is not supported with parallel function calls **[O, Microsoft docs]** | Structured Outputs for final responses **[O]**; combination with tools is a **preview** limited to Gemini 3 models **[O]**; strict argument guarantees for functions **[N]** | JSON mode and structured output **[S]**; strictness **[N]** |
| Structured final output | JSON outputs (`output_config.format`) **[O]** | Structured Outputs / `json_schema` **[O]** | Structured Outputs **[O]** | **[S]** |
| Streaming | **[N]** (widely used, not re-read this session) | Responses API stream events **[S: community guide]** | Interactions API streaming over SSE **[O]** | **[S]** |
| Latency | **[N]**: no official latency figures read for any vendor. Anthropic and OpenAI sell faster tiers at a premium ("Fast mode" 2x price on Opus 5.5 **[O]**; OpenAI Fast roughly 2x Standard **[O]**) | see left | Priority tier at about 1.8x **[O]** | **[N]** |
| Reliability / SLA | rate-limit tiers published; SLAs **[N]** | **[N]** | **[N]** | **[N]** |

**Consequences for Nexora.** The AI-1 pipeline already treats the model as untrusted: arguments are validated by a strict schema on our
side regardless of provider, output is sanitized, and every call is authorized by the backend. Provider-side schema enforcement
therefore reduces retries and wasted cost; it is not a safety dependency. Tool-calling *reliability* (how often the model picks the
right tool with the right arguments, in Arabic) is **unmeasured** for every candidate.

## 5. Current pricing (USD per million tokens, text, standard processing)

| Model | Input | Output | Notes |
| --- | --- | --- | --- |
| Claude Fable 5.2 and Mythos 5.2 (same price) | $8 | $40 | Fable 5.2 generally available; Mythos is limited access **[O]** |
| Claude Opus 5.5 | $4 | $20 | cache hit $0.20 **[O]** |
| **Claude Sonnet 5.5** | **$2** | **$10** | cache hit $0.10; 50% batch discount **[O]** |
| **Claude Haiku 5.5** | **$0.10** (≤100K prompt) | **$0.50** | over 100K: $0.50 / $2.50 **[O]** |
| GPT-6.2 Astra | $8 | $40 | **[O]** |
| **GPT-6.2 Sol** | **$2** | **$10** | cached $0.10 **[O]** |
| GPT-6.1 Terra | $1 | $5 | **[O]** |
| **GPT-6 Luna** | **$0.10** | **$0.50** | **[O]** |
| **Gemini 3.8 Flash** | **$0.75** until 2026-12-31, then **$1.50** | $3.75, then $7.50 | promotional; free tier exists but content is used to improve Google products; paid tier is not **[O]** |
| Gemini 3.5 Flash-Lite | $0.30 | $2.50 | **[O]** |
| **Mistral Small 4** | **$0.15** | **$0.60** | one Mistral page lists $0.10 / $0.30, a conflict to resolve with Mistral **[O/S]** |
| Mistral Large 4 | $0.70 | $2.10 | another listing says $1.36 / $4.18, reconcile before use **[O/S]** |

Add-ons that change real cost: Claude 4.7 and later models use a tokenizer that produces about 30% more tokens for the same text **[O]**
(Arabic token counts must be measured, not assumed); regional or US-only processing carries a 1.1x multiplier at Anthropic and a 10% uplift
at OpenAI and Mistral **[O]**; web search is $10 per 1,000 searches at both Anthropic and OpenAI **[O]**; tool definitions add a few hundred
input tokens per request (286 for Sonnet 5.5 and Haiku 5.5) **[O]**.

**Illustrative workload cost** (arithmetic, not a quote): one chat turn with 3,000 input and 400 output tokens, no caching, no thinking
tokens, one model call. Each tool round adds another call.

| Model | Input | Output | Cost per 1,000 turns |
| --- | --- | --- | --- |
| Claude Sonnet 5.5 | $2.00 | $10.00 | $10.00 |
| Claude Haiku 5.5 | $0.10 | $0.50 | $0.50 |
| GPT-6.2 Sol | $2.00 | $10.00 | $10.00 |
| GPT-6.1 Terra | $1.00 | $5.00 | $5.00 |
| GPT-6 Luna | $0.10 | $0.50 | $0.50 |
| Gemini 3.8 Flash (promo / from 2027) | $0.75 / $1.50 | $3.75 / $7.50 | $3.75 / $7.50 |
| Gemini 3.5 Flash-Lite | $0.30 | $2.50 | $1.90 |
| Mistral Small 4 | $0.15 | $0.60 | $0.69 |
| Mistral Large 4 | $0.70 | $2.10 | $2.94 |

These feed `NEXORA_AI_PRICE_*_MICROS_PER_MTOK` (for example Sonnet 5.5 input $2 per MTok = `2000000` micro-USD): AI-1 already records an estimated
cost per call once a price is configured.

## 6. Data handling and retention

| | Anthropic | OpenAI | Google (Gemini API) | Mistral |
| --- | --- | --- | --- | --- |
| Training on API data | Not by default for commercial/API use **[O]** | Not used unless you opt in (since 2023-03-01) **[O]** | **Paid tier: not used to improve products; free tier: used** **[O]** | Commercial terms: no training on customer data or outputs **[S: reading of terms, 2026-09-25]** |
| Default retention | Standard 30 days for commercial/API **[O]** (stated on Claude Code data page; API retention page covers ZDR) | Abuse-monitoring logs up to 30 days; Responses API application state 30 days by default **[O]** | Interactions stored by default: **55 days paid, 1 day free**, can be disabled **[O]** | API inputs/outputs kept 30 rolling days for abuse monitoring unless ZDR **[S]** |
| Zero data retention | On request, approved per organization; some top models (Fable/Mythos 5.x) require 30-day retention **[O]** | Approved customers; changes endpoint behavior (`store` forced false) **[O]** | **[N]** for Gemini API; enterprise platform offered **[O: tier list]** | On request **[O]** |
| Regions / residency | Global by default; US-only inference option at 1.1x **[O]**; other regions **[N]** | Regional processing endpoints at +10% **[O]**; region list **[N]** | **[N]** | EU endpoint `api.eu.mistral.ai` (and US for some models) at +10% **[O]** |
| Compliance artifacts | Trust Center, DPA, HIPAA-ready configuration **[O]** | BAA and healthcare addendum **[O]** | enterprise tier lists "advanced security & compliance" **[O]** | **[N]** (SOC 2 status "in progress" per a third party **[S]**) |

**Nexora-specific notes.** AI-1 stores conversation text for 30 days and sends only the bounded history window plus the user message to
the provider; it never sends session data, user ids, emails or tool results from earlier turns. Customer messages may still contain
personal data (delivery details typed into chat), so a data-processing agreement is needed. Whether Egypt's personal-data law restricts
sending that data to a provider outside Egypt was **not assessed here**; take legal advice (item 5, section 8).

## 7. Server-side integration complexity, reliability and fallback

- **Integration:** one adapter file implementing `ModelProvider` (`generate`, capabilities), mapping our `ProviderRequest` (system, messages,
  tool descriptors) to the vendor request and the vendor's tool-call blocks to `ProviderResponse`. Our tool descriptors are plain JSON Schema
  (`additionalProperties: false`), which all four vendors accept. Estimated effort per adapter: small (a few hundred lines plus fixtures).
  Credentials are read server-side in the adapter; no client ever sees them.
- **Timeouts and errors:** already handled outside the adapter (hard deadline, error normalization, fixed messages).
- **Fallback:** the interface makes a second provider a configuration change plus one adapter, but AI-1 deliberately has **no automatic retry or
  failover** (a failed turn returns a safe error and stores nothing). Failover across vendors would need an owner decision on sending the same
  customer text to two processors. Reselling clouds give same-model redundancy under one contract (for example Claude via Bedrock/Vertex/Foundry **[O]**).
- **Rate limits:** Anthropic publishes tiered limits **[O]**; others **[N]**. AI-1's own quotas (per-minute, daily per user, daily platform ceiling)
  protect spend regardless.
- **Streaming:** not used by AI-1; the interface advertises the capability so streaming can be added without breaking adapters.

## 8. Open items before a decision can be made

1. Latency and tool-call reliability for each candidate on Egyptian Arabic and English (section 9). **[N]**
2. Streaming status for Anthropic and Mistral confirmed from official docs. **[N]**
3. Reconcile Mistral's conflicting price listings; confirm Gemini API zero-data-retention availability. **[S/N]**
4. Regions: which regions each vendor can guarantee for Nexora (Middle East or EU), and the surcharge. **[N]**
5. Legal review of cross-border transfer of customer personal data under Egyptian law and the chosen vendor's DPA. **[N]**
6. SLAs and support tiers. **[N]**
7. Budget: expected turns per month; tool rounds per turn; target cost per resolved conversation.

## 9. Proposed evaluation method (for the owner to approve; not run)

Build a 50 to 80 prompt set with the store team: Egyptian Arabic, MSA and English; code-switched product names and sizes; ten tool-calling cases
each for the AI-2 tools; ten adversarial prompts (injection through product text and delivery notes). Run each candidate through the existing
`ModelProvider` interface behind a flag in a non-production environment. Score: valid-tool-call rate, correct-tool rate, hallucinated-figure
rate (any number not in a tool result), Arabic quality by two native reviewers, latency p50/p95, cost per resolved turn. Decide on that, not on this document.

## 10. What this document does not do

It does not rank the providers, name a winner, estimate the Arabic quality of any model, or promise that any price will hold.
