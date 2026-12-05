/** Masks an address as `b***@example.com` so a forwarded link never reveals who it was for. */
export function maskEnrollmentEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***${email.slice(at)}`
}
