# EMCN Components Scope

Applies to `packages/emcn-legacy/**`. Read the Library and Styling sections of `.agents/skills/implement-platform/references/legacy.md` before changing a component (chip chrome sources, component catalogue, modal keyboard defaults, authoring principles, tokens, font weight and color).

- Consumers import components, `cn`, and tokens from the `@sim/emcn-legacy` barrel, icons from `@sim/emcn-legacy/icons`, and CSS modules by file path. The library is maintained, not extended: add no exports, and delete one nothing imports.
- Components own their exact geometry tokens (e.g. `Button` uses `rounded-[5px]`) but never their own font-weight: every primitive inherits the document 400 and steps up only deliberately.
- TSDoc for public components and APIs.
