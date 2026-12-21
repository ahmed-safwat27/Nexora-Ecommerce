import Link from "next/link";
import { APP_NAME } from "@/lib/constants";
import { getLocale } from "@/lib/i18n-server";
import { getTranslations } from "@/lib/i18n";

// All colors come from the Phase 3A footer tokens, so the footer stays dark in
// both themes. Links keep a comfortable hit area (py-1) and a visible focus ring.
const linkClass =
  "inline-block rounded-sm py-1 text-base text-footer-link transition-colors duration-(--duration-fast) hover:text-footer-link-hover focus-visible:outline-footer-ring";
const headingClass = "text-sm font-semibold uppercase tracking-[0.14em] text-footer-muted";

export default async function Footer() {
  const t = getTranslations(await getLocale());
  const groups = [
    {
      id: "footer-explore",
      title: t.footerExplore,
      links: [
        { href: "/search", label: t.footerShopAll },
        { href: "/categories", label: t.footerCategories },
        { href: "/cart", label: t.footerCart },
      ],
    },
    {
      id: "footer-account",
      title: t.footerAccount,
      links: [
        { href: "/account/orders", label: t.footerOrders },
        { href: "/account/profile", label: t.footerProfile },
      ],
    },
  ];

  return (
    <footer className="mt-16 border-t border-footer-border bg-footer text-footer-foreground">
      <div className="mx-auto w-full max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr] lg:gap-12">
          <div className="space-y-4 sm:col-span-2 lg:col-span-1">
            <p lang="en" className="text-4xl font-black tracking-[-0.08em] sm:text-5xl">NEXORA</p>
            <p className="max-w-md text-base leading-7 text-footer-muted">{t.footerTagline}</p>
          </div>

          {groups.map((group) => (
            <nav key={group.id} aria-labelledby={group.id}>
              <h2 id={group.id} className={headingClass}>{group.title}</h2>
              <ul className="mt-3 flex flex-col items-start">
                {group.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className={linkClass}>{link.label}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>

      <div className="border-t border-footer-border bg-footer-bottom">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-2 px-4 py-4 text-sm text-footer-muted sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>&copy; {new Date().getFullYear()} {APP_NAME}.</p>
          <p>{t.designedForEveryday}</p>
        </div>
      </div>
    </footer>
  );
}
