import SiteShell from "@/components/shared/site-shell";
import { Container } from "@/components/ui/container";

// Every route in this group keeps the constrained, padded content width.
// The homepage lives in the sibling `(home)` group and opts out of it.
// Catalog listing routes live in `(catalog)` with an identical layout but no
// `loading.tsx`, so they can redirect/404 with real HTTP statuses.
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <SiteShell>
      <Container className="py-6 sm:py-8 lg:py-10">{children}</Container>
    </SiteShell>
  );
}
