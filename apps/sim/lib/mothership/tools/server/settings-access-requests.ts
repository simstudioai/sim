import { z } from 'zod'
import { listOrganizationAccessRequests } from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import type { ResolveAccessRequestDecision } from '@/lib/access-requests/types'
import {
  ACCESS_REQUEST_STATUSES,
  accessRequestParamsSchema,
  listOrganizationAccessRequestsQuerySchema,
  previewAccessRequestQuerySchema,
} from '@/lib/api/contracts/access-requests'
import { v2ResolveAccessRequestBodySchema } from '@/lib/api/contracts/v2/access-requests'
import type { SettingsContext } from '@/lib/mothership/application/settings-context'
import {
  settingsOperation,
  settingsOrganizationId,
} from '@/lib/mothership/tools/server/settings-operation'

const requestTarget = { requestId: accessRequestParamsSchema.shape.requestId }
const [applyDecisionSchema, declineDecisionSchema] = v2ResolveAccessRequestBodySchema.options
const OUTCOME_GUIDANCE =
  'Permission requests only, and the same on preview and approve. Pass the outcome for whoever the request is for, one of the preview’s `outcomes`: `grant` when `requestedFor` names the requester, `workspace_grant` when it is `workspace`. `grant` gives the item to each person who asked and never to automated runs, and `appliesIn` says where; `workspace_grant` gives it to everyone in the workspace and its automated runs. Pass the other one only when the admin asked for it. Trigger blocks and Public API take no `grant`. Pass `policy` only when the admin asked to change the group for everyone it governs. Omitted means `policy`.'
const listQuerySchema = listOrganizationAccessRequestsQuerySchema.extend({
  status: z
    .enum(ACCESS_REQUEST_STATUSES)
    .default('pending')
    .describe('Request status to list; defaults to pending.'),
})

/** The first page of pending requests, or the page `query` selects. */
export function readSettingsAccessRequests(
  context: SettingsContext,
  query: z.output<typeof listQuerySchema> = listQuerySchema.parse({})
) {
  return listOrganizationAccessRequests.execute({
    principal: context.principal,
    input: { ...query, organizationId: settingsOrganizationId(context) },
  })
}

async function resolve(
  context: SettingsContext,
  requestId: string,
  decision: ResolveAccessRequestDecision
) {
  const { reviewed, changed } = await resolveAccessRequest.execute({
    principal: context.principal,
    input: { organizationId: settingsOrganizationId(context), requestId, decision },
  })
  return { request: reviewed, changed }
}

/** Admin role, fingerprint freshness, grants, audit and the requester's notice stay in the use cases. */
export const accessRequestSettingsActions = {
  list: settingsOperation('read', listQuerySchema, readSettingsAccessRequests),
  preview: settingsOperation(
    'read',
    previewAccessRequestQuerySchema
      .extend({
        ...requestTarget,
        outcome: previewAccessRequestQuerySchema.shape.outcome.describe(OUTCOME_GUIDANCE),
      })
      .strict(),
    (context, input) =>
      previewAccessRequest.execute({
        principal: context.principal,
        input: { ...input, organizationId: settingsOrganizationId(context) },
      })
  ),
  approve: settingsOperation(
    'write',
    applyDecisionSchema
      .omit({ action: true })
      .extend({
        ...requestTarget,
        outcome: applyDecisionSchema.shape.outcome.describe(OUTCOME_GUIDANCE),
      })
      .strict(),
    (context, { requestId, ...decision }) =>
      resolve(context, requestId, { action: 'apply', ...decision })
  ),
  deny: settingsOperation(
    'write',
    declineDecisionSchema.omit({ action: true }).extend(requestTarget).strict(),
    (context, { requestId, ...decision }) =>
      resolve(context, requestId, { action: 'decline', ...decision })
  ),
}
