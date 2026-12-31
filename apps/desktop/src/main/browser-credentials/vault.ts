import type { BrowserCredentialMetadata } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { safeStorage } from 'electron'
import {
  FileResourceLimitError,
  readFileWithinLimit,
  removeFileIfPresent,
  writeJsonFileAtomically,
} from '@/main/atomic-json-file'
import {
  isSameSiteOrigin,
  normalizeOrigin,
  normalizeUsername,
  registrableDomain,
} from '@/main/browser-credentials/origin'
import {
  MAX_CREDENTIAL_ORIGIN_LENGTH,
  MAX_LOGIN_NAME_LENGTH,
  MAX_SECRET_VALUE_LENGTH,
} from '@/shared/browser-credentials'

/**
 * The encrypted credential store.
 *
 * The whole record set is encrypted as one blob with Electron `safeStorage`
 * (Keychain on macOS, DPAPI on Windows) and written atomically. On macOS the file is owner-only
 * (0600); Windows ignores POSIX modes, so there the protection is DPAPI's per-user key plus the
 * ACL on the user's profile folder. There is no plaintext fallback: when OS-backed encryption is unavailable the vault
 * reports itself unavailable and refuses to store anything, because a password
 * file Sim cannot encrypt is worse than a feature the user does not get.
 *
 * Records are decrypted per operation rather than cached. The data is small and
 * local, and not holding a decrypted password list in memory for the life of
 * the process is worth far more than the saved microseconds.
 *
 * Per-site choices live beside it in a second file sealed the same way: the
 * sites the user said never to save, and the logins the agent may use. They
 * are kept apart so the credential file keeps the exact shape older builds
 * read, and losing them only ever means being asked again.
 */

const VAULT_VERSION = 1
const MAX_VAULT_FILE_BYTES = 64 * 1024 * 1024
const MAX_VAULT_PAYLOAD_BYTES = 45 * 1024 * 1024
const MAX_CREDENTIAL_RECORDS = 50_000
const MAX_CREDENTIAL_ID_LENGTH = 128
const MAX_CREDENTIAL_ICON_LENGTH = 2 * 1024 * 1024
const MAX_CREDENTIAL_TIMESTAMP_LENGTH = 64
const MAX_SITE_CHOICES = 10_000
const MAX_SITE_CHOICES_FILE_BYTES = 4 * 1024 * 1024
const logger = createLogger('BrowserCredentialVault')

export interface CredentialRecord {
  id: string
  origin: string
  username: string
  password: string
  /** The site's own icon as a `data:` URL, copied from the source browser. */
  icon?: string
  createdAt: string
  updatedAt: string
  /**
   * When the source browser last changed this password, when it said. Absent
   * on records imported before this was kept, whose `updatedAt` is only when
   * Sim imported them.
   */
  passwordChangedAt?: string
  source: 'chrome' | 'manual'
}

/** A login the user let the agent fill on its own site. */
export interface AgentSignInGrant {
  origin: string
  credentialId: string
}

interface SiteChoices {
  neverSave: string[]
  agentSignIn: AgentSignInGrant[]
}

/** Whether a typed login is new to the vault, a changed password, or already saved. */
export type LoginSaveState = 'new' | 'update' | 'saved'

/** How an import should treat a credential that already exists. */
export type ConflictPolicy = 'keep-existing' | 'replace'

export interface ImportCandidate {
  origin: string
  username: string
  password: string
  icon?: string
  /** When the source last changed this password (ISO); absent when it does not say. */
  modifiedAt?: string
}

export interface ImportOutcome {
  added: number
  updated: number
  skipped: number
}

interface EncryptedVaultEnvelope {
  version: typeof VAULT_VERSION
  ciphertext: string
}

interface EncryptionProvider {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

function isCredentialRecord(value: unknown): value is CredentialRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    record.id.length <= MAX_CREDENTIAL_ID_LENGTH &&
    typeof record.origin === 'string' &&
    record.origin.length > 0 &&
    record.origin.length <= MAX_CREDENTIAL_ORIGIN_LENGTH &&
    normalizeOrigin(record.origin) === record.origin &&
    typeof record.username === 'string' &&
    record.username.length <= MAX_LOGIN_NAME_LENGTH &&
    typeof record.password === 'string' &&
    record.password.length > 0 &&
    record.password.length <= MAX_SECRET_VALUE_LENGTH &&
    (record.icon === undefined ||
      (typeof record.icon === 'string' && record.icon.length <= MAX_CREDENTIAL_ICON_LENGTH)) &&
    typeof record.createdAt === 'string' &&
    record.createdAt.length <= MAX_CREDENTIAL_TIMESTAMP_LENGTH &&
    Number.isFinite(Date.parse(record.createdAt)) &&
    typeof record.updatedAt === 'string' &&
    record.updatedAt.length <= MAX_CREDENTIAL_TIMESTAMP_LENGTH &&
    Number.isFinite(Date.parse(record.updatedAt)) &&
    (record.passwordChangedAt === undefined ||
      (typeof record.passwordChangedAt === 'string' &&
        record.passwordChangedAt.length <= MAX_CREDENTIAL_TIMESTAMP_LENGTH &&
        Number.isFinite(Date.parse(record.passwordChangedAt)))) &&
    (record.source === 'chrome' || record.source === 'manual')
  )
}

/**
 * A source's own change time for an imported password, or null when it gave
 * none or an unusable one. A time in the future is not trusted: it would let
 * that copy win every later conflict.
 */
function importedChangeTime(modifiedAt: string | undefined, now: Date): number | null {
  if (modifiedAt === undefined) return null
  const time = Date.parse(modifiedAt)
  return Number.isFinite(time) && time <= now.getTime() ? time : null
}

/**
 * Whether an import dated `incoming` may replace a different saved password.
 * Only a dated password can: one with no date is no evidence of being newer.
 * A saved password with no change date yields to any dated one, which is how
 * `replace` behaved before change dates were kept.
 */
function replacesSavedPassword(incoming: number | null, saved: string | undefined): boolean {
  if (incoming === null) return false
  return saved === undefined || incoming > Date.parse(saved)
}

function isSiteChoices(value: unknown): value is SiteChoices {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { neverSave, agentSignIn } = value as Record<string, unknown>
  const isOrigin = (origin: unknown) =>
    typeof origin === 'string' &&
    origin.length <= MAX_CREDENTIAL_ORIGIN_LENGTH &&
    normalizeOrigin(origin) === origin
  return (
    Array.isArray(neverSave) &&
    neverSave.length <= MAX_SITE_CHOICES &&
    neverSave.every(isOrigin) &&
    Array.isArray(agentSignIn) &&
    agentSignIn.length <= MAX_SITE_CHOICES &&
    agentSignIn.every(
      (grant) =>
        grant &&
        typeof grant === 'object' &&
        isOrigin((grant as AgentSignInGrant).origin) &&
        typeof (grant as AgentSignInGrant).credentialId === 'string' &&
        (grant as AgentSignInGrant).credentialId.length <= MAX_CREDENTIAL_ID_LENGTH
    )
  )
}

function byOriginThenUsername(
  left: { origin: string; username: string },
  right: { origin: string; username: string }
): number {
  return compareStrings(left.origin, right.origin) || compareStrings(left.username, right.username)
}

function toMetadata(record: CredentialRecord): BrowserCredentialMetadata {
  return {
    id: record.id,
    origin: record.origin,
    username: record.username,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    source: record.source,
    ...(record.icon ? { icon: record.icon } : {}),
  }
}

export class CredentialVault {
  /**
   * The tail of this instance's mutation queue.
   *
   * Vault updates are read-modify-write operations. Atomic file replacement
   * prevents torn writes, but without serialization two overlapping mutations
   * can both read the same snapshot and the later rename silently discards the
   * earlier result. Keeping the tail resolved after failures also ensures one
   * failed disk write does not permanently poison subsequent mutations.
   */
  private mutationTail: Promise<void> = Promise.resolve()
  private persistenceState: 'unknown' | 'writable' | 'blocked' = 'unknown'
  private readonly choicesPath: string

  constructor(
    private readonly filePath: string,
    private readonly encryption: EncryptionProvider = safeStorage,
    private readonly now: () => Date = () => new Date()
  ) {
    this.choicesPath = `${filePath.replace(/\.json$/, '')}-sites.json`
  }

  private serializeMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(mutation)
    this.mutationTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  /**
   * Whether credentials can be stored at all. The UI must hide or disable
   * password features when this is false rather than degrading to plaintext.
   */
  isAvailable(): boolean {
    // Guarded: on a Linux box with no keyring this throws rather than
    // returning false, and an unguarded call propagated out of a password
    // import. The site directory has always defended against it; this did not.
    try {
      return this.persistenceState !== 'blocked' && this.encryption.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  /**
   * Decrypted records. Private on purpose — nothing outside this class should
   * hold a list of passwords, and callers get metadata instead.
   */
  private async read(): Promise<CredentialRecord[]> {
    if (!this.isAvailable()) return []
    try {
      const raw = JSON.parse(
        (await readFileWithinLimit(this.filePath, MAX_VAULT_FILE_BYTES)).toString('utf8')
      ) as Partial<EncryptedVaultEnvelope> | undefined
      if (raw?.version !== VAULT_VERSION || typeof raw.ciphertext !== 'string') {
        this.blockPersistence('invalid-envelope')
        return []
      }
      const decrypted = this.encryption.decryptString(Buffer.from(raw.ciphertext, 'base64'))
      if (Buffer.byteLength(decrypted, 'utf8') > MAX_VAULT_PAYLOAD_BYTES) {
        this.blockPersistence('resource-limit')
        return []
      }
      const parsed = JSON.parse(decrypted) as unknown
      if (
        !Array.isArray(parsed) ||
        parsed.length > MAX_CREDENTIAL_RECORDS ||
        !parsed.every(isCredentialRecord)
      ) {
        this.blockPersistence('invalid-payload')
        return []
      }
      this.persistenceState = 'writable'
      return parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.persistenceState = 'writable'
        return []
      }
      if (error instanceof FileResourceLimitError) {
        this.blockPersistence('resource-limit')
        return []
      }
      this.blockPersistence('read-failed')
      return []
    }
  }

  private blockPersistence(
    reason: 'invalid-envelope' | 'invalid-payload' | 'read-failed' | 'resource-limit'
  ): void {
    if (this.persistenceState !== 'blocked') {
      logger.warn('Credential vault persistence is unavailable', { reason })
    }
    this.persistenceState = 'blocked'
  }

  private async write(records: CredentialRecord[]): Promise<boolean> {
    if (!this.isAvailable()) return false
    const payload = JSON.stringify(records)
    if (Buffer.byteLength(payload, 'utf8') > MAX_VAULT_PAYLOAD_BYTES) return false
    const envelope: EncryptedVaultEnvelope = {
      version: VAULT_VERSION,
      ciphertext: this.encryption.encryptString(payload).toString('base64'),
    }
    await writeJsonFileAtomically(this.filePath, envelope)
    return true
  }

  /** Every stored credential, without passwords, by site then username. */
  async list(): Promise<BrowserCredentialMetadata[]> {
    return (await this.read()).map(toMetadata).sort(byOriginThenUsername)
  }

  /** Credentials whose origin exactly matches `origin`, without passwords. */
  async listForOrigin(origin: string): Promise<BrowserCredentialMetadata[]> {
    const normalized = normalizeOrigin(origin)
    if (normalized === null) return []
    return (await this.read())
      .filter((record) => record.origin === normalized)
      .map(toMetadata)
      .sort(byOriginThenUsername)
  }

  /**
   * Credentials for `origin`, without passwords, in one read: its own, and
   * those saved for another host on the same registrable domain. The second
   * are never the default choice: the picker shows them apart, labeled with
   * the host they were saved for.
   */
  async matchesFor(
    origin: string
  ): Promise<{ exact: BrowserCredentialMetadata[]; sameSite: BrowserCredentialMetadata[] }> {
    const normalized = normalizeOrigin(origin)
    if (normalized === null) return { exact: [], sameSite: [] }
    const domain = registrableDomain(normalized)
    const records = await this.read()
    const pick = (match: (record: CredentialRecord) => boolean) =>
      records.filter(match).map(toMetadata).sort(byOriginThenUsername)
    return {
      exact: pick((record) => record.origin === normalized),
      sameSite:
        domain === null
          ? []
          : pick(
              (record) =>
                record.origin !== normalized &&
                record.origin.endsWith(domain) &&
                registrableDomain(record.origin) === domain
            ),
    }
  }

  /**
   * The username and password for one credential.
   *
   * Main-process only, and only for an authorized fill. These values must
   * never be returned through the preload bridge, written to a log, put on a
   * span, or persisted anywhere outside this vault.
   */
  async readForFill(
    id: string,
    origin: string,
    sameSite = false
  ): Promise<{ username: string; password: string } | null> {
    const normalized = normalizeOrigin(origin)
    if (normalized === null) return null
    // The origin is re-checked here, at the last moment before plaintext is
    // produced, so a stale or swapped id cannot pull a password for a site
    // other than the one the fill was authorized against. A same-site login
    // passes only when the user picked it from the labeled same-site section.
    const record = (await this.read()).find(
      (candidate) =>
        candidate.id === id &&
        (candidate.origin === normalized ||
          (sameSite && isSameSiteOrigin(normalized, candidate.origin)))
    )
    return record ? { username: record.username, password: record.password } : null
  }

  /** How a login the user just typed compares with what the vault holds. */
  async loginSaveState(
    origin: string,
    username: string,
    password: string
  ): Promise<LoginSaveState> {
    const normalized = normalizeOrigin(origin)
    const name = normalizeUsername(username)
    const existing = (await this.read()).find(
      (record) => record.origin === normalized && record.username === name
    )
    if (!existing) return 'new'
    return existing.password === password ? 'saved' : 'update'
  }

  /**
   * Saves a login the user typed and chose to keep, adding it or replacing the
   * password of the same site and username. False when nothing could be stored.
   */
  async saveLogin(origin: string, username: string, password: string): Promise<boolean> {
    return this.serializeMutation(async () => {
      const normalized = normalizeOrigin(origin)
      const name = normalizeUsername(username)
      if (
        !this.isAvailable() ||
        normalized === null ||
        normalized.length > MAX_CREDENTIAL_ORIGIN_LENGTH ||
        name.length > MAX_LOGIN_NAME_LENGTH ||
        password.length === 0 ||
        password.length > MAX_SECRET_VALUE_LENGTH
      )
        return false
      const records = await this.read()
      if (!this.isAvailable()) return false
      const timestamp = this.now().toISOString()
      const existing = records.find(
        (record) => record.origin === normalized && record.username === name
      )
      if (existing) {
        if (existing.password === password) return true
        existing.password = password
        existing.updatedAt = timestamp
        existing.passwordChangedAt = timestamp
        existing.source = 'manual'
      } else {
        if (records.length >= MAX_CREDENTIAL_RECORDS) return false
        records.push({
          id: generateId(),
          origin: normalized,
          username: name,
          password,
          createdAt: timestamp,
          updatedAt: timestamp,
          passwordChangedAt: timestamp,
          source: 'manual',
        })
      }
      return this.write(records)
    })
  }

  /**
   * The user's per-site choices. An unreadable file reads as none: the only
   * cost is being asked again, and the next write replaces it.
   */
  private async readChoices(): Promise<SiteChoices> {
    const empty: SiteChoices = { neverSave: [], agentSignIn: [] }
    if (!this.isAvailable()) return empty
    try {
      const raw = JSON.parse(
        (await readFileWithinLimit(this.choicesPath, MAX_SITE_CHOICES_FILE_BYTES)).toString('utf8')
      ) as Partial<EncryptedVaultEnvelope> | undefined
      if (raw?.version !== VAULT_VERSION || typeof raw.ciphertext !== 'string') return empty
      const parsed = JSON.parse(
        this.encryption.decryptString(Buffer.from(raw.ciphertext, 'base64'))
      ) as unknown
      return isSiteChoices(parsed) ? parsed : empty
    } catch {
      return empty
    }
  }

  private async updateChoices(update: (choices: SiteChoices) => SiteChoices): Promise<boolean> {
    return this.serializeMutation(async () => {
      if (!this.isAvailable()) return false
      const next = update(await this.readChoices())
      if (next.neverSave.length > MAX_SITE_CHOICES || next.agentSignIn.length > MAX_SITE_CHOICES)
        return false
      const envelope: EncryptedVaultEnvelope = {
        version: VAULT_VERSION,
        ciphertext: this.encryption.encryptString(JSON.stringify(next)).toString('base64'),
      }
      // Never written larger than it may be read back, or every choice would be lost.
      if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_SITE_CHOICES_FILE_BYTES)
        return false
      await writeJsonFileAtomically(this.choicesPath, envelope)
      return true
    })
  }

  /** Sites the user asked never to be offered a save for. */
  async listNeverSave(): Promise<string[]> {
    return [...(await this.readChoices()).neverSave].sort(compareStrings)
  }

  async isNeverSave(origin: string): Promise<boolean> {
    const normalized = normalizeOrigin(origin)
    return normalized !== null && (await this.readChoices()).neverSave.includes(normalized)
  }

  async setNeverSave(origin: string, never: boolean): Promise<boolean> {
    const normalized = normalizeOrigin(origin)
    if (normalized === null) return false
    return this.updateChoices((choices) => ({
      ...choices,
      neverSave: [
        ...choices.neverSave.filter((saved) => saved !== normalized),
        ...(never ? [normalized] : []),
      ],
    }))
  }

  /**
   * Logins the agent may fill, joined to the credentials that still exist, so
   * a deleted login's grant disappears with it.
   */
  async listAgentSignIns(): Promise<Array<AgentSignInGrant & { username: string }>> {
    const [choices, records] = await Promise.all([this.readChoices(), this.read()])
    const byId = new Map(records.map((record) => [record.id, record]))
    return choices.agentSignIn
      .flatMap((grant) => {
        const record = byId.get(grant.credentialId)
        return record && record.origin === grant.origin
          ? [{ ...grant, username: record.username }]
          : []
      })
      .sort(byOriginThenUsername)
  }

  /** Ids of the logins the agent may fill on `origin`. */
  async agentGrantsFor(origin: string): Promise<Set<string>> {
    return new Set(
      (await this.readChoices()).agentSignIn
        .filter((grant) => grant.origin === origin)
        .map((grant) => grant.credentialId)
    )
  }

  /** Drops every agent sign-in with a login, once the login itself is deleted. */
  async dropAgentSignIns(credentialId: string): Promise<boolean> {
    return this.updateChoices((choices) => ({
      ...choices,
      agentSignIn: choices.agentSignIn.filter((grant) => grant.credentialId !== credentialId),
    }))
  }

  async setAgentSignIn(grant: AgentSignInGrant, allowed: boolean): Promise<boolean> {
    const origin = normalizeOrigin(grant.origin)
    if (origin === null) return false
    const matches = (candidate: AgentSignInGrant) =>
      candidate.origin === origin && candidate.credentialId === grant.credentialId
    return this.updateChoices((choices) => ({
      ...choices,
      agentSignIn: [
        ...choices.agentSignIn.filter((candidate) => !matches(candidate)),
        ...(allowed ? [{ origin, credentialId: grant.credentialId }] : []),
      ],
    }))
  }

  /**
   * The password for one credential, by id alone.
   *
   * Unlike {@link readForFill} there is no origin to check against, because
   * the password manager lists credentials rather than matching a page. That
   * makes this the weakest-guarded read in the vault, so its only caller must
   * be the reveal path, behind OS authentication.
   */
  async revealPassword(id: string): Promise<string | null> {
    return (await this.read()).find((record) => record.id === id)?.password ?? null
  }

  async delete(id: string): Promise<boolean> {
    return this.serializeMutation(async () => {
      const records = await this.read()
      const remaining = records.filter((record) => record.id !== id)
      if (remaining.length === records.length) return false
      return this.write(remaining)
    })
  }

  /**
   * Merges imported credentials.
   *
   * Identity is exact origin plus username, per the import design: the same
   * login on the same site is the same credential, and everything else is a
   * new one. A conflicting entry is kept or replaced according to `policy` —
   * never silently duplicated. `replace` only replaces with a password the
   * source changed more recently than the saved one, so importing from a
   * browser the user moved away from cannot roll a password back.
   */
  async importCredentials(
    candidates: ImportCandidate[],
    policy: ConflictPolicy
  ): Promise<ImportOutcome> {
    return this.serializeMutation(async () => {
      if (!this.isAvailable()) return { added: 0, updated: 0, skipped: candidates.length }

      const records = await this.read()
      const byIdentity = new Map(
        records.map((record) => [`${record.origin}\u0000${record.username}`, record])
      )
      const now = this.now()
      const timestamp = now.toISOString()
      const outcome: ImportOutcome = { added: 0, updated: 0, skipped: 0 }
      let metadataChanged = false

      for (const candidate of candidates) {
        const origin = normalizeOrigin(candidate.origin)
        const username = normalizeUsername(candidate.username)
        const icon =
          candidate.icon && candidate.icon.length <= MAX_CREDENTIAL_ICON_LENGTH
            ? candidate.icon
            : undefined
        if (
          origin === null ||
          origin.length > MAX_CREDENTIAL_ORIGIN_LENGTH ||
          username.length > MAX_LOGIN_NAME_LENGTH ||
          candidate.password.length === 0 ||
          candidate.password.length > MAX_SECRET_VALUE_LENGTH
        ) {
          outcome.skipped += 1
          continue
        }

        const changedAt = importedChangeTime(candidate.modifiedAt, now)
        const passwordChangedAt = changedAt === null ? undefined : new Date(changedAt).toISOString()
        const identity = `${origin}\u0000${username}`
        const existing = byIdentity.get(identity)
        if (existing) {
          if (
            policy === 'keep-existing' ||
            existing.password === candidate.password ||
            !replacesSavedPassword(changedAt, existing.passwordChangedAt)
          ) {
            // A re-import still refreshes a missing icon, and a later change
            // date for the same password; neither is a credential change, so
            // neither counts as an update.
            if (icon && !existing.icon) {
              existing.icon = icon
              metadataChanged = true
            }
            if (
              existing.password === candidate.password &&
              passwordChangedAt &&
              replacesSavedPassword(changedAt, existing.passwordChangedAt)
            ) {
              existing.passwordChangedAt = passwordChangedAt
              metadataChanged = true
            }
            outcome.skipped += 1
            continue
          }
          existing.password = candidate.password
          existing.updatedAt = timestamp
          existing.passwordChangedAt = passwordChangedAt
          existing.source = 'chrome'
          if (icon) existing.icon = icon
          outcome.updated += 1
          continue
        }

        if (records.length >= MAX_CREDENTIAL_RECORDS) {
          outcome.skipped += 1
          continue
        }
        const record: CredentialRecord = {
          id: generateId(),
          origin,
          username,
          password: candidate.password,
          ...(icon ? { icon } : {}),
          createdAt: timestamp,
          updatedAt: timestamp,
          ...(passwordChangedAt ? { passwordChangedAt } : {}),
          source: 'chrome',
        }
        byIdentity.set(identity, record)
        records.push(record)
        outcome.added += 1
      }

      if (outcome.added === 0 && outcome.updated === 0 && !metadataChanged) return outcome
      if (!(await this.write(records))) {
        return { added: 0, updated: 0, skipped: candidates.length }
      }
      return outcome
    })
  }

  /**
   * Destroys the vault. Sign-out runs this so the next Sim account on this
   * machine cannot inherit the previous user's passwords.
   */
  async clear(): Promise<void> {
    await this.serializeMutation(async () => {
      await Promise.all([removeFileIfPresent(this.filePath), removeFileIfPresent(this.choicesPath)])
      this.persistenceState = 'writable'
    })
  }
}
