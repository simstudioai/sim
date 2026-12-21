import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

export const environmentVariableSchema = z.object({
  key: z.string(),
  value: z.string(),
})

const environmentVariablesSchema = z.record(z.string(), z.string())

const personalEnvironmentDataSchema = z.record(z.string(), environmentVariableSchema)

export const workspaceEnvironmentDataSchema = z.object({
  workspace: environmentVariablesSchema.default({}),
  personal: environmentVariablesSchema.default({}),
  conflicts: z.array(z.string()).default([]),
  /** Workspace secret names the caller can see that have a record but no value yet. */
  unsetWorkspace: z.array(z.string()).optional(),
})

const workspaceEnvironmentParamsSchema = z.object({
  id: z.string().min(1),
})

const savePersonalEnvironmentBodySchema = z.object({
  variables: environmentVariablesSchema,
})

const upsertWorkspaceEnvironmentBodySchema = savePersonalEnvironmentBodySchema.extend({
  /**
   * Names in `variables` that the caller has not seen a value for. If any already has a different
   * value, nothing is saved and the route answers 409 with
   * {@link workspaceEnvironmentConflictSchema}. A name left out is replaced whatever value it has.
   */
  expectUnset: z.array(z.string()).optional(),
})

/** The body of the 409 that refuses a save whose `expectUnset` no longer holds. */
export const workspaceEnvironmentConflictSchema = z.object({
  error: z.string(),
  /** Every `expectUnset` name that already has a different value. */
  alreadySet: z.array(z.string()),
})

export type WorkspaceEnvironmentConflict = z.output<typeof workspaceEnvironmentConflictSchema>

const removeWorkspaceEnvironmentBodySchema = z.object({
  keys: z.array(z.string()).min(1),
})

const successResponseSchema = z.object({
  success: z.literal(true),
})

export const getPersonalEnvironmentContract = defineRouteContract({
  method: 'GET',
  path: '/api/environment',
  response: {
    mode: 'json',
    schema: z.object({
      data: personalEnvironmentDataSchema,
    }),
  },
})

export const savePersonalEnvironmentContract = defineRouteContract({
  method: 'POST',
  path: '/api/environment',
  body: savePersonalEnvironmentBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

export const getWorkspaceEnvironmentContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/environment',
  params: workspaceEnvironmentParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      data: workspaceEnvironmentDataSchema,
    }),
  },
})

export const upsertWorkspaceEnvironmentContract = defineRouteContract({
  method: 'PUT',
  path: '/api/workspaces/[id]/environment',
  params: workspaceEnvironmentParamsSchema,
  body: upsertWorkspaceEnvironmentBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

export const removeWorkspaceEnvironmentContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/environment',
  params: workspaceEnvironmentParamsSchema,
  body: removeWorkspaceEnvironmentBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})
