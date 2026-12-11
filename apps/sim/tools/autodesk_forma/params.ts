/**
 * Param groups shared by the Autodesk Forma tools, as plain object constants so a tool spreads
 * them (`...FORMA_PROJECT_PARAMS`) and the docs generator can still read every row from source.
 */

import type { ToolConfig } from '@/tools/types'

type ToolParams = ToolConfig['params']

export const FORMA_PROJECT_PARAMS = {
  projectId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'ACC project ID, with or without the "b." prefix Data Management uses (e.g., "b.a4be0c34a-4ab7" or "a4be0c34a-4ab7")',
  },
} as const satisfies ToolParams

/**
 * The region override for ACC APIs that read a region header (Issues, Account Admin). Unlike the
 * other Autodesk APIs, an unset region sends no header and ACC routes the request itself.
 */
export const FORMA_REGION_PARAMS = {
  region: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description:
      'Data center region: US, EMEA, AUS, CAN, DEU, IND, JPN, or GBR. Leave empty to let ACC route the request automatically (an app-only credential uses its saved region when it has one)',
  },
} as const satisfies ToolParams

/** The Issues variant of {@link FORMA_REGION_PARAMS}: Issues takes user tokens only. */
export const FORMA_ISSUES_REGION_PARAMS = {
  region: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description:
      'Data center region: US, EMEA, AUS, CAN, DEU, IND, JPN, or GBR. Leave empty to let ACC route the request automatically',
  },
} as const satisfies ToolParams

export const FORMA_HUB_PARAMS = {
  hubId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'ACC account ID, or the Data Management hub ID it comes from (the "b." prefix is removed automatically)',
  },
} as const satisfies ToolParams

/** The ACC user an app-only (2-legged) Sheets call acts for, sent as `x-user-id`. */
export const FORMA_ACT_AS_USER_PARAMS = {
  userId: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description:
      'ACC user ID or Autodesk ID to act as, sent as x-user-id. Optional with an app-only credential; required when the app uses user impersonation. Ignored with a user connection',
  },
} as const satisfies ToolParams

export const FORMA_OFFSET_PARAMS = {
  offset: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Number of results to skip, for paging (default 0)',
  },
} as const satisfies ToolParams

/** Optional issue fields shared by create and update. */
export const FORMA_ISSUE_FIELD_PARAMS = {
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Issue description (max 1,000 characters)',
  },
  assignedTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Autodesk ID of the user, company, or role to assign. Set Assignee Type for a company or role',
  },
  assignedToType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Assignee kind: user (default), company, or role. Used only with Assigned To',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date (YYYY-MM-DD)',
  },
  startDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Start date (YYYY-MM-DD)',
  },
  locationId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location Breakdown Structure (LBS) location ID',
  },
  locationDetails: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location as free text (max 250 characters)',
  },
  rootCauseId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Root cause ID from List Issue Root Causes',
  },
  published: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the issue is published (visible beyond its creator)',
  },
  watchers: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated Autodesk IDs of watchers',
  },
  customAttributes: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Custom attribute values as a JSON array, e.g. [{"attributeDefinitionId":"<id>","value":"Level 2"}]. Values are strings, numbers, or null; list attributes take an option ID',
  },
} as const satisfies ToolParams

/** Optional RFI fields shared by create and update, as the RFIs v3 reference tables list them. */
export const FORMA_RFI_FIELD_PARAMS = {
  question: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'The question being asked',
  },
  suggestedAnswer: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'A suggested answer',
  },
  assignedTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated Autodesk IDs of the users to assign. Submitting or opening an RFI needs an assignee',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date (ISO 8601, e.g., 2026-03-01T00:00:00.000Z)',
  },
  priority: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Priority as configured for the project (e.g., High, Normal, Low)',
  },
  costImpact: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cost impact: Yes, No, or Unknown',
  },
  scheduleImpact: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Schedule impact: Yes, No, or Unknown',
  },
  locationDescription: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location as free text',
  },
  locations: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated Location Breakdown Structure (LBS) location IDs',
  },
  reference: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'External reference (max 20 characters)',
  },
  discipline: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated disciplines, exactly as configured for the project',
  },
  category: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated categories, exactly as configured for the project (case-sensitive)',
  },
  coReviewers: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Co-reviewers: comma-separated user Autodesk IDs, or a JSON array like [{"id":"<id>","type":"user"}] where type is user, role, or company. On update this replaces the list; [] clears it',
  },
  watchers: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Watchers notified of changes: comma-separated user Autodesk IDs, or a JSON array like [{"id":"<id>","type":"role"}] where type is user, role, or company. On update this replaces the list; [] clears it',
  },
} as const satisfies ToolParams
