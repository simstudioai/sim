import { z } from 'zod'
import {
  memberSeatClassSchema,
  organizationIdSchema,
  workspaceIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { workspacePermissionSchema, workspaceSchema } from '@/lib/api/contracts/workspaces'
import { MAX_INVITE_EMAILS, MAX_INVITE_WORKSPACES } from '@/lib/invitations/limits'

/**
 * Shared cap for the disclosure token: the preview's id list and the accept
 * body's echo of it must agree, or a large owned-workspace set would produce a
 * preview the accept endpoint rejects as over-long.
 */
const DISCLOSED_WORKSPACE_ID_LIMIT = 500

const invitationParamsSchema = z.object({
  id: z.string({ error: 'Invitation ID is required' }).min(1, 'Invitation ID is required'),
})

const invitationQuerySchema = z.object({
  token: z.string().min(1).optional(),
})

const invitationGrantSchema = z.object({
  workspaceId: z.string().min(1),
  permission: workspacePermissionSchema,
})

const updateInvitationBodySchema = z
  .object({
    role: z.enum(['admin', 'member']).optional(),
    grants: z.array(invitationGrantSchema).optional(),
  })
  .refine((data) => data.role !== undefined || (data.grants && data.grants.length > 0), {
    message: 'Provide a role or at least one grant update',
  })

const pendingWorkspaceInvitationSchema = z
  .object({
    id: z.string(),
    workspaceId: z.string(),
    email: z.string(),
    /** Present only for a caller who may manage the workspace — it is an admin affordance. */
    token: z.string().optional(),
    permission: workspacePermissionSchema,
    membershipIntent: z.enum(['internal', 'external']).optional(),
    status: z.string(),
    createdAt: z.string(),
  })
  .passthrough()

/**
 * What the invitee becomes in the workspaces' organization. `member` and
 * `admin` are organization roles that consume a seat; `external` grants the
 * workspaces only and is restricted to invitees already on a paid plan.
 */
export const invitationMembershipSchema = z.enum(['member', 'admin', 'external'])

export const batchWorkspaceInvitationBodySchema = z
  .object({
    workspaceIds: z
      .array(workspaceIdSchema)
      .max(MAX_INVITE_WORKSPACES, `Select at most ${MAX_INVITE_WORKSPACES} workspaces`),
    emails: z
      .array(z.string().trim().min(1, 'Invitation email is required'))
      .min(1, 'At least one invitation is required')
      .max(MAX_INVITE_EMAILS, `Invite at most ${MAX_INVITE_EMAILS} people at a time`),
    /** Workspace access level applied to every selected workspace. */
    permission: workspacePermissionSchema.optional(),
    membership: invitationMembershipSchema.optional(),
    /** `search` only for an organization invitation, one with no workspaces. */
    seatClass: memberSeatClassSchema.optional(),
    organizationId: organizationIdSchema.optional(),
  })
  .superRefine((body, context) => {
    if (
      body.workspaceIds.length === 0 &&
      (!body.organizationId || body.membership === 'external')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['workspaceIds'],
        message: 'Select at least one workspace, or invite a member to an organization',
      })
    }
  })

export const batchInvitationResultSchema = z.object({
  success: z
    .boolean()
    .describe(
      'Whether every recipient succeeded. Inspect failed even when the HTTP response is successful.'
    ),
  successful: z.array(z.string()).describe('Email addresses that received a pending invitation.'),
  added: z
    .array(z.string())
    .describe('Existing organization members granted workspace access immediately.'),
  failed: z
    .array(
      z.object({
        email: z.string().describe('Recipient whose operation failed.'),
        error: z.string().describe('Reason the invitation or access grant could not be completed.'),
      })
    )
    .describe(
      'Failures for individual recipients. Earlier successful recipients remain committed.'
    ),
  invitations: z
    .array(
      z.object({
        id: z
          .string()
          .describe(
            'Invitation identifier, or direct-grant result identifier when instantAdd is true.'
          ),
        email: z.string().describe('Recipient email address.'),
        workspaceIds: z
          .array(z.string())
          .describe('Workspaces included in this invitation or direct grant.'),
        permission: workspacePermissionSchema.describe('Workspace permission offered or granted.'),
        membershipIntent: z
          .enum(['internal', 'external'])
          .describe(
            'Whether the recipient joins the organization or receives only workspace access.'
          ),
        instantAdd: z
          .boolean()
          .optional()
          .describe('Whether access was granted immediately without a pending invitation.'),
        outcome: z
          .enum(['added', 'updated', 'unchanged'])
          .optional()
          .describe('Result when reconciling access for an existing user.'),
      })
    )
    .describe('Invitation and immediate-access results for successful recipients.'),
  requested: z
    .array(
      z.object({
        email: z.string().describe('Organization member the invitation asked to add.'),
        workspaceId: z.string().describe('Workspace the request adds them to.'),
        requestId: z.string().describe('Access request an organization admin reviews.'),
        alreadyPending: z
          .boolean()
          .describe(
            'Whether an earlier invitation had already sent this request. The pending request keeps the permission it was sent with, even if this invitation asked for another.'
          ),
      })
    )
    .default([])
    .describe(
      'Invitations that became requests for an organization admin to approve, one per recipient and workspace, where your permission group requires invitation approval.'
    ),
})

const removeWorkspaceMemberBodySchema = z.object({
  workspaceId: z.string().uuid(),
})

const invitationActionParamsSchema = z.object({
  id: z.string({ error: 'Invitation ID is required' }).min(1, 'Invitation ID is required'),
})

/**
 * What accepting an invitation will actually do. Four outcomes rather than a
 * boolean, because each needs different disclosure: `will-join` takes a seat,
 * `already-member` changes nothing but workspace access, `external` never takes
 * a seat, and `blocked` means acceptance fails so nothing is promised.
 */
const invitationJoinOutcomeSchema = z.enum(['will-join', 'already-member', 'external', 'blocked'])

export type InvitationJoinOutcome = z.output<typeof invitationJoinOutcomeSchema>

const invitationActionBodySchema = z.object({
  token: z.string().min(1).optional(),
  /**
   * The workspace ids the accept screen disclosed as moving (from the join
   * preview). When present, acceptance fails with `disclosure-outdated` if
   * the set it would actually sweep differs — consent is only valid for the
   * set the user saw.
   */
  disclosedWorkspaceIds: z.array(z.string()).max(DISCLOSED_WORKSPACE_ID_LIMIT).optional(),
  /**
   * The outcome the accept screen disclosed. The workspace-id list alone cannot
   * express it — a no-join preview and a will-join preview for someone who owns
   * nothing both disclose `[]` — so consent to becoming a seat-consuming member
   * is carried explicitly. Sending `blocked` tells acceptance the screen already
   * said this would fail, so it should surface the real cause rather than a
   * consent mismatch.
   */
  disclosedOutcome: invitationJoinOutcomeSchema.optional(),
})

const invitationDetailsSchema = z.object({
  id: z.string(),
  kind: z.enum(['organization', 'workspace']),
  email: z.string(),
  organizationId: z.string().nullable(),
  organizationName: z.string().nullable(),
  membershipIntent: z.enum(['internal', 'external']),
  role: z.string(),
  status: z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
  inviterName: z.string().nullable(),
  inviterEmail: z.string().nullable(),
  grants: z.array(
    z.object({
      workspaceId: z.string(),
      workspaceName: z.string().nullable(),
      workspaceLogoUrl: workspaceSchema.shape.logoUrl,
      permission: workspacePermissionSchema,
    })
  ),
})

const invitationJoinPreviewSchema = z.object({
  outcome: invitationJoinOutcomeSchema,
  /** Name of the organization acceptance will actually join. */
  organizationName: z.string().nullable(),
  workspacesToMove: z.array(z.string()).max(DISCLOSED_WORKSPACE_ID_LIMIT),
  /**
   * Stable ids behind `workspacesToMove`, echoed back on accept as the
   * disclosure token: acceptance rejects when the set it would sweep no
   * longer matches what this preview disclosed. Capped at the same limit as
   * the accept body's echo so a large owned set can never render an invite
   * permanently un-acceptable.
   */
  workspaceIdsToMove: z.array(z.string()).max(DISCLOSED_WORKSPACE_ID_LIMIT),
})

const acceptInvitationResponseSchema = z.object({
  success: z.literal(true),
  redirectPath: z.string(),
  invitation: z.object({
    id: z.string(),
    kind: z.enum(['organization', 'workspace']),
    organizationId: z.string().nullable(),
    acceptedWorkspaceIds: z.array(z.string()),
    /** Workspaces whose access now waits for an organization admin to approve it. */
    pendingApprovalWorkspaceIds: z.array(z.string()).optional(),
    /** Workspaces the invitation could not add the invitee to, with no request filed for them. */
    withheldWorkspaceIds: z.array(z.string()).optional(),
  }),
})

const successResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .passthrough()

export const listWorkspaceInvitationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/invitations',
  response: {
    mode: 'json',
    schema: z.object({
      invitations: z.array(pendingWorkspaceInvitationSchema),
    }),
  },
})

export const batchWorkspaceInvitationsContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/invitations/batch',
  body: batchWorkspaceInvitationBodySchema,
  response: {
    mode: 'json',
    schema: batchInvitationResultSchema,
  },
})

export const updateInvitationContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/invitations/[id]',
  params: invitationParamsSchema,
  body: updateInvitationBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

/**
 * Where email verification is enforced, an invitee whose email is not verified gets 403
 * `email-not-verified` instead, link or not, so nothing about the invitation reaches an account
 * that has not proven it owns the inbox. Deployments that cannot send a verification code keep the
 * address check alone. An organization or workspace admin of the invitation still gets the admin
 * view, without a preview.
 */
export const getInvitationContract = defineRouteContract({
  method: 'GET',
  path: '/api/invitations/[id]',
  params: invitationParamsSchema,
  query: invitationQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      invitation: invitationDetailsSchema,
      /** Invitee-only preview of what accepting will do; null for other viewers. */
      joinPreview: invitationJoinPreviewSchema.nullable(),
    }),
  },
})

/**
 * A pending invitation plus what accepting it will actually do. The preview
 * rides along so the in-app list can disclose the workspace migration and echo
 * `disclosedWorkspaceIds` on accept, exactly like the emailed `/invite` page —
 * an accept surface without it would sweep workspaces without consent. `null`
 * when the preview could not be computed; the client then shows the generic
 * notice rather than treating it as "nothing moves".
 */
const myInvitationSchema = invitationDetailsSchema.extend({
  joinPreview: invitationJoinPreviewSchema.nullable(),
})

export type MyInvitation = z.output<typeof myInvitationSchema>

export const listMyInvitationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/invitations',
  response: {
    mode: 'json',
    schema: z.object({
      invitations: z.array(myInvitationSchema),
      /**
       * Pending invitations held back because the session's email is not verified where
       * verification is enforced, so it learns they exist and nothing else; `invitations` is then
       * empty. Zero otherwise, and from a server that predates the field, so a rolling deploy keeps
       * parsing.
       */
      withheldCount: z.number().int().nonnegative().default(0),
    }),
  },
})

export const acceptInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/invitations/[id]/accept',
  params: invitationActionParamsSchema,
  body: invitationActionBodySchema,
  response: {
    mode: 'json',
    schema: acceptInvitationResponseSchema,
  },
})

export const rejectInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/invitations/[id]/reject',
  params: invitationActionParamsSchema,
  body: invitationActionBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

/**
 * `workspaceId` scopes the revocation to one granted workspace, which is all a
 * workspace-level member list can authorize. Omitting it revokes the entire
 * invitation and requires authority over all of it — see the route.
 */
const cancelInvitationQuerySchema = z.object({
  workspaceId: workspaceIdSchema.optional(),
})

export const cancelInvitationContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/invitations/[id]',
  params: invitationParamsSchema,
  query: cancelInvitationQuerySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema.extend({
      /**
       * False when only one workspace's grant was removed and the invitation is
       * still pending for its remaining workspaces.
       */
      invitationCancelled: z.boolean(),
    }),
  },
})

export const resendInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/invitations/[id]/resend',
  params: invitationParamsSchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

export const removeWorkspaceMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/members/[id]',
  params: invitationParamsSchema,
  body: removeWorkspaceMemberBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

export type PendingInvitationRow = z.infer<typeof pendingWorkspaceInvitationSchema>
export type BatchInvitationResult = z.infer<typeof batchInvitationResultSchema>
export type BatchWorkspaceInvitationBody = z.input<typeof batchWorkspaceInvitationBodySchema>
export type InvitationDetails = z.infer<typeof invitationDetailsSchema>
