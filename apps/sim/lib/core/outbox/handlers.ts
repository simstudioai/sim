import { ENTERPRISE_OWNER_CLAIM_EVENT_TYPE } from '@sim/db/legacy-owner-claim-offers'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
} from '@/lib/access-requests/notification-events'
import { ADMIN_INVITATION_OPERATION_EVENT_TYPE } from '@/lib/admin/invitation-operation-event'
import { ADMIN_MEMBER_OPERATION_EVENT_TYPE } from '@/lib/admin/member-operation-event'
import {
  AWS_MARKETPLACE_BUYER_NOTICE_EVENT,
  AWS_MARKETPLACE_TEAM_NOTICE_EVENT,
} from '@/lib/billing/aws-marketplace/notice-events'
import {
  ENTERPRISE_INVITE_PEOPLE_EVENT_TYPE,
  ENTERPRISE_MEMBER_RECONCILIATION_EVENT_TYPE,
  ENTERPRISE_METADATA_SYNC_EVENT_TYPE,
  ENTERPRISE_PROVISION_EVENT_TYPE,
  ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import { ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
import { SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE } from '@/lib/billing/issued-subscriptions/offers/events'
import { MEMBER_BILLING_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/organizations/membership-reconciliation-event'
import {
  SPONSORED_TEAM_ISSUE_EVENT_TYPE,
  SPONSORSHIP_END_EVENT_TYPE,
  SPONSORSHIP_SYNC_EVENT_TYPE,
} from '@/lib/billing/sponsorships/constants'
import { USAGE_PERIOD_RESTATEMENT_EVENT_TYPE } from '@/lib/billing/usage-period-restatement-event'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'
import {
  CHAT_BACKEND_CLEANUP_EVENT,
  CHAT_INLINE_IMAGE_CLEANUP_EVENT,
} from '@/lib/cleanup/chat-backend-cleanup-event'
import type { LazyOutboxHandlerGroup } from '@/lib/core/outbox/service'
import { CONNECTION_REQUEST_EMAIL_EVENT } from '@/lib/credential-groups/connection-request-event'
import { CONNECTION_RECONNECT_NOTICE_EVENT } from '@/lib/credentials/reconnect-notice-event'
import { DATA_DRAIN_FAILING_NOTICE_EVENT } from '@/lib/data-drains/failure-notice-event'
import { EXECUTION_REMOVAL_STOP_EVENT } from '@/lib/execution/removal-stop-event'
import { GLEAN_IMPORT_NOTICE_EVENT } from '@/lib/glean/import/events'
import { DIRECT_GRANT_EMAIL_EVENT_TYPE } from '@/lib/invitations/direct-grant-event'
import {
  KNOWLEDGE_CONNECTOR_CLEANUP_EVENT,
  KNOWLEDGE_CONNECTOR_DETACH_EVENT,
  KNOWLEDGE_PERMISSION_IMPORT_CLEANUP_EVENT,
} from '@/lib/knowledge/connectors/outbox-events'
import {
  EMBEDDING_CHECKPOINT_CLEANUP_EVENT,
  OCR_CHECKPOINT_CLEANUP_OUTBOX_EVENT,
  VISION_CHECKPOINT_CLEANUP_EVENT,
} from '@/lib/knowledge/documents/checkpoint-events'
import { KNOWLEDGE_DOCUMENT_CONTINUATION_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-continuation-event'
import {
  KNOWLEDGE_DOCUMENT_DEFERRED_RETRY_CHECK_EVENT,
  KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT,
} from '@/lib/knowledge/documents/processing-events'
import { KNOWLEDGE_DOCUMENT_RECOVERY_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-recovery-event'
import { KNOWLEDGE_STORAGE_CLEANUP_EVENT } from '@/lib/knowledge/documents/storage-cleanup-event'
import { UNUSED_DOCUMENT_DIGEST_EVENT } from '@/lib/knowledge/documents/unused-review-event'
import { UPLOAD_SWEEP_EVENT } from '@/lib/logs/purge/upload-sweep-event'
import {
  MEETING_DOC_RECONCILE_EVENT,
  MEETING_DOC_RETIRE_EVENT,
} from '@/lib/meetings/documents/events'
import { MEETING_BATCH_USAGE_EVENT, MEETING_REFINE_EVENT } from '@/lib/meetings/refine/event'
import { MEETING_SUMMARY_EVENT } from '@/lib/meetings/summary/event'
import { MEETING_USAGE_EVENT } from '@/lib/meetings/usage-event'
import { INBOX_CLEANUP_EVENT } from '@/lib/mothership/inbox/cleanup-event'
import { MEMORY_CLEANUP_EVENT } from '@/lib/mothership/memories/cleanup-event'
import { SOURCE_DELIVERY_EVENT } from '@/lib/mothership/sources/delivery-event'
import {
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
  ORGANIZATION_WEBHOOK_DRAIN_EVENT,
  ORGANIZATION_WEBHOOK_FANOUT_EVENT,
} from '@/lib/organization-webhooks/events'
import { INACTIVE_WORKSPACE_REPORT_EVENT } from '@/lib/organizations/inactive-workspace-report-event'
import { ORGANIZATION_RESOURCE_CLEANUP_EVENT } from '@/lib/organizations/resource-cleanup-event'
import {
  PROJECT_FILE_DOCUMENT_RETIRE_EVENT,
  PROJECT_FILE_PREFIX_CLEANUP_EVENT,
  PROJECT_STORAGE_RECONCILE_EVENT,
} from '@/lib/projects/files/outbox-events'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/lib/scim/projection/events'
import { SLACK_SEARCH_TURN_EVENT } from '@/lib/slack-search/turn-event'
import {
  WORKSPACE_FILE_LIVE_DOC_OUTBOX_EVENT,
  WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT,
} from '@/lib/uploads/contexts/workspace/file-outbox-events'
import {
  ACCOUNT_STORAGE_OBJECT_CLEANUP_EVENT,
  ACCOUNT_WORKSPACE_STORAGE_SWEEP_EVENT,
} from '@/lib/users/storage-sweep-events'
import { WORKFLOW_DEPLOYMENT_OUTBOX_EVENTS } from '@/lib/workflows/deployment-outbox-events'
import { FORK_CONTENT_COPY_EVENT } from '@/lib/workspace-forking/application/content-outbox-event'
import { MIGRATED_INVITATION_EMAIL_EVENT_TYPE } from '@/lib/workspaces/admin-move-event'
import {
  MEMBER_WORKSPACE_BACKFILL_EVENT,
  MEMBER_WORKSPACE_ENSURE_EVENT,
} from '@/lib/workspaces/member-workspaces/events'
import {
  WORKSPACE_MCP_CHANGED_EVENT,
  WORKSPACE_OPERATION_OBSERVE_EVENT,
  WORKSPACE_WORKFLOWS_CHANGED_EVENT,
} from '@/lib/workspaces/operations/outbox-events'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'
import { MOVED_WEBHOOK_CLEANUP_EVENT } from '@/lib/workspaces/retirement/move/webhook-cleanup-event'
import { RETIRED_WORKSPACE_NOTICE_EVENT } from '@/lib/workspaces/retirement/notice-event'

/**
 * Every handler module the outbox processor serves, with the event types its handler map
 * registers. A module is imported only when one of its event types is due, so a run never loads
 * the dependencies of handlers it will not call. Event types come from dependency-free modules,
 * so naming them here costs nothing.
 *
 * `handlers.test.ts` checks every group against its module. Each `load` destructures its import
 * so the unused-export audit can see which export it reads; `(await import(x)).y` marks every
 * export of the module as used.
 */
export const OUTBOX_HANDLER_GROUPS: readonly LazyOutboxHandlerGroup[] = [
  {
    events: [SOURCE_DELIVERY_EVENT],
    load: async () => {
      const { sourceDeliveryOutboxHandlers } = await import('@/lib/mothership/sources/delivery')
      return sourceDeliveryOutboxHandlers
    },
  },
  {
    events: [MEMORY_CLEANUP_EVENT],
    load: async () => {
      const { memoryCleanupOutboxHandlers } =
        await import('@/lib/mothership/memories/cleanup-outbox')
      return memoryCleanupOutboxHandlers
    },
  },
  {
    events: [SLACK_SEARCH_TURN_EVENT],
    load: async () => {
      const { slackSearchOutboxHandlers } = await import('@/ee/slack-search/application/outbox')
      return slackSearchOutboxHandlers
    },
  },
  {
    events: [ADMIN_INVITATION_OPERATION_EVENT_TYPE],
    load: async () => {
      const { adminInvitationOperationOutboxHandlers } =
        await import('@/lib/admin/invitation-operation')
      return adminInvitationOperationOutboxHandlers
    },
  },
  {
    events: [MEMBER_WORKSPACE_ENSURE_EVENT, MEMBER_WORKSPACE_BACKFILL_EVENT],
    load: async () => {
      const { memberWorkspaceOutboxHandlers } =
        await import('@/lib/workspaces/member-workspaces/outbox')
      return memberWorkspaceOutboxHandlers
    },
  },
  {
    events: [ADMIN_MEMBER_OPERATION_EVENT_TYPE],
    load: async () => {
      const { adminMemberOperationOutboxHandlers } = await import('@/lib/admin/member-operation')
      return adminMemberOperationOutboxHandlers
    },
  },
  {
    events: Object.values(OUTBOX_EVENT_TYPES),
    load: async () => {
      const { billingOutboxHandlers } = await import('@/lib/billing/webhooks/outbox-handlers')
      return billingOutboxHandlers
    },
  },
  {
    events: [MEMBER_BILLING_RECONCILIATION_EVENT_TYPE],
    load: async () => {
      const { membershipBillingOutboxHandlers } =
        await import('@/lib/billing/organizations/membership-reconciliation')
      return membershipBillingOutboxHandlers
    },
  },
  {
    events: [
      ENTERPRISE_PROVISION_EVENT_TYPE,
      ENTERPRISE_METADATA_SYNC_EVENT_TYPE,
      ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE,
      ENTERPRISE_INVITE_PEOPLE_EVENT_TYPE,
      ENTERPRISE_MEMBER_RECONCILIATION_EVENT_TYPE,
    ],
    load: async () => {
      const { enterpriseIssuanceOutboxHandlers } =
        await import('@/lib/billing/enterprise-provisioning')
      return enterpriseIssuanceOutboxHandlers
    },
  },
  {
    events: [USAGE_PERIOD_RESTATEMENT_EVENT_TYPE],
    load: async () => {
      const { usagePeriodRestatementOutboxHandlers } =
        await import('@/lib/billing/usage-period-restatement')
      return usagePeriodRestatementOutboxHandlers
    },
  },
  {
    events: [SPONSORED_TEAM_ISSUE_EVENT_TYPE],
    load: async () => {
      const { sponsoredTeamOutboxHandlers } = await import('@/lib/billing/sponsorships/team-issue')
      return sponsoredTeamOutboxHandlers
    },
  },
  {
    events: [SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE],
    load: async () => {
      const { subscriptionOfferOutboxHandlers } =
        await import('@/lib/billing/issued-subscriptions/offers/issue')
      return subscriptionOfferOutboxHandlers
    },
  },
  {
    events: [SPONSORSHIP_SYNC_EVENT_TYPE, SPONSORSHIP_END_EVENT_TYPE],
    load: async () => {
      const { sponsorshipLifecycleOutboxHandlers } =
        await import('@/lib/billing/sponsorships/lifecycle')
      return sponsorshipLifecycleOutboxHandlers
    },
  },
  {
    // Owner-claim events the previous release queued; remove in SIM-941 once none are pending.
    events: [ENTERPRISE_OWNER_CLAIM_EVENT_TYPE, ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE],
    load: async () => {
      const { legacyOwnerClaimOutboxHandlers } =
        await import('@/lib/billing/issued-subscriptions/offers/legacy-owner-claim')
      return legacyOwnerClaimOutboxHandlers
    },
  },
  {
    events: [AWS_MARKETPLACE_TEAM_NOTICE_EVENT, AWS_MARKETPLACE_BUYER_NOTICE_EVENT],
    load: async () => {
      const { awsMarketplaceOutboxHandlers } =
        await import('@/lib/billing/aws-marketplace/notifications')
      return awsMarketplaceOutboxHandlers
    },
  },
  {
    events: [MIGRATED_INVITATION_EMAIL_EVENT_TYPE],
    load: async () => {
      const { invitationMigrationOutboxHandlers } = await import('@/lib/workspaces/admin-move')
      return invitationMigrationOutboxHandlers
    },
  },
  {
    events: [CONNECTION_REQUEST_EMAIL_EVENT],
    load: async () => {
      const { credentialGroupConnectionRequestOutboxHandlers } =
        await import('@/lib/credential-groups/connection-request-email')
      return credentialGroupConnectionRequestOutboxHandlers
    },
  },
  {
    events: [CONNECTION_RECONNECT_NOTICE_EVENT],
    load: async () => {
      const { connectionReconnectNoticeOutboxHandlers } =
        await import('@/lib/credentials/reconnect-notices')
      return connectionReconnectNoticeOutboxHandlers
    },
  },
  {
    events: [DIRECT_GRANT_EMAIL_EVENT_TYPE],
    load: async () => {
      const { directGrantOutboxHandlers } = await import('@/lib/invitations/direct-grant')
      return directGrantOutboxHandlers
    },
  },
  {
    events: [
      KNOWLEDGE_CONNECTOR_CLEANUP_EVENT,
      KNOWLEDGE_CONNECTOR_DETACH_EVENT,
      KNOWLEDGE_PERMISSION_IMPORT_CLEANUP_EVENT,
      KNOWLEDGE_STORAGE_CLEANUP_EVENT,
      OCR_CHECKPOINT_CLEANUP_OUTBOX_EVENT,
      KNOWLEDGE_DOCUMENT_DEFERRED_RETRY_CHECK_EVENT,
      EMBEDDING_CHECKPOINT_CLEANUP_EVENT,
      VISION_CHECKPOINT_CLEANUP_EVENT,
      KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT,
      KNOWLEDGE_DOCUMENT_CONTINUATION_OUTBOX_EVENT,
      KNOWLEDGE_DOCUMENT_RECOVERY_OUTBOX_EVENT,
    ],
    load: async () => {
      const { knowledgeDocumentProcessingOutboxHandlers } =
        await import('@/lib/knowledge/documents/processing-outbox-handler')
      return knowledgeDocumentProcessingOutboxHandlers
    },
  },
  {
    events: [
      ORGANIZATION_WEBHOOK_FANOUT_EVENT,
      ORGANIZATION_WEBHOOK_DRAIN_EVENT,
      ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
    ],
    load: async () => {
      const { organizationWebhookOutboxHandlers } =
        await import('@/lib/organization-webhooks/outbox')
      return organizationWebhookOutboxHandlers
    },
  },
  {
    events: [DATA_DRAIN_FAILING_NOTICE_EVENT],
    load: async () => {
      const { dataDrainFailingNoticeOutboxHandlers } =
        await import('@/ee/data-drains/lib/failure-notice')
      return dataDrainFailingNoticeOutboxHandlers
    },
  },
  {
    events: [INACTIVE_WORKSPACE_REPORT_EVENT],
    load: async () => {
      const { inactiveWorkspaceReportOutboxHandlers } =
        await import('@/lib/organizations/inactive-workspace-report')
      return inactiveWorkspaceReportOutboxHandlers
    },
  },
  {
    events: [UNUSED_DOCUMENT_DIGEST_EVENT],
    load: async () => {
      const { unusedDocumentReviewOutboxHandlers } =
        await import('@/lib/knowledge/documents/unused-review')
      return unusedDocumentReviewOutboxHandlers
    },
  },
  {
    events: [RETIRED_WORKSPACE_NOTICE_EVENT],
    load: async () => {
      const { retiredWorkspaceNoticeOutboxHandlers } =
        await import('@/lib/workspaces/retirement/notice-handler')
      return retiredWorkspaceNoticeOutboxHandlers
    },
  },
  {
    events: [ORGANIZATION_RESOURCE_CLEANUP_EVENT],
    load: async () => {
      const { organizationResourceCleanupOutboxHandlers } =
        await import('@/lib/organizations/resource-cleanup')
      return organizationResourceCleanupOutboxHandlers
    },
  },
  {
    events: [CHAT_BACKEND_CLEANUP_EVENT, CHAT_INLINE_IMAGE_CLEANUP_EVENT],
    load: async () => {
      const { chatBackendCleanupOutboxHandlers } =
        await import('@/lib/cleanup/chat-backend-cleanup-outbox')
      return chatBackendCleanupOutboxHandlers
    },
  },
  {
    events: [MEETING_USAGE_EVENT],
    load: async () => {
      const { meetingUsageOutboxHandlers } = await import('@/lib/meetings/billing')
      return meetingUsageOutboxHandlers
    },
  },
  {
    events: [EXECUTION_REMOVAL_STOP_EVENT],
    load: async () => {
      const { executionRemovalStopOutboxHandlers } = await import('@/lib/execution/removal-stops')
      return executionRemovalStopOutboxHandlers
    },
  },
  {
    events: [INBOX_CLEANUP_EVENT],
    load: async () => {
      const { inboxCleanupOutboxHandlers } = await import('@/lib/mothership/inbox/cleanup-outbox')
      return inboxCleanupOutboxHandlers
    },
  },
  {
    events: [
      PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
      PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
      PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
      PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
    ],
    load: async () => {
      const { permissionAccessRequestOutboxHandlers } =
        await import('@/lib/access-requests/notifications')
      return permissionAccessRequestOutboxHandlers
    },
  },
  {
    events: [WORKSPACE_FILE_LIVE_DOC_OUTBOX_EVENT],
    load: async () => {
      const { fileLiveDocOutboxHandlers } = await import('@/lib/uploads/server/live-doc-outbox')
      return fileLiveDocOutboxHandlers
    },
  },
  {
    events: [WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT],
    load: async () => {
      const { workspaceFileStorageCleanupOutboxHandlers } =
        await import('@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox')
      return workspaceFileStorageCleanupOutboxHandlers
    },
  },
  {
    events: [PROJECT_FILE_PREFIX_CLEANUP_EVENT, PROJECT_STORAGE_RECONCILE_EVENT],
    load: async () => {
      const { projectFilePrefixCleanupOutboxHandlers } =
        await import('@/lib/projects/files/prefix-cleanup')
      return projectFilePrefixCleanupOutboxHandlers
    },
  },
  {
    events: [ACCOUNT_WORKSPACE_STORAGE_SWEEP_EVENT, ACCOUNT_STORAGE_OBJECT_CLEANUP_EVENT],
    load: async () => {
      const { accountStorageSweepOutboxHandlers } = await import('@/lib/users/storage-sweep')
      return accountStorageSweepOutboxHandlers
    },
  },
  {
    events: [UPLOAD_SWEEP_EVENT],
    load: async () => {
      const { uploadSweepOutboxHandlers } = await import('@/lib/logs/purge/upload-sweep')
      return uploadSweepOutboxHandlers
    },
  },
  {
    events: [PROJECT_FILE_DOCUMENT_RETIRE_EVENT],
    load: async () => {
      const { projectFileDocumentOutboxHandlers } =
        await import('@/lib/projects/files/application/document-lifecycle')
      return projectFileDocumentOutboxHandlers
    },
  },
  {
    events: Object.values(WORKFLOW_DEPLOYMENT_OUTBOX_EVENTS),
    load: async () => {
      const { workflowDeploymentOutboxHandlers } = await import('@/lib/workflows/deployment-outbox')
      return workflowDeploymentOutboxHandlers
    },
  },
  {
    events: [
      WORKSPACE_MCP_CHANGED_EVENT,
      WORKSPACE_OPERATION_OBSERVE_EVENT,
      WORKSPACE_WORKFLOWS_CHANGED_EVENT,
    ],
    load: async () => {
      const { workspaceOperationOutboxHandlers } =
        await import('@/lib/workspaces/operations/outbox')
      return workspaceOperationOutboxHandlers
    },
  },
  {
    events: [WORKSPACE_ITEM_RESTAMP_EVENT],
    load: async () => {
      const { itemMoveOutboxHandlers } = await import('@/lib/workspaces/retirement/move/restamp')
      return itemMoveOutboxHandlers
    },
  },
  {
    events: [MOVED_WEBHOOK_CLEANUP_EVENT],
    load: async () => {
      const { movedWebhookCleanupOutboxHandlers } =
        await import('@/lib/workspaces/retirement/move/webhook-cleanup')
      return movedWebhookCleanupOutboxHandlers
    },
  },
  {
    events: [MEETING_DOC_RECONCILE_EVENT, MEETING_DOC_RETIRE_EVENT],
    load: async () => {
      const { meetingDocOutboxHandlers } = await import('@/lib/meetings/documents/outbox')
      return meetingDocOutboxHandlers
    },
  },
  {
    events: [MEETING_SUMMARY_EVENT],
    load: async () => {
      const { meetingSummaryOutboxHandlers } = await import('@/lib/meetings/summary/outbox')
      return meetingSummaryOutboxHandlers
    },
  },
  {
    events: [MEETING_REFINE_EVENT],
    load: async () => {
      const { meetingRefineOutboxHandlers } = await import('@/lib/meetings/refine/outbox')
      return meetingRefineOutboxHandlers
    },
  },
  {
    events: [MEETING_BATCH_USAGE_EVENT],
    load: async () => {
      const { meetingBatchUsageOutboxHandlers } = await import('@/lib/meetings/refine/usage')
      return meetingBatchUsageOutboxHandlers
    },
  },
  {
    events: [GLEAN_IMPORT_NOTICE_EVENT],
    load: async () => {
      const { gleanImportOutboxHandlers } = await import('@/lib/glean/import/outbox')
      return gleanImportOutboxHandlers
    },
  },
  {
    events: [SCIM_DEFERRED_PROJECTION_EVENT],
    load: async () => {
      const { scimProjectionOutboxHandlers } = await import('@/ee/scim/lib/projection/deferred')
      return scimProjectionOutboxHandlers
    },
  },
  {
    events: [FORK_CONTENT_COPY_EVENT],
    load: async () => {
      const { forkContentOutboxHandlers } =
        await import('@/ee/workspace-forking/application/content-outbox')
      return forkContentOutboxHandlers
    },
  },
]
