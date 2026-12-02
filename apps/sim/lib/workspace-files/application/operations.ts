import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import { fileCopyOperation } from '@/lib/workspace-files/application/copy-operation'

/** Compound copy admission remains separate from workspace-only file operations. */
export const fileCopyOperations = Object.freeze({ copy: fileCopyOperation })

const ALL_COPILOT_PRINCIPAL_POLICY = {
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  delegatedServices: ['copilot'],
} as const
const ALL_FILE_TOOL_PRINCIPAL_POLICY = {
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  delegatedServices: ['copilot', 'executor'],
} as const
const HUMAN_FILE_TOOL_PRINCIPAL_POLICY = {
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'delegated'],
  delegatedServices: ['copilot', 'executor'],
} as const
/**
 * Chat may list, read and revert versions as the delegating user: a version text read refuses a
 * delegated caller unless the surface's content gate admits the snapshot's secret provenance, and a
 * revert writes a new, undoable version that reinstates that provenance. Deleting a version purges
 * history irreversibly, so it admits direct callers only. Download stays direct-only too, but it
 * is not a hard boundary for a writer: reverting to a version and downloading the current file
 * reaches the same bytes, with provenance tracked at each step.
 */
const VERSION_HISTORY_PRINCIPAL_POLICY = ALL_COPILOT_PRINCIPAL_POLICY
const DIRECT_PRINCIPAL_POLICY = {
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'workspace_api_key'],
} as const
const UPLOAD_PRINCIPAL_POLICY = ALL_COPILOT_PRINCIPAL_POLICY
/**
 * Comments carry a person's words and notify the people they mention, so only a signed-in person
 * writes them; no key or agent acts as a commenter. Any member who can read the file may comment, as
 * in a document editor's "can comment" access, so these sit at the `read` role.
 */
const COMMENT_POLICY = { workspaceApiKey: 'deny', principalKinds: ['session'] } as const

export const fileOperations = {
  list: defineWorkspaceOperation({
    id: 'files.list',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  readMetadata: defineWorkspaceOperation({
    id: 'files.read_metadata',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  readContent: defineWorkspaceOperation({
    id: 'files.read_content',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  searchContent: defineWorkspaceOperation({
    id: 'files.search_content',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  download: defineWorkspaceOperation({
    id: 'files.download',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  compiledCheck: defineWorkspaceOperation({
    id: 'files.compiled_check',
    minimumRole: 'read',
    workspaceApiKey: 'deny',
    capability: 'files.use',
    principalKinds: ['session'],
  }),
  create: defineWorkspaceOperation({
    id: 'files.create',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  rename: defineWorkspaceOperation({
    id: 'files.rename',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_COPILOT_PRINCIPAL_POLICY,
  }),
  /**
   * Unzipping an archive into a folder beside it.
   *
   * Reachable by API keys because extraction grants no capability those keys
   * lack: every file it writes could be created one at a time through
   * `files.create` and `files.upload.create`, both already `workspaceApiKey:
   * 'allow'` at the same `write` role. Extraction only makes it one call, so
   * the previous `['session']` restriction read as an artifact of the UI having
   * been its only caller rather than a decided policy. Delegated services stay
   * out: no copilot or executor caller exists today and admitting one is a
   * separate decision.
   */
  extractArchive: defineWorkspaceOperation({
    id: 'files.extract_archive',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_COPILOT_PRINCIPAL_POLICY,
  }),
  updateContent: defineWorkspaceOperation({
    id: 'files.update_content',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  updateMetadata: defineWorkspaceOperation({
    id: 'files.update_metadata',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_COPILOT_PRINCIPAL_POLICY,
  }),
  move: defineWorkspaceOperation({
    id: 'files.move',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  delete: defineWorkspaceOperation({
    id: 'files.delete',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_COPILOT_PRINCIPAL_POLICY,
  }),
  restore: defineWorkspaceOperation({
    id: 'files.restore',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_COPILOT_PRINCIPAL_POLICY,
  }),
  listVersions: defineWorkspaceOperation({
    id: 'files.versions.list',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...VERSION_HISTORY_PRINCIPAL_POLICY,
  }),
  readVersion: defineWorkspaceOperation({
    id: 'files.versions.read',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...VERSION_HISTORY_PRINCIPAL_POLICY,
  }),
  readVersionContent: defineWorkspaceOperation({
    id: 'files.versions.read_content',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...VERSION_HISTORY_PRINCIPAL_POLICY,
  }),
  downloadVersion: defineWorkspaceOperation({
    id: 'files.versions.download',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    ...DIRECT_PRINCIPAL_POLICY,
  }),
  revertVersion: defineWorkspaceOperation({
    id: 'files.versions.revert',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...VERSION_HISTORY_PRINCIPAL_POLICY,
  }),
  deleteVersion: defineWorkspaceOperation({
    id: 'files.versions.delete',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    ...DIRECT_PRINCIPAL_POLICY,
  }),
  readShare: defineWorkspaceOperation({
    id: 'files.share.read',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  updateShare: defineWorkspaceOperation({
    id: 'files.share.update',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'files.use',
    contentDelivery: 'sourced',
    ...HUMAN_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  listFolders: defineWorkspaceOperation({
    id: 'files.folders.list',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  createFolder: defineWorkspaceOperation({
    id: 'files.folders.create',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  updateFolder: defineWorkspaceOperation({
    id: 'files.folders.update',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  deleteFolder: defineWorkspaceOperation({
    id: 'files.folders.delete',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  restoreFolder: defineWorkspaceOperation({
    id: 'files.folders.restore',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...ALL_FILE_TOOL_PRINCIPAL_POLICY,
  }),
  uploadCreate: defineWorkspaceOperation({
    id: 'files.upload.create',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...UPLOAD_PRINCIPAL_POLICY,
  }),
  /**
   * Reading an upload session's current state. Distinct from `uploadCancel`,
   * which is the only other resource-id upload control today: cancelling is a
   * `write`, and asking whether a session is still alive or already finalized
   * must not require permission to destroy it.
   */
  uploadRead: defineWorkspaceOperation({
    id: 'files.upload.read',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    ...DIRECT_PRINCIPAL_POLICY,
  }),
  uploadParts: defineWorkspaceOperation({
    id: 'files.upload.parts',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...UPLOAD_PRINCIPAL_POLICY,
  }),
  uploadComplete: defineWorkspaceOperation({
    id: 'files.upload.complete',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...UPLOAD_PRINCIPAL_POLICY,
  }),
  uploadCancel: defineWorkspaceOperation({
    id: 'files.upload.cancel',
    oauthScope: 'api:write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'files.use',
    contentDelivery: 'none',
    ...UPLOAD_PRINCIPAL_POLICY,
  }),
  listComments: defineWorkspaceOperation({
    id: 'files.comments.list',
    minimumRole: 'read',
    capability: 'files.use',
    ...COMMENT_POLICY,
  }),
  /** Opening a thread or replying to one. */
  postComment: defineWorkspaceOperation({
    id: 'files.comments.post',
    minimumRole: 'read',
    capability: 'files.use',
    ...COMMENT_POLICY,
  }),
  /** Editing or deleting a comment; the use case admits only its author. */
  changeComment: defineWorkspaceOperation({
    id: 'files.comments.change',
    minimumRole: 'read',
    capability: 'files.use',
    ...COMMENT_POLICY,
  }),
  /** Resolving or reopening a thread; the use case admits its opener and the file's writers. */
  resolveComment: defineWorkspaceOperation({
    id: 'files.comments.resolve',
    minimumRole: 'read',
    capability: 'files.use',
    ...COMMENT_POLICY,
  }),
  /** Telling a member they were `@`-mentioned in the file's body, which only its writers edit. */
  notifyMention: defineWorkspaceOperation({
    id: 'files.mentions.notify',
    minimumRole: 'write',
    capability: 'files.use',
    ...COMMENT_POLICY,
  }),
} as const

export type FileOperation = (typeof fileOperations)[keyof typeof fileOperations]
