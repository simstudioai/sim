/**
 * The platform's strong ease-out, as a framer-motion cubic-bezier. The same curve
 * is the `--ease-out` theme token in `globals.css`, so the Tailwind `ease-out`
 * utility and a framer transition using this constant move identically.
 */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const

/**
 * The platform's ease-in-out, for something already on screen that moves or resizes (a tab's
 * indicator, a toast settling into its stack, a number rolling), as a framer-motion cubic-bezier.
 * The same curve is the `--ease-in-out` theme token in `globals.css` (the `ease-in-out` utility).
 *
 * @public The `raw-easing` audit names it as the replacement for a literal curve in `apps/*`.
 */
export const EASE_IN_OUT = [0.2, 0, 0, 1] as const

let reducedMotionQuery: MediaQueryList | null = null

/**
 * Whether the user has asked for reduced motion, read at the moment of use, for
 * event handlers and imperative calls. A render that depends on it uses
 * `usePrefersReducedMotion`. The query list is created once and its `matches`
 * stays live, so this is cheap enough for a pointer-move handler.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  reducedMotionQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)')
  return reducedMotionQuery.matches
}

/**
 * The `behavior` for a programmatic scroll the user did not start with a key:
 * `'smooth'`, or `'auto'` when they have asked for reduced motion. An explicit
 * `behavior: 'smooth'` overrides the global reduced-motion `scroll-behavior` rule,
 * so every smooth scroll goes through here. A scroll that follows a keypress
 * (arrowing through a list) passes no `behavior` at all and lands instantly.
 */
export function smoothScrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth'
}
