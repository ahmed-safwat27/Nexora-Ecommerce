import SiteShell from "@/components/shared/site-shell";

// Full-width layout: the page composes its own bands and centered containers.
export default function HomeLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <SiteShell>{children}</SiteShell>;
}
