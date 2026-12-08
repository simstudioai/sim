/**
 * Base styles for all email templates.
 * Colors are derived from globals.css light mode tokens.
 */

/** Color tokens from globals.css (light mode) */
export const colors = {
  /** Page background, platform `--surface-2` */
  background: '#ffffff',
  /** Body copy and the CTA fill, platform `--text-primary` */
  textPrimary: '#1a1a1a',
  /** De-emphasized text inside a body block, platform `--text-secondary` */
  textSecondary: '#525252',
  /** Footer text, platform `--text-muted` */
  textMuted: '#7a7a7a',
  /** Borders and dividers, platform `--border` */
  border: '#d8d8d8',
  /** Fill for code boxes, platform `--surface-3` */
  surfaceSubtle: '#f7f7f7',
  /** Text on an inverse (dark) fill, e.g. the CTA, platform `--text-inverse` */
  textInverse: '#ffffff',
}

/** Typography settings */
export const typography = {
  /**
   * Mirrors the platform face and its fallback chain
   * (`apps/sim/app/_styles/fonts/season/season.ts`). This matters more than the
   * `<Font>` webfont in `EmailLayout` — Gmail and Outlook strip `@font-face`
   * entirely, so for most recipients the fallback chain IS the rendered font.
   */
  fontFamily:
    "'Season Sans', system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif",
  /**
   * Deliberately brand-free, for emails that must read as typed by a person
   * (the plain founder notes, the agent's thread replies). Carries the same
   * non-brand fallbacks as {@link fontFamily} so Android and Linux clients land
   * on Roboto rather than a generic sans.
   */
  systemFontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  /**
   * `caption`/`base`/`md` are Sim's own scale from the `@theme` block in `app/_styles/globals.css`. `sm` is
   * Tailwind's stock 14px — not a Sim token, but what `text-sm` resolves to in
   * `chipGeometryClass`, so the CTA has to use it.
   */
  fontSize: {
    caption: '12px',
    small: '13px',
    sm: '14px',
    base: '15px',
    md: '16px',
    /**
     * Display figure (OTP code). Deliberately above the platform
     * scale — the app has no headline-numeral token because it has no surface
     * that needs one.
     */
    display: '24px',
  },
  lineHeight: {
    body: '24px',
    caption: '20px',
  },
}

/**
 * Weight scale. The platform allows exactly three steps (400/500/600) — never
 * `bold`, which resolves to 700 and sits off the scale.
 */
export const fontWeight = {
  normal: 400,
  medium: 500,
  semibold: 600,
} as const

/** Platform `--radius` (`rounded-lg`) — the single radius the design system uses. */
const RADIUS = '8px'

/** Spacing values */
const spacing = {
  /** Outer width of the column, gutters included. */
  containerWidth: 568,
  gutter: 24,
  paragraphGap: 16,
}

export const baseStyles = {
  main: {
    backgroundColor: colors.background,
    fontFamily: typography.fontFamily,
    margin: 0,
    padding: 0,
  },

  /** The single column everything sits in. A max width only, so it shrinks to fit a phone. */
  container: {
    maxWidth: `${spacing.containerWidth}px`,
    margin: '0 auto',
    padding: `40px ${spacing.gutter}px`,
  },

  logo: {
    display: 'block',
    margin: '0 0 28px 0',
  },

  /** All body copy, including greetings, notes, and sign-offs */
  paragraph: {
    fontSize: typography.fontSize.base,
    lineHeight: typography.lineHeight.body,
    color: colors.textPrimary,
    fontWeight: fontWeight.normal,
    fontFamily: typography.fontFamily,
    margin: `0 0 ${spacing.paragraphGap}px 0`,
  },

  /**
   * Primary CTA: the platform's primary Chip (`--text-primary` fill, `rounded-lg`,
   * `text-sm`, normal weight), made taller and wider so it is easy to tap.
   */
  button: {
    display: 'inline-block',
    backgroundColor: colors.textPrimary,
    color: colors.textInverse,
    fontWeight: fontWeight.normal,
    fontSize: typography.fontSize.sm,
    lineHeight: '36px',
    padding: '0 14px',
    borderRadius: RADIUS,
    textDecoration: 'none',
    textAlign: 'center' as const,
    margin: '4px 0 20px 0',
    fontFamily: typography.fontFamily,
  },

  /** Link text style - neutral color, so it carries an underline to read as a link */
  link: {
    color: colors.textPrimary,
    fontWeight: fontWeight.normal,
    textDecoration: 'underline',
  },

  footer: {
    borderTop: `1px solid ${colors.border}`,
    margin: '24px 0 0 0',
    padding: '20px 0 0 0',
  },

  /** Muted, since footer links are secondary to the message */
  footerLink: {
    color: colors.textMuted,
    fontWeight: fontWeight.normal,
    textDecoration: 'underline',
    fontFamily: typography.fontFamily,
  },

  footerText: {
    fontSize: typography.fontSize.caption,
    lineHeight: typography.lineHeight.caption,
    color: colors.textMuted,
    fontFamily: typography.fontFamily,
    margin: 0,
  },

  /** Code/OTP container */
  codeContainer: {
    margin: `0 0 ${spacing.paragraphGap}px 0`,
    padding: '12px 16px',
    backgroundColor: colors.surfaceSubtle,
    borderRadius: RADIUS,
    textAlign: 'center' as const,
  },

  /** Code/OTP text */
  code: {
    fontSize: typography.fontSize.display,
    lineHeight: '32px',
    fontWeight: fontWeight.semibold,
    letterSpacing: '3px',
    color: colors.textPrimary,
    fontFamily: typography.fontFamily,
    margin: 0,
  },
}

/** Styles for plain personal emails (no branding, no EmailLayout). */
export const plainEmailStyles = {
  body: {
    fontFamily: typography.systemFontFamily,
    backgroundColor: colors.background,
    margin: '0',
    padding: '0',
  },
  container: {
    maxWidth: '560px',
    margin: '40px auto',
    padding: '0 24px',
  },
  p: {
    fontSize: typography.fontSize.base,
    lineHeight: '1.6',
    color: colors.textPrimary,
    margin: '0 0 16px',
  },
} as const
