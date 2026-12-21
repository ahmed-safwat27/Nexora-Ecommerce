/**
 * Keyboard model for the header search combobox (ARIA 1.2 combobox with a
 * listbox popup, focus staying on the input and `aria-activedescendant`
 * pointing at the active option). Pure, so it is unit-tested.
 *
 * `count` is the number of options (suggestions plus the trailing
 * "view all results" option). Returns the next active index (-1 = none).
 */
export type ComboboxKeyResult = { activeIndex: number; preventDefault: boolean; close?: boolean };

export function getComboboxKeyResult(key: string, activeIndex: number, count: number, expanded: boolean): ComboboxKeyResult {
  if (key === "Escape") return { activeIndex: -1, preventDefault: expanded, close: true };
  if (!expanded || count <= 0) return { activeIndex, preventDefault: false };
  switch (key) {
    case "ArrowDown":
      return { activeIndex: (activeIndex + 1) % count, preventDefault: true };
    case "ArrowUp":
      return { activeIndex: activeIndex <= 0 ? count - 1 : activeIndex - 1, preventDefault: true };
    default:
      return { activeIndex, preventDefault: false };
  }
}
