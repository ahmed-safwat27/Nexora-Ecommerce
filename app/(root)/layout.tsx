import Header from "@/components/shared/header";
import Footer from "@/components/footer";
import { Container } from "@/components/ui/container";

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main id="main-content" className="flex-1">
        <Container className="py-6 sm:py-8 lg:py-10">
          {children}
        </Container>
      </main>
      <Footer />
    </div>
  );
}
