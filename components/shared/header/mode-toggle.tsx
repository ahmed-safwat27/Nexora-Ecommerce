'use client';

import { useSyncExternalStore } from 'react';
import { useTheme } from 'next-themes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { buttonVariants } from '@/components/ui/button';
import { MoonIcon, SunIcon, SunMoon } from 'lucide-react';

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
        aria-label="Choose color theme"
        className={buttonVariants({
          variant: 'ghost',
          size: 'icon',
        })}
      >
        {icon}
      </DropdownMenuTrigger>

      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => setTheme('light')}>
          Light
        </DropdownMenuItem>

        <DropdownMenuItem onClick={() => setTheme('dark')}>
          Dark
        </DropdownMenuItem>

        <DropdownMenuItem onClick={() => setTheme('system')}>
          System
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
