# EMCN Components Scope

Applies to `packages/emcn/**`. Read `.claude/rules/emcn-components.md` before changing a component (chip chrome sources, component catalogue, modal keyboard defaults, authoring principles); tokens, font weight, and color conventions are in `.claude/rules/sim-styling.md`.

- Consumers import components, `cn`, and tokens from the `@sim/emcn` barrel, icons from `@sim/emcn/icons`, and CSS modules by file path — keep every new export reachable that way.
- Components own their exact geometry tokens (e.g. `Button` uses `rounded-lg`, the control's 8px) and inherit the document 400 except where the platform steps up to `font-medium`: a list row's title, a page section's or menu group's heading, a dialog's title and field labels.
- One component per need (the table in `sim-styling.md` → "The sanctioned forms"): extend it with a prop or variant rather than adding a sibling, and delete a variant once nothing uses it.
- Every button-like control applies `focusRingClass` (or `focusRingOutsetClass` on a small thumb) from `chip/chrome.ts` and dims to `opacity-40` when disabled; text fields show no ring.
- TSDoc for public components and APIs.
