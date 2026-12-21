import SiteShell from "@/components/shared/site-shell";
import { Container } from "@/components/ui/container";

// Identical shell and content width to `(root)/layout.tsx` (a test keeps them
// in sync). Deliberately NO `loading.tsx` in this group or on its routes: a
// fallback above the page starts streaming before the page can redirect or
// 404, turning `redirect()` into HTTP 200 + <meta> refresh. The pages place
// their own <Suspense> boundary after those decisions.
export default function CatalogLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <SiteShell>
      <Container className="py-6 sm:py-8 lg:py-10">{children}</Container>
    </SiteShell>
  );
}
