# EMCN Components Scope

Applies to `packages/emcn/**`. Read `.claude/rules/emcn-components.md` before changing a component (chip chrome sources, component catalogue, modal keyboard defaults, authoring principles); tokens, font weight, and color conventions are in `.claude/rules/sim-styling.md`.

- Consumers import components, `cn`, and tokens from the `@sim/emcn` barrel, icons from `@sim/emcn/icons`, and CSS modules by file path — keep every new export reachable that way.
- Components own their exact geometry tokens (e.g. `Button` uses `rounded-md`) but never their own font-weight: every primitive inherits the document 400 and steps up only deliberately.
- One component per need (the table in `sim-styling.md` → "The sanctioned forms"): extend it with a prop or variant rather than adding a sibling, and delete a variant once nothing uses it.
- Every button-like control applies `focusRingClass` (or `focusRingOutsetClass` on a small thumb) from `chip/chrome.ts` and dims to `opacity-50` when disabled; text fields show no ring.
- TSDoc for public components and APIs.
