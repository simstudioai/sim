/**
 * The trigger setting that decides who supplies a signing secret: with automatic registration on,
 * the provider issues it and every registration replaces it; with it off, a person types it.
 * Dependency-free: the column codec and the browser-reachable workflow comparison both read it.
 */
const SELF_REGISTRATION_SWITCH_ID = 'autoRegister'

/** The field a self-registering trigger's issued secret and a typed one share. */
export const SELF_REGISTERED_SECRET_ID = 'webhookSecret'

/** Whether a trigger whose settings `valueOf` reads registers its own webhook. */
export function registersItself(valueOf: (id: string) => unknown): boolean {
  const value = valueOf(SELF_REGISTRATION_SWITCH_ID)
  return value === true || value === 'true'
}
