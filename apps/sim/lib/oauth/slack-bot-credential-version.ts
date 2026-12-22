import { sha256Hex } from '@sim/security/hash'

/** Referenced app rotations invalidate queued work along with bot-token rotations. */
export function slackBotCredentialVersion(encryptedToken: string, appRevision?: string) {
  return sha256Hex(appRevision ? `${encryptedToken}:${appRevision}` : encryptedToken)
}
