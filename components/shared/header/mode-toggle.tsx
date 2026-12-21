'use client';

import { useSyncExternalStore } from 'react';
import { useTheme } from 'next-themes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { buttonVariants } from '@/components/ui/button';
import { MoonIcon, SunIcon, SunMoon } from 'lucide-react';
import { useT } from '@/components/shared/locale-provider';

// The current theme is only knowable after hydration (it depends on
// `localStorage`/`prefers-color-scheme`), so the icon must render a
// neutral placeholder on the server and swap in the real icon on the
// client. `useSyncExternalStore` reports "mounted" without the extra
// render-then-setState-in-an-effect cascade a `useState`/`useEffect` pair
// would cause.
const noopSubscribe = () => () => {};
function useHasMounted() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
}

export default function ModeToggle() {
  const { theme, setTheme } = useTheme();
  const { t } = useT();
  const mounted = useHasMounted();

  const icon = !mounted ? (
    <SunMoon className="size-4" />
  ) : theme === 'dark' ? (
    <MoonIcon className="size-4" />
  ) : theme === 'light' ? (
    <SunIcon className="size-4" />
  ) : (
    <SunMoon className="size-4" />
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t.chooseColorTheme}
        className={buttonVariants({
          variant: 'ghost',
          size: 'icon',
          className: 'pointer-coarse:size-11',
        })}
      >
        {icon}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end">
        {/* Radio items expose the active choice to assistive tech and show a check mark.
            Before hydration the stored theme is unknown, so nothing is pre-selected. */}
        <DropdownMenuRadioGroup
          value={mounted ? (theme ?? 'system') : ''}
          onValueChange={(value) => setTheme(String(value))}
        >
          <DropdownMenuRadioItem value="light">{t.themeLight}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">{t.themeDark}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">{t.themeSystem}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
