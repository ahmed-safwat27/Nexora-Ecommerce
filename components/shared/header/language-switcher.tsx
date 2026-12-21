'use client';

import { useState, useTransition } from 'react';
import { GlobeIcon, AlertCircleIcon } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { buttonVariants } from '@/components/ui/button';
import { getTranslations, type Locale } from '@/lib/i18n';
import { useRouter } from 'next/navigation';

interface LanguageOption {
  locale: Locale;
  nativeLabel: string;
}

// Each language is always shown in its own script so it stays recognisable
// regardless of the interface language currently active.
const languages: LanguageOption[] = [
  { locale: 'en', nativeLabel: 'English' },
  { locale: 'ar', nativeLabel: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629' },
];

/**
 * `locale` comes from the server (cookie read in the root layout/header), so
 * the first client render always matches the server HTML - no hydration
 * mismatch and no reliance on `document.documentElement.lang`.
 */
export default function LanguageSwitcher({ locale }: { locale: Locale }) {
  const router = useRouter();
  const t = getTranslations(locale);
  const [isPending, startTransition] = useTransition();
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changingLocale, setChangingLocale] = useState<Locale | null>(null);
  // Controlled so the menu stays open while saving and on failure (the error is
  // rendered inside it), and closes once the change succeeded.
  const [open, setOpen] = useState(false);

  const isChanging = isSaving || isPending;
  const currentLanguage = languages.find((l) => l.locale === locale) ?? languages[0];

  async function handleLocaleChange(newLocale: Locale) {
    if (newLocale === locale || isChanging) return;
    setError(null);
    setChangingLocale(newLocale);
    setIsSaving(true);

    try {
      const response = await fetch('/api/locale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: newLocale }),
      });
      const data = await response.json().catch(() => null);

      if (response.ok && data?.success === true && data?.locale === newLocale) {
        // Keep the "changing" state until the refreshed server tree arrives.
        setOpen(false);
        startTransition(() => router.refresh());
      } else {
        setError(t.languageChangeFailed);
      }
    } catch {
      setError(t.languageNetworkError);
    } finally {
      setIsSaving(false);
      setChangingLocale(null);
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        aria-label={t.chooseLanguage}
        aria-busy={isChanging}
        className={buttonVariants({ variant: 'ghost', size: 'icon', className: 'pointer-coarse:size-11' })}
        title={currentLanguage.nativeLabel}
      >
        <GlobeIcon className="size-4" />
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-40">
        {error ? (
          <>
            <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs text-destructive-text" role="alert">
              <AlertCircleIcon className="size-3" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {languages.map((lang) => (
          <DropdownMenuItem
            key={lang.locale}
            lang={lang.locale}
            onClick={() => handleLocaleChange(lang.locale)}
            closeOnClick={false}
            className={locale === lang.locale ? 'bg-muted' : ''}
            aria-current={locale === lang.locale ? 'true' : undefined}
            disabled={isChanging}
          >
            <div className="flex w-full items-center justify-between gap-3">
              <span>{lang.nativeLabel}</span>
              {isChanging && changingLocale === lang.locale ? (
                <span className="text-xs text-muted-foreground">{t.languageChanging}</span>
              ) : locale === lang.locale ? (
                <span className="text-xs text-muted-foreground">{t.languageCurrent}</span>
              ) : null}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
