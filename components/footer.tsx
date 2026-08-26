import Link from "next/link";
import { APP_NAME } from "@/lib/constants";

export default function Footer() {
  return (
    <footer className="mt-16 border-t border-white/10 bg-[#0d0d0f] text-white">
      <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 py-10">
        <div className="grid gap-10 md:grid-cols-[1.5fr_0.8fr_0.8fr] md:items-start">
          <div className="space-y-5">
            <p className="text-4xl font-black tracking-[-0.08em] sm:text-5xl">NEXORA</p>
            <p className="max-w-md text-base leading-7 text-zinc-300">
              Expressive, useful objects for everyday life—presented with clarity, not noise.
            </p>
          </div>

          <div>
            <h2 className="text-lg font-semibold text-white">Explore</h2>
            <nav className="mt-4 flex flex-col items-start gap-3 text-base text-zinc-300">
              <Link href="/search" className="transition hover:text-white">
                Shop all
              </Link>
              <Link href="/categories" className="transition hover:text-white">
                Categories
              </Link>
              <Link href="/cart" className="transition hover:text-white">
                Cart
              </Link>
            </nav>
          </div>

          <div>
            <h2 className="text-lg font-semibold text-white">Account</h2>
            <nav className="mt-4 flex flex-col items-start gap-3 text-base text-zinc-300">
              <Link href="/account/orders" className="transition hover:text-white">
                Orders
              </Link>
              <Link href="/account/profile" className="transition hover:text-white">
                Profile
              </Link>
            </nav>
          </div>
        </div>
      </div>

      <div className="border-t border-white/10 bg-[#0b0b0d]">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-2 px-4 py-4 text-sm text-zinc-400 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>
            &copy; {new Date().getFullYear()} {APP_NAME}.
          </p>
          <p>Designed for everyday expression.</p>
        </div>
      </div>
    </footer>
  );
}
