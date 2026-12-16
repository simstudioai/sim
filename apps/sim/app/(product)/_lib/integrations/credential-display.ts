/** A credential without a description remains identifiable by its stable ID. */
export function credentialDescription(credential: { id: string; description?: string }) {
  return credential.description?.trim() || credential.id
}
