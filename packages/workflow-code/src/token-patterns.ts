/** Token formats whose shape alone marks a credential. */
export const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-|ant-[a-z0-9]+-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bxox[abposre]-[A-Za-z0-9-]{10,}/,
  /** Slack's app-level tokens. */
  /\bxapp-[A-Za-z0-9-]{10,}/,
  /** Long-term access keys, and the temporary ones STS issues. */
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bhf_[A-Za-z0-9]{30,}/,
  /\bnpm_[A-Za-z0-9]{36}/,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
  // Starts only where a run of token characters starts, so a long run of `-eyJ` is scanned once.
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /** PEM private keys, and armored PGP ones (`… PRIVATE KEY BLOCK-----`). */
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/,
  /**
   * The scheme's name is case-insensitive (RFC 6750), but "bearer" also starts ordinary sentences,
   * so another spelling counts only before a token that holds a digit.
   */
  /\bbearer[ \t]+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/i,
]
