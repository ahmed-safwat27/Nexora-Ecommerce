import { Skeleton } from "@/components/ui/skeleton";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
export default async function LoadingPage() { const t = getTranslations(await getLocale()); return <div className="mx-auto grid min-h-[60vh] w-full max-w-7xl place-items-center p-6" aria-busy="true"><div className="w-full max-w-xl space-y-4 text-center"><p className="text-2xl font-black tracking-tight">NEXORA</p><Skeleton className="mx-auto h-2 w-40" /><span role="status" className="sr-only">{t.loadingNexora}</span></div></div>; }
