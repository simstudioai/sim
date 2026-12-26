import { isUserCredentialPrincipal, type Principal } from '@sim/auth/principal'
import type { CreateInternalFileUploadBody } from '@/lib/api/contracts/upload-sessions'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { loadActiveFolderPathIndex, resolveFolderPathFromIndex } from '@/lib/folders/queries'
import {
  authorizeOrganizationAttachmentControl,
  createOrganizationAssistantAttachment,
} from '@/lib/uploads/contexts/organization-assistant/application'
import {
  authorizeOrganizationLogoControl,
  createOrganizationLogoUpload,
} from '@/lib/uploads/contexts/organization-logo/application'
import { getWorkspaceFile, type WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import type { WorkspaceFileSecretProvenance } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import {
  abortUploadSession,
  assertUploadSessionAuthBinding,
  completeUploadSession,
  createUploadPartUrls,
  createUploadSession,
  getOwnedUploadSession,
  getPrincipalUploadSession,
  type UploadSessionRecord,
} from '@/lib/uploads/upload-session/service'
import type { WorkspaceFileUploadSource } from '@/lib/uploads/upload-session/workspace-file-provenance'
import { WORKSPACE_FILES_DELEGATION_AUDIENCE } from '@/lib/workspace-files/application/authorization'
import { fileOperations } from '@/lib/workspace-files/application/operations'
import { authorizeWorkspaceFileOperation } from '@/lib/workspace-files/application/workspace-operation-context'
import {
  finalizeUploadPurpose,
  finalizeWorkspaceFileUpload,
  loadCompletedUploadPurpose,
  loadCompletedWorkspaceFileUpload,
  type UploadActor,
} from '@/app/api/files/uploads/finalizers'
import {
  createPurposeUploadSession,
  reauthorizeUploadPurpose,
  reauthorizeWorkspaceUploadPurpose,
  resolveUploadAttributionUserId,
} from '@/app/api/files/uploads/purposes'

interface WorkspaceFileUploadCreateInput {
  workspaceId: string
  name: string
  contentType: string
  size: number
  folderId?: string | null
  localOrigin: string
}

export interface UploadSessionControlInput {
  uploadId: string
  uploadToken: string
  workspaceId?: string
  localOrigin?: string
  partNumbers?: number[]
  actor?: UploadActor
}

export interface InternalUploadSessionControlInput extends UploadSessionControlInput {
  partNumbers?: number[]
}

/** Loaded on use, because only an organization with Sim Search uploads a source icon. */
const loadCustomSourceIcon = () => import('@/ee/sim-search/application/custom-source-icon')

/** Creates a workspace-file session after current principal authorization. */
async function createWorkspaceFileUploadSession(
  principal: Principal,
  input: WorkspaceFileUploadCreateInput,
  secretProvenance?: WorkspaceFileUploadSource
): Promise<Awaited<ReturnType<typeof createUploadSession>>> {
  const userId = await resolveUploadAttributionUserId(principal, input.workspaceId)
  return createUploadSession({
    purpose: 'workspace_file',
    workspaceId: input.workspaceId,
    userId,
    principal,
    fileName: input.name,
    contentType: input.contentType,
    fileSize: input.size,
    metadata: { folderId: input.folderId ?? null },
    localOrigin: input.localOrigin,
    ...(secretProvenance ? { secretProvenance } : {}),
  })
}

/** Internal purpose-aware create use case; authentication remains at the route adapter. */
export async function createInternalPurposeUploadSession(
  principal: Principal,
  body: CreateInternalFileUploadBody,
  request: OrchestrationRequestContext
): Promise<Awaited<ReturnType<typeof createUploadSession>>> {
  if (body.purpose === 'organization_logo') {
    return createOrganizationLogoUpload(principal, { ...body, localOrigin: requestOrigin(request) })
  }
  if (body.purpose === 'search_source_icon') {
    const { createCustomSourceIconUpload } = await loadCustomSourceIcon()
    return createCustomSourceIconUpload(principal, { ...body, localOrigin: requestOrigin(request) })
  }
  if (body.purpose === 'mothership_attachment' && body.organizationId) {
    return createOrganizationAssistantAttachment(principal, {
      ...body,
      organizationId: body.organizationId,
      localOrigin: requestOrigin(request),
    })
  }
  return createPurposeUploadSession(principal, body, requestOrigin(request))
}

/** Loads an internal session while binding workspace-file sessions to the principal. */
async function loadAuthorizedInternalUploadSession(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<UploadSessionRecord> {
  if (input.workspaceId !== undefined) return loadAuthorizedWorkspaceUploadSession(principal, input)
  const session = await getOwnedUploadSession({
    uploadId: input.uploadId,
    uploadToken: input.uploadToken,
    userId: principalUserId(principal),
  })
  if (
    session.purpose === 'workspace_file' ||
    session.purpose === 'organization_logo' ||
    session.purpose === 'search_source_icon'
  )
    assertUploadSessionAuthBinding(session, principal)
  if (session.purpose === 'mothership_attachment' && session.workspaceId === null) {
    assertUploadSessionAuthBinding(session, principal)
  }
  return session
}

export async function issueInternalUploadPartUrls(
  principal: Principal,
  input: InternalUploadSessionControlInput,
  request: OrchestrationRequestContext
): Promise<{ parts: Awaited<ReturnType<typeof createUploadPartUrls>> }> {
  const session = await loadAuthorizedInternalUploadSession(principal, input)
  if (session.purpose === 'workspace_file') {
    await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadParts)
  } else if (session.purpose === 'organization_logo') {
    await authorizeOrganizationLogoControl(principal, session)
  } else if (session.purpose === 'search_source_icon') {
    await (await loadCustomSourceIcon()).authorizeCustomSourceIconControl(principal, session)
  } else if (session.purpose === 'mothership_attachment' && session.workspaceId === null) {
    await authorizeOrganizationAttachmentControl(principal, session)
  } else {
    await reauthorizeUploadPurpose(principalUserId(principal), session)
  }
  return {
    parts: await createUploadPartUrls({
      session,
      partNumbers: input.partNumbers ?? [],
      localOrigin: requestOrigin(request),
    }),
  }
}

export async function abortInternalUploadSession(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<UploadSessionRecord> {
  const session = await loadAuthorizedInternalUploadSession(principal, input)
  if (session.purpose === 'workspace_file') {
    await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadCancel)
  } else if (session.purpose === 'organization_logo') {
    await authorizeOrganizationLogoControl(principal, session)
  } else if (session.purpose === 'search_source_icon') {
    await (await loadCustomSourceIcon()).authorizeCustomSourceIconControl(principal, session)
  } else if (session.purpose === 'mothership_attachment' && session.workspaceId === null) {
    await authorizeOrganizationAttachmentControl(principal, session)
  } else {
    await reauthorizeUploadPurpose(principalUserId(principal), session)
  }
  return abortUploadSession(session)
}

export async function completeInternalUploadSession(
  principal: Principal,
  input: UploadSessionControlInput,
  request: OrchestrationRequestContext
): Promise<{
  session: UploadSessionRecord
  value: import('@/app/api/files/uploads/finalizers').UploadPurposeResult
  alreadyCompleted: boolean
}> {
  const session = await loadAuthorizedInternalUploadSession(principal, input)
  const authorize = async (claimed: UploadSessionRecord) => {
    if (claimed.purpose === 'workspace_file') {
      await reauthorizeWorkspaceUploadPurpose(principal, claimed, fileOperations.uploadComplete)
    } else if (claimed.purpose === 'organization_logo') {
      await authorizeOrganizationLogoControl(principal, claimed)
    } else if (claimed.purpose === 'search_source_icon') {
      await (await loadCustomSourceIcon()).authorizeCustomSourceIconControl(principal, claimed)
    } else if (claimed.purpose === 'mothership_attachment' && claimed.workspaceId === null) {
      await authorizeOrganizationAttachmentControl(principal, claimed)
    } else {
      await reauthorizeUploadPurpose(principalUserId(principal), claimed)
    }
  }
  await authorize(session)
  const actor: UploadActor = input.actor ?? { id: principalUserId(principal) }
  return completeUploadSession({
    session,
    loadCompleted: async (claimed) => {
      await authorize(claimed)
      return loadCompletedUploadPurpose(claimed)
    },
    finalize: async (claimed) => {
      await authorize(claimed)
      const finalized = await finalizeUploadPurpose({
        session: claimed,
        actor,
        request,
        principal,
        authorizeBeforeRegistration: () => authorize(claimed),
      })
      return { value: finalized.value, completedFileId: finalized.completedFileId }
    },
  })
}

/** Loads and binds a workspace-file session to the fresh authenticated principal. */
async function loadAuthorizedWorkspaceUploadSession(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<UploadSessionRecord> {
  return getPrincipalUploadSession({
    uploadId: input.uploadId,
    uploadToken: input.uploadToken,
    principal,
    workspaceId: input.workspaceId,
  })
}

/**
 * Reads an upload session's current state after current workspace
 * authorization. The `GET` is a control leg like every other, so the session's
 * auth binding and the caller's present workspace permission are both
 * re-checked here rather than the session being looked up on its id alone.
 */
export interface ReadWorkspaceUploadSessionResult {
  session: UploadSessionRecord
  /**
   * The file the session registered, once it has one.
   *
   * The resource documents `file` as "the registered file after finalization",
   * and a caller polling a transfer it lost track of is exactly who needs it —
   * it is the only way to learn the id the upload produced without having held
   * the `complete` response. Loaded here rather than in the presenter because
   * it is a protected read.
   *
   * Still null when a completed session's file has since been deleted, which is
   * the same shape as "not finalized yet" and needs no separate signal: in both
   * cases there is no file to address.
   *
   * A failed *read*, though, is not that shape. `getWorkspaceFile` logs and
   * returns null by default, which would let a transient database error present
   * a finalized upload as fileless to the one caller polling to learn what it
   * created — and they would stop, having been told there was nothing. It is
   * read with `throwOnError` so the failure surfaces and the poll can retry,
   * matching how `readWorkspaceFileRecord` loads the same record.
   */
  file: WorkspaceFileRecord | null
}

export async function readWorkspaceUploadSession(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<ReadWorkspaceUploadSessionResult> {
  const session = await loadAuthorizedWorkspaceUploadSession(principal, input)
  await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadRead)
  if (session.status !== 'completed' || !session.completedFileId || !session.workspaceId) {
    return { session, file: null }
  }
  const file = await getWorkspaceFile(session.workspaceId, session.completedFileId, {
    throwOnError: true,
  })
  return { session, file: file ?? null }
}

/** Issues multipart URLs after current workspace authorization. */
async function issueWorkspaceUploadPartUrls(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<{ parts: Awaited<ReturnType<typeof createUploadPartUrls>> }> {
  const session = await loadAuthorizedWorkspaceUploadSession(principal, input)
  await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadParts)
  if (!input.localOrigin) throw new Error('Upload part URL issuance requires a local origin')
  const parts = await createUploadPartUrls({
    session,
    partNumbers: input.partNumbers ?? [],
    localOrigin: input.localOrigin,
  })
  return { parts }
}

/** Aborts an upload after current workspace authorization. */
async function abortWorkspaceUploadSession(
  principal: Principal,
  input: UploadSessionControlInput
): Promise<UploadSessionRecord> {
  const session = await loadAuthorizedWorkspaceUploadSession(principal, input)
  await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadCancel)
  return abortUploadSession(session)
}

/**
 * Completes an upload and re-checks authorization immediately before durable
 * workspace-file registration. Completed retries use the durable session/file
 * result through the finalizer rather than registering a second file.
 */
async function completeWorkspaceUploadSession(
  principal: Principal,
  input: UploadSessionControlInput,
  request: OrchestrationRequestContext,
  secretProvenance?: WorkspaceFileSecretProvenance
): Promise<{
  session: UploadSessionRecord
  value: WorkspaceFileRecord
  alreadyCompleted: boolean
}> {
  const session = await loadAuthorizedWorkspaceUploadSession(principal, input)
  await reauthorizeWorkspaceUploadPurpose(principal, session, fileOperations.uploadComplete)
  const actor: UploadActor = input.actor ?? {
    id: await resolveUploadAttributionUserId(principal, session.workspaceId ?? ''),
  }
  return completeUploadSession({
    session,
    ...(secretProvenance ? { secretProvenance } : {}),
    loadCompleted: async (claimed) => {
      await reauthorizeWorkspaceUploadPurpose(principal, claimed, fileOperations.uploadComplete)
      return loadCompletedWorkspaceFileUpload(claimed)
    },
    finalize: async (claimed) => {
      await reauthorizeWorkspaceUploadPurpose(principal, claimed, fileOperations.uploadComplete)
      const finalized = await finalizeWorkspaceFileUpload({
        session: claimed,
        actor,
        request,
        source: 'api',
        principal,
        authorizeBeforeRegistration: async () => {
          await reauthorizeWorkspaceUploadPurpose(principal, claimed, fileOperations.uploadComplete)
        },
      })
      return { value: finalized.file, completedFileId: finalized.file.id }
    },
  })
}

export interface CreateWorkspaceFileUploadOperationInput {
  workspaceId: string
  name: string
  contentType: string
  size: number
  folderPath: string
}

export const createWorkspaceFileUploadOperation = {
  delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  operation: fileOperations.uploadCreate,
  async execute({
    principal,
    input,
    request,
    secretProvenance,
  }: {
    principal: Principal
    input: CreateWorkspaceFileUploadOperationInput
    request?: OrchestrationRequestContext
    /** Trusted byte-source classification supplied outside the parsed public input. */
    secretProvenance?: WorkspaceFileUploadSource
  }) {
    if (!request) throw new Error('Workspace upload creation requires a request context')
    await authorizeWorkspaceFileOperation(principal, fileOperations.uploadCreate, input.workspaceId)
    const folderIndex = await loadActiveFolderPathIndex(input.workspaceId, 'file')
    const folderId = resolveFolderPathFromIndex(folderIndex, input.folderPath)
    if (folderId === undefined) {
      throw new OrchestrationError(
        'not_found',
        `Folder not found: ${input.folderPath}; create the folder first, then upload again.`
      )
    }
    return createWorkspaceFileUploadSession(
      principal,
      {
        workspaceId: input.workspaceId,
        name: input.name,
        contentType: input.contentType,
        size: input.size,
        folderId,
        localOrigin: requestOrigin(request),
      },
      secretProvenance
    )
  },
} as const

export const issueWorkspaceFileUploadPartsOperation = {
  delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  operation: fileOperations.uploadParts,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: UploadSessionControlInput
    request?: OrchestrationRequestContext
  }) {
    if (!request) throw new Error('Upload part URL issuance requires a request context')
    return issueWorkspaceUploadPartUrls(principal, {
      ...input,
      localOrigin: requestOrigin(request),
    })
  },
} as const

export const completeWorkspaceFileUploadOperation = {
  delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  operation: fileOperations.uploadComplete,
  async execute({
    principal,
    input,
    request,
    secretProvenance,
  }: {
    principal: Principal
    input: UploadSessionControlInput
    request?: OrchestrationRequestContext
    /** Trusted evidence from the transferred workbench snapshot. */
    secretProvenance?: WorkspaceFileSecretProvenance
  }) {
    if (!request) throw new Error('Upload completion requires a request context')
    return completeWorkspaceUploadSession(principal, input, request, secretProvenance)
  },
} as const

export const readWorkspaceFileUploadOperation = {
  delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  operation: fileOperations.uploadRead,
  async execute({ principal, input }: { principal: Principal; input: UploadSessionControlInput }) {
    return readWorkspaceUploadSession(principal, input)
  },
} as const

export const abortWorkspaceFileUploadOperation = {
  delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  operation: fileOperations.uploadCancel,
  async execute({ principal, input }: { principal: Principal; input: UploadSessionControlInput }) {
    return abortWorkspaceUploadSession(principal, input)
  },
} as const

function principalUserId(principal: Principal): string {
  if (principal.kind === 'session' || isUserCredentialPrincipal(principal)) {
    return principal.userId
  }
  throw new Error('Workspace upload attribution must be resolved from the current workspace owner')
}

/**
 * The origin a local-storage transfer URL sends the caller back to. A network request names
 * it with its browser `Origin` or proxy host headers. An in-process request (Chat's CLI, MCP
 * dispatch) never crossed the network, so the URL it was addressed to is its origin; only a
 * context with neither falls back to the configured app URL.
 */
export function requestOrigin(request: OrchestrationRequestContext): string {
  const origin = request.headers.get('origin')
  if (origin) return origin
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (host) return `${request.headers.get('x-forwarded-proto') ?? 'https'}://${host}`
  return request.url ? new URL(request.url).origin : getBaseUrl()
}
