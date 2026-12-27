import { z } from 'zod'
import {
  customSearchQueriesSchema,
  customSearchRevisionSchema,
  customSearchSetupSchema,
  customSearchStateSchema,
  customSearchToolCallSchema,
  customSearchToolsSchema,
  customSearchTrialSchema,
} from '@/lib/api/contracts/custom-search-setup'
import { listCustomSourcesContract } from '@/lib/api/contracts/custom-search-sources'
import {
  searchSourcePageSchema,
  searchSourceSummarySchema,
} from '@/lib/api/contracts/knowledge/connectors'
import {
  searchIntegrationApprovalSchema,
  searchIntegrationStatusSchema,
} from '@/lib/api/contracts/knowledge/search-integrations'

const connectorTypeSchema = z.string().trim().min(1).max(100)
const sourceIdSchema = z.string().min(1).max(128).describe('A sourceId from custom_list.')

/** Organization and actor are supplied only by the authenticated conversation. */
export const organizationSearchSourcesInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('list'),
    cursor: z.string().min(1).max(1024).optional(),
    connectorType: connectorTypeSchema.optional(),
    search: z.string().trim().max(200).optional(),
  }),
  z.strictObject({ action: z.literal('get'), connectorId: z.string().min(1).max(255) }),
  z.strictObject({ action: z.literal('providers') }),
  z.strictObject({
    action: z.literal('setup'),
    connectorType: connectorTypeSchema,
    accessMode: z.enum(['admin', 'members']),
  }),
  z.strictObject({
    action: z.literal('approve'),
    connectorType: connectorTypeSchema,
    approved: z.boolean(),
  }),
  z.strictObject({ action: z.literal('custom_list') }),
  z.strictObject({ action: z.literal('custom_setup'), sourceId: sourceIdSchema }),
  z.strictObject({
    action: z.literal('custom_tools'),
    sourceId: sourceIdSchema,
    names: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(10)
      .optional()
      .describe('Tools to return in full, with their inputs. Omit for every read tool in brief.'),
  }),
  z.strictObject({
    action: z.literal('custom_call'),
    sourceId: sourceIdSchema,
    tool: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    action: z.literal('custom_try'),
    sourceId: sourceIdSchema,
    setup: customSearchSetupSchema
      .optional()
      .describe(
        'The draft to try. Omit to try the saved setup. A try sends no dates, so check date arguments with custom_call.'
      ),
    queries: customSearchQueriesSchema,
  }),
  z.strictObject({
    action: z.literal('custom_save'),
    sourceId: sourceIdSchema,
    setup: customSearchSetupSchema,
    queries: customSearchQueriesSchema,
    expectedRevision: customSearchRevisionSchema.describe('The revision custom_setup returned.'),
  }),
])
export type OrganizationSearchSourcesInput = z.output<typeof organizationSearchSourcesInputSchema>

export const organizationSearchSourcesOutputSchema = z.discriminatedUnion('action', [
  searchSourcePageSchema.extend({ action: z.literal('list') }),
  z.object({ action: z.literal('get'), source: searchSourceSummarySchema }),
  z.object({
    action: z.literal('providers'),
    providers: z.array(searchIntegrationStatusSchema).max(100),
  }),
  z.object({
    action: z.literal('setup'),
    connectorType: connectorTypeSchema,
    name: z.string().max(255),
    accessMode: z.enum(['admin', 'members']),
    setupUrl: z.string().max(2048),
    status: z.literal('requires_user_setup'),
  }),
  searchIntegrationApprovalSchema.extend({ action: z.literal('approve'), changed: z.boolean() }),
  listCustomSourcesContract.response.schema.extend({ action: z.literal('custom_list') }),
  customSearchStateSchema.extend({ action: z.literal('custom_setup') }),
  customSearchToolsSchema.extend({ action: z.literal('custom_tools') }),
  customSearchToolCallSchema.extend({ action: z.literal('custom_call') }),
  customSearchTrialSchema.extend({ action: z.literal('custom_try') }),
  z.object({
    action: z.literal('custom_save'),
    saved: z.boolean(),
    revision: customSearchRevisionSchema,
    trial: customSearchTrialSchema,
  }),
])
export type OrganizationSearchSourcesOutput = z.output<typeof organizationSearchSourcesOutputSchema>
