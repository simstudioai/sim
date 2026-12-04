---
description: Authoring emcn component-library primitives
paths:
  - "packages/emcn/**"
---

# Authoring emcn primitives

Consumer usage of the chip family lives in `sim-styling.md`. Inside the package:

- Compose chip chrome from `chip/chrome.ts` and `chipVariants` (`chip/chip.tsx`); every pill trigger reuses them. Never duplicate a chrome class string: copies go stale. Hand-rolled rows use `chipHoverSurfaceClass`/`chipActiveSurfaceClass`, which are mutually exclusive so a selected row holds its surface through hover.
- Canonical look: normal weight, value text `--text-body`, icons `--text-icon` at 14px, no focus ring (the caret marks focus). `--border-1` in `chrome.ts` is a legacy alias; new code writes `--border`.
- `filled` is reserved for chip fields and triggers, never a `Chip` variant.
- Menus compose `MENU_STYLES` (`dropdown-menu/styles.ts`); inside the package, import shared initialization-time tokens privately to avoid barrel cycles.
- When a consumer needs to change chrome, expose a prop; a consumer reaching for `className` to restyle chrome is the smell.
- `cn()` for a single state toggle, CVA only for genuine multiple variants. Discriminated-union props for modes (`multiple`, the modal field `type`) instead of near-duplicate components.
- Delete legacy variants once migrated, including dead internal CVA arms.
- Keyboard: textareas, native forms, comboboxes, menus, tag inputs, IME composition, and modified Enter keep native Enter behaviour; a native form stays the sole submission path so browser validation isn't bypassed. A safe `dismiss` default never turns Enter in a text field into data loss.
