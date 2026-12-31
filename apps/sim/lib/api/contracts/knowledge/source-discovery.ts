import { z } from 'zod'
import { gitLabPermissionInputSchema } from '@/lib/api/contracts/knowledge/gitlab-permissions'
import { nonEmptyIdSchema, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

export const sourceDiscoveryInputSchema = z.strictObject({
  sourceId: nonEmptyIdSchema
    .optional()
    .describe('Existing source ID. Omit only for new group setup.'),
  expectedRevision: gitLabPermissionInputSchema.shape.expectedRevision,
  importId: nonEmptyIdSchema
    .optional()
    .describe('Set only after uploading all parts, to discover again for import completion.'),
  setup: z
    .strictObject({
      mode: gitLabPermissionInputSchema.shape.mode,
      apiKey: z
        .string()
        .min(1)
        .max(8192)
        .optional()
        .describe(
          'GitLab token or secret reference. Omit to reuse the saved token for the same host.'
        ),
      sourceConfig: z
        .strictObject({
          host: z.string().trim().min(1).max(512).describe('GitLab host.'),
          group: z.string().trim().min(1).max(1024).describe('GitLab group ID or path.'),
          includeSubgroups: z
            .enum(['true', 'false'])
            .optional()
            .describe('Include projects in descendant groups.'),
        })
        .describe('Group scope for setup.'),
    })
    .optional()
    .describe('Supply only for a new or edited group connection. Omit for a permission refresh.'),
})
export type SourceDiscoveryInput = z.output<typeof sourceDiscoveryInputSchema>

export const sourceDiscoveryStatusSchema = z.strictObject({
  discoveryId: z.uuid().optional().describe('Discovery identifier. Omitted for a single project.'),
  status: z
    .enum(['pending', 'ready', 'failed'])
    .describe('Only ready discoveries can be used to save changes.'),
  projects: z.number().int().nonnegative().describe('Number of projects listed.'),
  total: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Total project count if provided by GitLab.'),
  error: z.string().optional().describe('Reason a discovery failed.'),
})
export type SourceDiscoveryStatus = z.output<typeof sourceDiscoveryStatusSchema>
const path = '/api/knowledge/gitlab/discovery'
const response = {
  mode: 'json',
  schema: z.strictObject({ success: z.literal(true), data: sourceDiscoveryStatusSchema }),
} as const
export const startSourceDiscoveryContract = defineRouteContract({
  method: 'POST',
  path,
  body: sourceDiscoveryInputSchema.extend({ organizationId: organizationIdSchema }),
  response,
})
export const readSourceDiscoveryContract = defineRouteContract({
  method: 'GET',
  path,
  query: z.strictObject({ organizationId: organizationIdSchema, discoveryId: z.uuid() }),
  response,
})
