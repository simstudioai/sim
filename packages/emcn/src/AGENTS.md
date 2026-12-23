# EMCN Components Scope

Applies to `packages/emcn/**`. Read `.claude/rules/emcn-components.md` before changing a component (chip chrome sources, component catalogue, modal keyboard defaults, authoring principles); tokens, font weight, and color conventions are in `.claude/rules/sim-styling.md`.

- Components own their exact geometry tokens (e.g. `Button` uses `rounded-lg`, the control's 8px) and inherit the document 400 except where the platform steps up to `font-medium`: an activity row's title at `density='regular'`, a page section's or menu group's heading, a dialog's title and field labels.
- TSDoc for public components and APIs.
