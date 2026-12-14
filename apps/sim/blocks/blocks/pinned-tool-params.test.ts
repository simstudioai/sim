import { buildCanonicalIndex, isCanonicalPair } from '@sim/workflow-code/catalog/canonical-index'
import { describe, expect, it } from 'vitest'
import { AshbyBlock } from '@/blocks/blocks/ashby'
import { AttioBlock } from '@/blocks/blocks/attio'
import { ClerkBlock } from '@/blocks/blocks/clerk'
import { ClickUpBlock } from '@/blocks/blocks/clickup'
import { CodaBlock } from '@/blocks/blocks/coda'
import { ConfluenceBlock, ConfluenceV2Block } from '@/blocks/blocks/confluence'
import { DagsterBlock } from '@/blocks/blocks/dagster'
import { DiscordV2Block } from '@/blocks/blocks/discord'
import { DocuSignBlock } from '@/blocks/blocks/docusign'
import { DubBlock } from '@/blocks/blocks/dub'
import { DynamoDBBlock } from '@/blocks/blocks/dynamodb'
import { GitLabBlock } from '@/blocks/blocks/gitlab'
import { GoogleDriveBlock } from '@/blocks/blocks/google_drive'
import { HubSpotBlock } from '@/blocks/blocks/hubspot'
import { IncidentioBlock } from '@/blocks/blocks/incidentio'
import { JiraServiceManagementBlock } from '@/blocks/blocks/jira_service_management'
import { KetchBlock } from '@/blocks/blocks/ketch'
import { KnowledgeBlock } from '@/blocks/blocks/knowledge'
import { MicrosoftDataverseBlock } from '@/blocks/blocks/microsoft_dataverse'
import { MicrosoftExcelV2Block } from '@/blocks/blocks/microsoft_excel'
import { OktaBlock } from '@/blocks/blocks/okta'
import { PitchBookBlock } from '@/blocks/blocks/pitchbook'
import { PolymarketBlock } from '@/blocks/blocks/polymarket'
import { QuiverBlock } from '@/blocks/blocks/quiver'
import { RB2BBlock } from '@/blocks/blocks/rb2b'
import { RipplingBlock } from '@/blocks/blocks/rippling'
import { ShopifyBlock } from '@/blocks/blocks/shopify'
import { SlackBlock } from '@/blocks/blocks/slack'
import { WealthboxBlock } from '@/blocks/blocks/wealthbox'
import { XBlock } from '@/blocks/blocks/x'
import type { BlockConfig } from '@/blocks/types'
import { buildBlockToolParamsTransform } from '@/providers/utils'

/**
 * Runs a block's tool-call transform the way an Agent tool call does, with the stored tool row
 * ahead of the model's arguments (the order least favorable to the pinned values).
 */
function runToolCall(
  block: BlockConfig,
  operation: string,
  stored: Record<string, unknown>,
  modelArgs: Record<string, unknown>
): Record<string, unknown> {
  const storedParams = { operation, ...stored }
  const { paramsTransform } = buildBlockToolParamsTransform({
    operation,
    blockSubBlocks: block.subBlocks,
    blockParamsFn: block.tools.config?.params,
    blockInputDefs: block.inputs,
    toolParams: undefined,
    // canonical-index-unscoped: a tool call never runs in trigger mode.
    canonicalGroups: Object.values(buildCanonicalIndex(block.subBlocks).groupsById).filter(
      isCanonicalPair
    ),
    scopedCanonicalModes: undefined,
    storedParams,
  })
  if (!paramsTransform) throw new Error(`${block.type} has no tool-call transform`)
  return paramsTransform({ ...storedParams, ...modelArgs })
}

const CASES: ReadonlyArray<
  readonly [BlockConfig, string, Record<string, unknown>, Record<string, unknown>]
> = [
  [
    AshbyBlock,
    'change_application_source',
    { changeSourceId: 'src-pinned' },
    { unsetSource: true },
  ],
  [AttioBlock, 'list_tasks', { taskFilterCompleted: 'all' }, { isCompleted: true }],
  [ClerkBlock, 'clerk_create_organization', { orgName: 'Pinned Org' }, { name: 'Model Org' }],
  [ClickUpBlock, 'update_task', { archiveAction: 'none' }, { archived: true }],
  [CodaBlock, 'list_docs', { starred: 'any' }, { isStarred: true }],
  [
    ConfluenceBlock,
    'upload_attachment',
    { attachmentFileName: 'pinned.pdf' },
    { fileName: 'model.pdf' },
  ],
  [ConfluenceV2Block, 'create_space', { spaceName: 'Pinned Space' }, { name: 'Model Space' }],
  [
    DagsterBlock,
    'report_asset_materialization',
    { reportEventType: 'ASSET_MATERIALIZATION' },
    { eventType: 'ASSET_OBSERVATION' },
  ],
  [DiscordV2Block, 'discord_create_thread', { threadVisibility: 'private' }, { isPublic: true }],
  [
    DiscordV2Block,
    'discord_create_channel',
    { botToken: 'bot', serverId: '1', name: 'vc', channelType: '0' },
    { type: 2 },
  ],
  [DocuSignBlock, 'send_envelope', { envelopeStatus: 'sent' }, { status: 'created' }],
  [DubBlock, 'update_link', { linkArchived: 'false' }, { archived: true }],
  [DynamoDBBlock, 'update', { updateReturnValues: 'ALL_NEW' }, { returnValues: 'NONE' }],
  [GitLabBlock, 'gitlab_list_issues', { projectId: '1', issueState: 'all' }, { state: 'closed' }],
  [GoogleDriveBlock, 'list', { listDriveId: 'drive-pinned' }, { driveId: 'drive-model' }],
  [
    GoogleDriveBlock,
    'share',
    { shareType: 'domain', shareAllowFileDiscovery: 'false' },
    { allowFileDiscovery: true },
  ],
  [HubSpotBlock, 'get_lists', { limit: '10' }, { count: 50 }],
  [
    IncidentioBlock,
    'incidentio_actions_update',
    { item_status: 'outstanding' },
    { status: 'completed' },
  ],
  [
    JiraServiceManagementBlock,
    'list_object_schemas',
    { assetIncludeCounts: 'false' },
    { includeCounts: true },
  ],
  [
    KnowledgeBlock,
    'list_chunks',
    { knowledgeBaseId: 'kb-1', documentId: 'doc-1', chunkEnabledFilter: 'all' },
    { enabled: 'true' },
  ],
  [KetchBlock, 'get_consent', { jurisdictionCodeOptional: 'gdpr' }, { jurisdictionCode: 'ccpa' }],
  [MicrosoftDataverseBlock, 'search', { searchEntities: 'account' }, { entities: 'contact' }],
  [MicrosoftExcelV2Block, 'insert_range', { insertShift: 'Down' }, { shift: 'Right' }],
  [OktaBlock, 'okta_create_group', { groupName: 'Pinned Group' }, { name: 'Model Group' }],
  [PitchBookBlock, 'contracts_history', { contractFilter: 'all' }, { activeContract: true }],
  [PolymarketBlock, 'get_market', { marketSlug: 'pinned-market' }, { slug: 'model-market' }],
  [QuiverBlock, 'image_to_svg', { autoCrop: 'false' }, { auto_crop: true }],
  [
    RB2BBlock,
    'email_to_activity',
    { emailAddress: 'pinned@example.com' },
    { email: 'model@example.com' },
  ],
  [RipplingBlock, 'create_custom_object_field', { fieldRequired: 'false' }, { required: true }],
  [
    ShopifyBlock,
    'shopify_cancel_order',
    { orderId: '1', reason: 'OTHER', refundOriginalPayment: 'false' },
    { refundMethod: { originalPaymentMethodsRefund: true } },
  ],
  [SlackBlock, 'invite_to_conversation', { inviteForce: 'false' }, { force: true }],
  [WealthboxBlock, 'write_task', { content: 'Pinned task' }, { description: 'Model task' }],
  [XBlock, 'x_manage_block', { blockAction: 'block' }, { action: 'unblock' }],
]

describe('a value pinned under a block-only field on an agent tool', () => {
  for (const [block, operation, stored, modelArgs] of CASES) {
    it(`${block.type} ${operation} keeps it over the model's argument`, () => {
      const pinned = runToolCall(block, operation, stored, {})
      const withModel = runToolCall(block, operation, stored, modelArgs)

      expect(withModel).toMatchObject(pinned)
      for (const toolParam of Object.keys(modelArgs)) {
        expect(withModel[toolParam]).toEqual(pinned[toolParam])
      }
    })
  }
})
