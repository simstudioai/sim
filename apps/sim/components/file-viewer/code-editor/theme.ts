import { registerCustomCSSVariableTheme } from '@pierre/diffs'

/**
 * One syntax theme for both highlighter backends, its colors read from the `--diffs-foreground`,
 * `--diffs-background` and `--diffs-token-*` properties the root declares in registry tokens, so it
 * follows light and dark with the surface it sits on. Pierre refuses a name it already holds, so the
 * registration is a module of its own, which a hot reload of the editor does not run again.
 */
export const CODE_THEME = 'sim-code-editor'
registerCustomCSSVariableTheme(CODE_THEME, {})
