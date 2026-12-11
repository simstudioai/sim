/**
 * Output schemas for the Autodesk Forma tools, written as literal objects so the docs generator can
 * read them from source. Fields follow the APS reference pages; fields the API marks "Not relevant"
 * are left out.
 */

import type { OutputProperty } from '@/tools/types'

export const ISSUE_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  displayId: {
    type: 'number',
    description: 'Sequential issue number shown in ACC',
    optional: true,
    nullable: true,
  },
  title: { type: 'string', description: 'Issue title', optional: true, nullable: true },
  description: { type: 'string', description: 'Issue description', optional: true, nullable: true },
  status: {
    type: 'string',
    description:
      'Status: draft, open, pending, in_progress, in_review, completed, not_approved, in_dispute, or closed',
    optional: true,
    nullable: true,
  },
  issueTypeId: {
    type: 'string',
    description: 'Issue type ID (the category in the ACC UI)',
    optional: true,
    nullable: true,
  },
  issueSubtypeId: {
    type: 'string',
    description: 'Issue subtype ID (the type in the ACC UI)',
    optional: true,
    nullable: true,
  },
  assignedTo: {
    type: 'string',
    description: 'Autodesk ID of the assigned user, company, or role',
    optional: true,
    nullable: true,
  },
  assignedToType: {
    type: 'string',
    description: 'Assignee kind: user, company, or role',
    optional: true,
    nullable: true,
  },
  dueDate: { type: 'string', description: 'Due date (ISO 8601)', optional: true, nullable: true },
  startDate: {
    type: 'string',
    description: 'Start date (ISO 8601)',
    optional: true,
    nullable: true,
  },
  locationId: {
    type: 'string',
    description: 'Location Breakdown Structure (LBS) location ID',
    optional: true,
    nullable: true,
  },
  locationDetails: {
    type: 'string',
    description: 'Location as free text',
    optional: true,
    nullable: true,
  },
  rootCauseId: { type: 'string', description: 'Root cause ID', optional: true, nullable: true },
  published: {
    type: 'boolean',
    description: 'Whether the issue is published',
    optional: true,
    nullable: true,
  },
  deleted: {
    type: 'boolean',
    description: 'Whether the issue is deleted',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the issue was deleted (ISO 8601)',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who deleted the issue',
    optional: true,
    nullable: true,
  },
  linkedDocuments: {
    type: 'array',
    description:
      'Files the issue is pinned to (pushpins). Legacy: Autodesk is replacing it with placements',
    items: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'TwoDVectorPushpin (3D models) or TwoDRasterPushpin (2D sheets and views)',
          optional: true,
          nullable: true,
        },
        urn: {
          type: 'string',
          description: 'ID of the linked file',
          optional: true,
          nullable: true,
        },
        createdBy: {
          type: 'string',
          description: 'Autodesk ID of the user who created the pushpin',
          optional: true,
          nullable: true,
        },
        createdAt: {
          type: 'string',
          description: 'When the pushpin was created',
          optional: true,
          nullable: true,
        },
        createdAtVersion: {
          type: 'number',
          description: 'File version the pushpin was added to',
          optional: true,
          nullable: true,
        },
        closedBy: {
          type: 'string',
          description: 'Autodesk ID of the user who closed the pushpin issue',
          optional: true,
          nullable: true,
        },
        closedAt: {
          type: 'string',
          description: 'When the pushpin issue was closed',
          optional: true,
          nullable: true,
        },
        closedAtVersion: {
          type: 'number',
          description: 'File version when the pushpin issue was closed',
          optional: true,
          nullable: true,
        },
        details: {
          type: 'json',
          description:
            'Viewable (id, guid, name, is3D), position (x, y, z), objectId, externalId, and viewerState of the pushpin',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  placements: {
    type: 'array',
    description:
      'Where the issue is placed in files (replaces linkedDocuments). Pin positions are not included',
    items: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'Placement type: file',
          optional: true,
          nullable: true,
        },
        lineageUrn: {
          type: 'string',
          description: 'Cross-version ID of the file',
          optional: true,
          nullable: true,
        },
        createdAtVersion: {
          type: 'number',
          description: 'File version the placement was created in',
          optional: true,
          nullable: true,
        },
        viewable: {
          type: 'object',
          description: 'The view within the file',
          optional: true,
          nullable: true,
          properties: {
            guid: { type: 'string', description: 'Viewable GUID', optional: true, nullable: true },
            viewableId: {
              type: 'string',
              description: 'Viewable ID from the design application',
              optional: true,
              nullable: true,
            },
            name: { type: 'string', description: 'Viewable name', optional: true, nullable: true },
            is3D: {
              type: 'boolean',
              description: 'Whether the viewable is 3D',
              optional: true,
              nullable: true,
            },
          },
        },
      },
    },
  },
  permittedStatuses: {
    type: 'array',
    description: 'Statuses the current user can move this issue to',
    items: { type: 'string' },
  },
  permittedAttributes: {
    type: 'array',
    description: 'Attributes the current user can change on this issue',
    items: { type: 'string' },
  },
  permittedActions: {
    type: 'json',
    description:
      'Actions the current user may take on this issue (e.g., assign_all, add_comment, delete)',
    optional: true,
    nullable: true,
  },
  commentCount: {
    type: 'number',
    description: 'Number of comments',
    optional: true,
    nullable: true,
  },
  watchers: {
    type: 'array',
    description: 'Autodesk IDs of the watchers',
    items: { type: 'string' },
  },
  customAttributes: {
    type: 'array',
    description: 'Custom attribute values on the issue',
    items: {
      type: 'object',
      properties: {
        attributeDefinitionId: {
          type: 'string',
          description: 'Custom attribute definition ID',
          optional: true,
          nullable: true,
        },
        value: {
          type: 'json',
          description: 'Value: a string, a number, or null',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'Attribute type: numeric, paragraph, list, or text',
          optional: true,
          nullable: true,
        },
        title: { type: 'string', description: 'Attribute title', optional: true, nullable: true },
      },
    },
  },
  gpsCoordinates: {
    type: 'object',
    description: 'Geographic location of the issue',
    optional: true,
    nullable: true,
    properties: {
      latitude: { type: 'number', description: 'Latitude', optional: true, nullable: true },
      longitude: { type: 'number', description: 'Longitude', optional: true, nullable: true },
    },
  },
  closedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who closed the issue',
    optional: true,
    nullable: true,
  },
  closedAt: {
    type: 'string',
    description: 'When the issue was closed (ISO 8601)',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the issue was created (ISO 8601)',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the issue was last updated (ISO 8601)',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const ISSUE_OUTPUT = {
  type: 'object',
  description: 'The issue',
  properties: ISSUE_PROPERTIES,
} as const satisfies OutputProperty

export const COMMENT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  body: { type: 'string', description: 'Comment text', optional: true, nullable: true },
  createdAt: {
    type: 'string',
    description: 'When the comment was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the author',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const COMMENT_OUTPUT = {
  type: 'object',
  description: 'The comment',
  properties: COMMENT_PROPERTIES,
} as const satisfies OutputProperty

export const ISSUE_TYPE_PROPERTIES = {
  id: { type: 'string', description: 'Issue type ID (the category in the ACC UI)' },
  title: { type: 'string', description: 'Issue type title', optional: true, nullable: true },
  isActive: {
    type: 'boolean',
    description: 'Whether the issue type is active',
    optional: true,
    nullable: true,
  },
  subtypes: {
    type: 'array',
    description:
      'Subtypes (the types in the ACC UI); empty unless subtypes are included. Pass a subtype id as issueSubtypeId when creating an issue',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Issue subtype ID', optional: true, nullable: true },
        issueTypeId: {
          type: 'string',
          description: 'Parent issue type ID',
          optional: true,
          nullable: true,
        },
        title: { type: 'string', description: 'Subtype title', optional: true, nullable: true },
        code: {
          type: 'string',
          description: 'Three-character code shown on the issue pin',
          optional: true,
          nullable: true,
        },
        isActive: {
          type: 'boolean',
          description: 'Whether the subtype is active',
          optional: true,
          nullable: true,
        },
        isReadOnly: {
          type: 'boolean',
          description: 'Whether the subtype is read-only',
          optional: true,
          nullable: true,
        },
        orderIndex: {
          type: 'number',
          description: 'Display order',
          optional: true,
          nullable: true,
        },
        createdBy: {
          type: 'string',
          description: 'Autodesk ID of the creator',
          optional: true,
          nullable: true,
        },
        createdAt: {
          type: 'string',
          description: 'When the subtype was created',
          optional: true,
          nullable: true,
        },
        updatedBy: {
          type: 'string',
          description: 'Autodesk ID of the last updater',
          optional: true,
          nullable: true,
        },
        updatedAt: {
          type: 'string',
          description: 'When the subtype was last updated',
          optional: true,
          nullable: true,
        },
        deletedBy: {
          type: 'string',
          description: 'Autodesk ID of the user who deleted the subtype',
          optional: true,
          nullable: true,
        },
        deletedAt: {
          type: 'string',
          description: 'When the subtype was deleted',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the issue type was created',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the issue type was last updated',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who deleted the issue type',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the issue type was deleted',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const ATTRIBUTE_DEFINITION_PROPERTIES = {
  id: {
    type: 'string',
    description: 'Custom attribute definition ID (use as attributeDefinitionId)',
  },
  title: { type: 'string', description: 'Attribute title', optional: true, nullable: true },
  description: {
    type: 'string',
    description: 'Attribute description',
    optional: true,
    nullable: true,
  },
  dataType: {
    type: 'string',
    description: 'Data type: list, text, paragraph, or numeric',
    optional: true,
    nullable: true,
  },
  metadata: {
    type: 'object',
    description: 'For list attributes, the allowed options',
    optional: true,
    nullable: true,
    properties: {
      list: {
        type: 'object',
        description: 'The list options',
        optional: true,
        nullable: true,
        properties: {
          options: {
            type: 'array',
            description: 'Options: an id and the value shown in ACC',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Option ID', optional: true, nullable: true },
                value: {
                  type: 'string',
                  description: 'Option value',
                  optional: true,
                  nullable: true,
                },
              },
            },
          },
        },
      },
    },
  },
  createdAt: {
    type: 'string',
    description: 'When the attribute was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the attribute was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the attribute was deleted',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who deleted the attribute',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const ROOT_CAUSE_CATEGORY_PROPERTIES = {
  id: { type: 'string', description: 'Root cause category ID' },
  title: { type: 'string', description: 'Category title', optional: true, nullable: true },
  isActive: {
    type: 'boolean',
    description: 'Whether the category is active',
    optional: true,
    nullable: true,
  },
  rootCauses: {
    type: 'array',
    description: 'Root causes in this category. Pass a root cause id as rootCauseId on an issue',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Root cause ID', optional: true, nullable: true },
        rootCauseCategoryId: {
          type: 'string',
          description: 'Parent category ID',
          optional: true,
          nullable: true,
        },
        title: { type: 'string', description: 'Root cause title', optional: true, nullable: true },
        isActive: {
          type: 'boolean',
          description: 'Whether the root cause is active',
          optional: true,
          nullable: true,
        },
        deletedAt: {
          type: 'string',
          description: 'When the root cause was deleted',
          optional: true,
          nullable: true,
        },
        deletedBy: {
          type: 'string',
          description: 'Autodesk ID of the user who deleted the root cause',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  createdAt: {
    type: 'string',
    description: 'When the category was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the category was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the category was deleted',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who deleted the category',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const RFI_PROPERTIES = {
  id: { type: 'string', description: 'RFI ID' },
  customIdentifier: {
    type: 'string',
    description: 'RFI number shown in ACC',
    optional: true,
    nullable: true,
  },
  title: { type: 'string', description: 'RFI title', optional: true, nullable: true },
  question: { type: 'string', description: 'The question asked', optional: true, nullable: true },
  status: {
    type: 'string',
    description:
      'Status. US workflow: draft, submitted, open, answered, rejected, closed, void. EU workflow: draft, submitted, openRev1, openRev2, answeredRev1, answeredManager, closed, void',
    optional: true,
    nullable: true,
  },
  previousStatus: {
    type: 'string',
    description: 'Status before the last change',
    optional: true,
    nullable: true,
  },
  workflowType: {
    type: 'string',
    description: 'Workflow: US or EU',
    optional: true,
    nullable: true,
  },
  rfiTypeId: { type: 'string', description: 'RFI type ID', optional: true, nullable: true },
  managerId: {
    type: 'string',
    description: 'Autodesk ID of the RFI manager',
    optional: true,
    nullable: true,
  },
  constructionManagerId: {
    type: 'string',
    description: 'Autodesk ID of the construction manager',
    optional: true,
    nullable: true,
  },
  dueDate: { type: 'string', description: 'Due date (ISO 8601)', optional: true, nullable: true },
  locationDescription: {
    type: 'string',
    description: 'Location as free text',
    optional: true,
    nullable: true,
  },
  commentsCount: {
    type: 'number',
    description: 'Number of comments',
    optional: true,
    nullable: true,
  },
  officialResponse: {
    type: 'string',
    description: 'Official response text',
    optional: true,
    nullable: true,
  },
  officialResponseStatus: {
    type: 'string',
    description: 'Official response status (e.g., unanswered or answered)',
    optional: true,
    nullable: true,
  },
  suggestedAnswer: {
    type: 'string',
    description: 'Suggested answer from the creator',
    optional: true,
    nullable: true,
  },
  costImpact: {
    type: 'string',
    description: 'Cost impact: Yes, No, Unknown, or null',
    optional: true,
    nullable: true,
  },
  scheduleImpact: {
    type: 'string',
    description: 'Schedule impact: Yes, No, Unknown, or null',
    optional: true,
    nullable: true,
  },
  priority: {
    type: 'string',
    description: 'Priority as configured for the project (e.g., High, Normal, Low)',
    optional: true,
    nullable: true,
  },
  reference: {
    type: 'string',
    description: 'External reference (max 20 characters)',
    optional: true,
    nullable: true,
  },
  virtualFolderUrn: {
    type: 'string',
    description: 'Folder for RFI attachments; set shortly after the RFI is created',
    optional: true,
    nullable: true,
  },
  respondedAt: {
    type: 'string',
    description: 'When the RFI was responded to',
    optional: true,
    nullable: true,
  },
  respondedBy: {
    type: 'string',
    description: 'Autodesk ID of the responder',
    optional: true,
    nullable: true,
  },
  answeredAt: {
    type: 'string',
    description: 'When the RFI was answered',
    optional: true,
    nullable: true,
  },
  answeredBy: {
    type: 'string',
    description: 'Autodesk ID of the user who answered',
    optional: true,
    nullable: true,
  },
  closedAt: {
    type: 'string',
    description: 'When the RFI was closed',
    optional: true,
    nullable: true,
  },
  closedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who closed the RFI',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the RFI was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the RFI was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  assignedTo: {
    type: 'array',
    description: 'Assignees',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  architects: {
    type: 'array',
    description: 'Architects',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  reviewers: {
    type: 'array',
    description: 'Reviewers',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  coReviewers: {
    type: 'array',
    description: 'Co-reviewers',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  watchers: {
    type: 'array',
    description: 'Watchers',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  officialResponseActors: {
    type: 'array',
    description: 'Who gave the official response',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Autodesk ID of the user, or the role or company ID',
          optional: true,
          nullable: true,
        },
        type: {
          type: 'string',
          description: 'user, role, or company',
          optional: true,
          nullable: true,
        },
      },
    },
  },
  locations: {
    type: 'array',
    description: 'Location Breakdown Structure (LBS) location IDs',
    items: { type: 'string' },
  },
  discipline: { type: 'array', description: 'Disciplines', items: { type: 'string' } },
  category: { type: 'array', description: 'Categories', items: { type: 'string' } },
  customAttributes: {
    type: 'array',
    description: 'Custom attribute values',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Custom attribute ID', optional: true, nullable: true },
        values: { type: 'array', description: 'Selected values', items: { type: 'string' } },
        isSelectable: {
          type: 'boolean',
          description: 'Whether the attribute is a selectable list',
          optional: true,
          nullable: true,
        },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const RFI_OUTPUT = {
  type: 'object',
  description: 'The RFI',
  properties: RFI_PROPERTIES,
} as const satisfies OutputProperty

export const SUBMITTAL_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Submittal item ID' },
  identifier: {
    type: 'number',
    description: 'Sequential item number',
    optional: true,
    nullable: true,
  },
  customIdentifier: {
    type: 'string',
    description: 'Custom item number, or null when unnumbered',
    optional: true,
    nullable: true,
  },
  customIdentifierHumanReadable: {
    type: 'string',
    description: 'Item number as shown in ACC',
    optional: true,
    nullable: true,
  },
  title: { type: 'string', description: 'Item title', optional: true, nullable: true },
  description: { type: 'string', description: 'Item description', optional: true, nullable: true },
  typeId: { type: 'string', description: 'Item type ID', optional: true, nullable: true },
  specId: { type: 'string', description: 'Spec section ID', optional: true, nullable: true },
  specIdentifier: {
    type: 'string',
    description: 'Spec section number',
    optional: true,
    nullable: true,
  },
  specTitle: { type: 'string', description: 'Spec section title', optional: true, nullable: true },
  subsection: { type: 'string', description: 'Spec subsection', optional: true, nullable: true },
  priority: {
    type: 'string',
    description: 'Priority: Low, Normal, or High',
    optional: true,
    nullable: true,
  },
  revision: { type: 'number', description: 'Revision number', optional: true, nullable: true },
  stateId: {
    type: 'string',
    description:
      'Workflow state: sbc-1 (waiting for submission), mgr-1 (open, submitted), rev (in review), mgr-2 (reviewed), sbc-2 (closed), void, or draft',
    optional: true,
    nullable: true,
  },
  statusId: {
    type: 'string',
    description: 'Status: 1 required, 2 open, 3 closed, 4 void, 5 empty, 6 draft',
    optional: true,
    nullable: true,
  },
  ballInCourtType: {
    type: 'string',
    description: 'Who holds the ball in court: reviewer, manager, or subcontractor',
    optional: true,
    nullable: true,
  },
  manager: { type: 'string', description: 'Manager ID', optional: true, nullable: true },
  managerType: {
    type: 'string',
    description: 'Manager kind: 1 user, 2 company, 3 role',
    optional: true,
    nullable: true,
  },
  subcontractor: {
    type: 'string',
    description: 'Subcontractor ID',
    optional: true,
    nullable: true,
  },
  subcontractorType: {
    type: 'string',
    description: 'Subcontractor kind: 1 user, 2 company, 3 role',
    optional: true,
    nullable: true,
  },
  dueDate: { type: 'string', description: 'Due date (YYYY-MM-DD)', optional: true, nullable: true },
  requiredOnJobDate: {
    type: 'string',
    description: 'Required on job date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  requiredDate: {
    type: 'string',
    description: 'Required date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  requiredApprovalDate: {
    type: 'string',
    description: 'Required approval date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  submitterDueDate: {
    type: 'string',
    description: 'Submitter due date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  managerDueDate: {
    type: 'string',
    description: 'Manager due date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  leadTime: { type: 'number', description: 'Lead time in days', optional: true, nullable: true },
  sentToSubmitter: {
    type: 'string',
    description: 'When the item was sent to the submitter',
    optional: true,
    nullable: true,
  },
  receivedFromSubmitter: {
    type: 'string',
    description: 'When the item was received from the submitter',
    optional: true,
    nullable: true,
  },
  sentToReview: {
    type: 'string',
    description: 'When the item was sent to review',
    optional: true,
    nullable: true,
  },
  receivedFromReview: {
    type: 'string',
    description: 'When the item was received from review',
    optional: true,
    nullable: true,
  },
  publishedDate: {
    type: 'string',
    description: 'When the item was published',
    optional: true,
    nullable: true,
  },
  respondedAt: {
    type: 'string',
    description: 'When the item was responded to',
    optional: true,
    nullable: true,
  },
  submittedBy: {
    type: 'string',
    description: 'Autodesk ID of the submitter',
    optional: true,
    nullable: true,
  },
  sentToReviewBy: {
    type: 'string',
    description: 'Autodesk ID of the user who sent it to review',
    optional: true,
    nullable: true,
  },
  publishedBy: {
    type: 'string',
    description: 'Autodesk ID of the publisher',
    optional: true,
    nullable: true,
  },
  respondedBy: {
    type: 'string',
    description: 'Autodesk ID of the responder',
    optional: true,
    nullable: true,
  },
  responseId: { type: 'string', description: 'Review response ID', optional: true, nullable: true },
  responseComment: {
    type: 'string',
    description: 'Review response comment',
    optional: true,
    nullable: true,
  },
  packageId: { type: 'string', description: 'Package ID', optional: true, nullable: true },
  packageIdentifier: {
    type: 'string',
    description: 'Package number',
    optional: true,
    nullable: true,
  },
  packageTitle: { type: 'string', description: 'Package title', optional: true, nullable: true },
  packageSpecIdentifier: {
    type: 'string',
    description: 'Package spec section number',
    optional: true,
    nullable: true,
  },
  folderUrn: {
    type: 'string',
    description: 'Folder holding the item attachments',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the item was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the item was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  ballInCourtUsers: {
    type: 'array',
    description: 'Users who hold the ball in court',
    items: { type: 'string' },
  },
  ballInCourtCompanies: {
    type: 'array',
    description: 'Companies that hold the ball in court',
    items: { type: 'string' },
  },
  ballInCourtRoles: {
    type: 'array',
    description: 'Roles that hold the ball in court',
    items: { type: 'string' },
  },
  watchers: {
    type: 'array',
    description: 'Watchers',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Watcher ID', optional: true, nullable: true },
        userType: { type: 'string', description: 'Watcher kind', optional: true, nullable: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const SUBMITTAL_ITEM_OUTPUT = {
  type: 'object',
  description: 'The submittal item',
  properties: SUBMITTAL_ITEM_PROPERTIES,
} as const satisfies OutputProperty

export const SHEET_PROPERTIES = {
  id: { type: 'string', description: 'Sheet ID' },
  number: { type: 'string', description: 'Sheet number', optional: true, nullable: true },
  title: { type: 'string', description: 'Sheet title', optional: true, nullable: true },
  versionSet: {
    type: 'object',
    description: 'Version set the sheet belongs to',
    optional: true,
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Version set ID', optional: true, nullable: true },
      name: { type: 'string', description: 'Version set name', optional: true, nullable: true },
      issuanceDate: {
        type: 'string',
        description: 'Issuance date (YYYY-MM-DD)',
        optional: true,
        nullable: true,
      },
      deleted: {
        type: 'boolean',
        description: 'Whether the version set is deleted',
        optional: true,
        nullable: true,
      },
    },
  },
  isCurrent: {
    type: 'boolean',
    description: 'Whether this is the current version of the sheet',
    optional: true,
    nullable: true,
  },
  uploadFileName: {
    type: 'string',
    description: 'Name of the uploaded file the sheet came from',
    optional: true,
    nullable: true,
  },
  uploadId: { type: 'string', description: 'Upload ID', optional: true, nullable: true },
  viewable: {
    type: 'object',
    description: 'Viewer reference for the sheet',
    optional: true,
    nullable: true,
    properties: {
      urn: { type: 'string', description: 'Viewable URN', optional: true, nullable: true },
      guid: { type: 'string', description: 'Viewable GUID', optional: true, nullable: true },
    },
  },
  collection: {
    type: 'object',
    description: 'Collection the item belongs to, or null when ungrouped',
    optional: true,
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Collection ID', optional: true, nullable: true },
      name: { type: 'string', description: 'Collection name', optional: true, nullable: true },
    },
  },
  tags: { type: 'array', description: 'Tags', items: { type: 'string' } },
  paperSize: { type: 'array', description: 'Paper size', items: { type: 'number' } },
  deleted: {
    type: 'boolean',
    description: 'Whether the sheet is deleted',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the sheet was deleted',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'ID of the user who deleted the sheet',
    optional: true,
    nullable: true,
  },
  deletedByName: {
    type: 'string',
    description: 'Name of the user who deleted the sheet',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the sheet was created',
    optional: true,
    nullable: true,
  },
  createdBy: { type: 'string', description: 'ID of the creator', optional: true, nullable: true },
  createdByName: {
    type: 'string',
    description: 'Name of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the sheet was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedByName: {
    type: 'string',
    description: 'Name of the last updater',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const VERSION_SET_PROPERTIES = {
  id: { type: 'string', description: 'Version set ID' },
  name: { type: 'string', description: 'Version set name', optional: true, nullable: true },
  issuanceDate: {
    type: 'string',
    description: 'Issuance date (YYYY-MM-DD)',
    optional: true,
    nullable: true,
  },
  collection: {
    type: 'object',
    description: 'Collection the item belongs to, or null when ungrouped',
    optional: true,
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Collection ID', optional: true, nullable: true },
      name: { type: 'string', description: 'Collection name', optional: true, nullable: true },
    },
  },
  createdAt: {
    type: 'string',
    description: 'When the version set was created',
    optional: true,
    nullable: true,
  },
  createdBy: { type: 'string', description: 'ID of the creator', optional: true, nullable: true },
  createdByName: {
    type: 'string',
    description: 'Name of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the version set was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedByName: {
    type: 'string',
    description: 'Name of the last updater',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const ACCOUNT_PROJECT_PROPERTIES = {
  id: {
    type: 'string',
    description: 'Project ID (no "b." prefix; Data Management uses "b." + this ID)',
  },
  name: { type: 'string', description: 'Project name', optional: true, nullable: true },
  accountId: { type: 'string', description: 'Account ID', optional: true, nullable: true },
  status: {
    type: 'string',
    description: 'Status: active, pending, archived, or suspended',
    optional: true,
    nullable: true,
  },
  type: { type: 'string', description: 'Project type', optional: true, nullable: true },
  classification: {
    type: 'string',
    description: 'Classification: production, template, component, or sample',
    optional: true,
    nullable: true,
  },
  platform: {
    type: 'string',
    description: 'Platform: acc or bim360',
    optional: true,
    nullable: true,
  },
  jobNumber: { type: 'string', description: 'Job number', optional: true, nullable: true },
  startDate: { type: 'string', description: 'Start date', optional: true, nullable: true },
  endDate: { type: 'string', description: 'End date', optional: true, nullable: true },
  projectValue: {
    type: 'json',
    description: 'Project value and currency',
    optional: true,
    nullable: true,
  },
  addressLine1: { type: 'string', description: 'Address line 1', optional: true, nullable: true },
  addressLine2: { type: 'string', description: 'Address line 2', optional: true, nullable: true },
  city: { type: 'string', description: 'City', optional: true, nullable: true },
  stateOrProvince: {
    type: 'string',
    description: 'State or province',
    optional: true,
    nullable: true,
  },
  postalCode: { type: 'string', description: 'Postal code', optional: true, nullable: true },
  country: { type: 'string', description: 'Country', optional: true, nullable: true },
  latitude: { type: 'string', description: 'Latitude', optional: true, nullable: true },
  longitude: { type: 'string', description: 'Longitude', optional: true, nullable: true },
  timezone: { type: 'string', description: 'Time zone', optional: true, nullable: true },
  constructionType: {
    type: 'string',
    description: 'Construction type',
    optional: true,
    nullable: true,
  },
  deliveryMethod: {
    type: 'string',
    description: 'Delivery method',
    optional: true,
    nullable: true,
  },
  contractType: { type: 'string', description: 'Contract type', optional: true, nullable: true },
  currentPhase: { type: 'string', description: 'Current phase', optional: true, nullable: true },
  businessUnitId: {
    type: 'string',
    description: 'Business unit ID',
    optional: true,
    nullable: true,
  },
  lastSignIn: {
    type: 'string',
    description: 'Last sign-in to the project',
    optional: true,
    nullable: true,
  },
  imageUrl: { type: 'string', description: 'Project image URL', optional: true, nullable: true },
  thumbnailImageUrl: {
    type: 'string',
    description: 'Project thumbnail URL',
    optional: true,
    nullable: true,
  },
  memberGroupId: { type: 'string', description: 'Member group ID', optional: true, nullable: true },
  adminGroupId: { type: 'string', description: 'Admin group ID', optional: true, nullable: true },
  templateId: {
    type: 'string',
    description: 'Template the project was created from',
    optional: true,
    nullable: true,
  },
  sheetCount: { type: 'number', description: 'Number of sheets', optional: true, nullable: true },
  companyCount: {
    type: 'number',
    description: 'Number of companies',
    optional: true,
    nullable: true,
  },
  memberCount: { type: 'number', description: 'Number of members', optional: true, nullable: true },
  products: {
    type: 'array',
    description: 'Products enabled on the project',
    items: { type: 'json' },
  },
  createdAt: {
    type: 'string',
    description: 'When the project was created',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the project was last updated',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const PROJECT_USER_PROPERTIES = {
  id: { type: 'string', description: 'ACC user ID' },
  autodeskId: {
    type: 'string',
    description: 'Autodesk ID (use for Issue and RFI assignees and watchers)',
    optional: true,
    nullable: true,
  },
  email: { type: 'string', description: 'Email address', optional: true, nullable: true },
  name: { type: 'string', description: 'Full name', optional: true, nullable: true },
  firstName: { type: 'string', description: 'First name', optional: true, nullable: true },
  lastName: { type: 'string', description: 'Last name', optional: true, nullable: true },
  jobTitle: { type: 'string', description: 'Job title', optional: true, nullable: true },
  phone: {
    type: 'object',
    description: 'Phone number',
    optional: true,
    nullable: true,
    properties: {
      number: { type: 'string', description: 'Phone number', optional: true, nullable: true },
      phoneType: { type: 'string', description: 'Phone type', optional: true, nullable: true },
      extension: { type: 'string', description: 'Extension', optional: true, nullable: true },
    },
  },
  companyId: { type: 'string', description: 'Company ID', optional: true, nullable: true },
  companyName: { type: 'string', description: 'Company name', optional: true, nullable: true },
  accessLevels: {
    type: 'object',
    description: 'Access levels',
    optional: true,
    nullable: true,
    properties: {
      accountAdmin: {
        type: 'boolean',
        description: 'Account admin',
        optional: true,
        nullable: true,
      },
      projectAdmin: {
        type: 'boolean',
        description: 'Project admin',
        optional: true,
        nullable: true,
      },
      executive: { type: 'boolean', description: 'Executive', optional: true, nullable: true },
    },
  },
  status: {
    type: 'string',
    description: 'Status: active, pending, or deleted',
    optional: true,
    nullable: true,
  },
  addedOn: {
    type: 'string',
    description: 'When the user was added to the project',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the user was last updated',
    optional: true,
    nullable: true,
  },
  imageUrl: { type: 'string', description: 'Profile image URL', optional: true, nullable: true },
  industry: { type: 'string', description: 'Industry', optional: true, nullable: true },
  aboutMe: { type: 'string', description: 'About me', optional: true, nullable: true },
  addressLine1: { type: 'string', description: 'Address line 1', optional: true, nullable: true },
  addressLine2: { type: 'string', description: 'Address line 2', optional: true, nullable: true },
  city: { type: 'string', description: 'City', optional: true, nullable: true },
  stateOrProvince: {
    type: 'string',
    description: 'State or province',
    optional: true,
    nullable: true,
  },
  postalCode: { type: 'string', description: 'Postal code', optional: true, nullable: true },
  country: { type: 'string', description: 'Country', optional: true, nullable: true },
  roleIds: { type: 'array', description: 'Project role IDs', items: { type: 'string' } },
  roles: {
    type: 'array',
    description: 'Project roles',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Role ID', optional: true, nullable: true },
        name: { type: 'string', description: 'Role name', optional: true, nullable: true },
      },
    },
  },
  products: {
    type: 'array',
    description: 'Product access',
    items: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Product key', optional: true, nullable: true },
        access: { type: 'string', description: 'Access level', optional: true, nullable: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const COMPANY_PROPERTIES = {
  id: { type: 'string', description: 'Company ID' },
  accountId: { type: 'string', description: 'Account ID', optional: true, nullable: true },
  name: { type: 'string', description: 'Company name', optional: true, nullable: true },
  originalName: {
    type: 'string',
    description: 'Original company name',
    optional: true,
    nullable: true,
  },
  trade: { type: 'string', description: 'Trade', optional: true, nullable: true },
  description: { type: 'string', description: 'Description', optional: true, nullable: true },
  websiteUrl: { type: 'string', description: 'Website', optional: true, nullable: true },
  erpId: { type: 'string', description: 'ERP ID', optional: true, nullable: true },
  taxId: { type: 'string', description: 'Tax ID', optional: true, nullable: true },
  imageUrl: { type: 'string', description: 'Logo URL', optional: true, nullable: true },
  status: { type: 'string', description: 'Status', optional: true, nullable: true },
  projectSize: {
    type: 'number',
    description: 'Number of projects the company is on',
    optional: true,
    nullable: true,
  },
  userSize: {
    type: 'number',
    description: 'Number of users in the company',
    optional: true,
    nullable: true,
  },
  addresses: {
    type: 'array',
    description: 'Addresses',
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Address type', optional: true, nullable: true },
        addressLine1: {
          type: 'string',
          description: 'Address line 1',
          optional: true,
          nullable: true,
        },
        addressLine2: {
          type: 'string',
          description: 'Address line 2',
          optional: true,
          nullable: true,
        },
        city: { type: 'string', description: 'City', optional: true, nullable: true },
        stateOrProvince: {
          type: 'string',
          description: 'State or province',
          optional: true,
          nullable: true,
        },
        postalCode: { type: 'string', description: 'Postal code', optional: true, nullable: true },
        country: { type: 'string', description: 'Country', optional: true, nullable: true },
        phone: { type: 'string', description: 'Phone number', optional: true, nullable: true },
      },
    },
  },
  createdAt: {
    type: 'string',
    description: 'When the company was created',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the company was last updated',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const PAGINATION_OUTPUT = {
  type: 'object',
  description: 'Paging details for this page',
  properties: {
    limit: { type: 'number', description: 'Page size', nullable: true },
    offset: {
      type: 'number',
      description: 'Offset of the first result on this page',
      nullable: true,
    },
    totalResults: {
      type: 'number',
      description: 'Total number of matching results',
      nullable: true,
    },
    nextUrl: {
      type: 'string',
      description: 'URL of the next page (Submittals, Sheets, and Admin only)',
      nullable: true,
    },
    previousUrl: {
      type: 'string',
      description: 'URL of the previous page (Submittals, Sheets, and Admin only)',
      nullable: true,
    },
  },
} as const satisfies OutputProperty

export const NEXT_OFFSET_OUTPUT = {
  type: 'number',
  description: 'Offset to pass for the next page, or null on the last page',
  nullable: true,
} as const satisfies OutputProperty

export const SHEET_EXPORT_ID_OUTPUT = {
  type: 'string',
  description: 'Export job ID; pass it to Get Sheet Export to check on the job',
  nullable: true,
} as const satisfies OutputProperty

export const SHEET_EXPORT_STATUS_OUTPUT = {
  type: 'string',
  description: 'Export status: processing, successful, or failed',
  nullable: true,
} as const satisfies OutputProperty

export const SHEET_EXPORT_SIGNED_URL_OUTPUT = {
  type: 'string',
  description:
    'Download URL of the exported PDF once the export succeeds. Valid for one hour and only for the user who started the export',
  optional: true,
  nullable: true,
} as const satisfies OutputProperty

export const SHEET_EXPORT_ERROR_OUTPUT = {
  type: 'object',
  description: 'Why the export failed, when it failed',
  optional: true,
  nullable: true,
  properties: {
    code: { type: 'string', description: 'Error code', optional: true, nullable: true },
    title: { type: 'string', description: 'Error title', optional: true, nullable: true },
    detail: { type: 'string', description: 'Error detail', optional: true, nullable: true },
  },
} as const satisfies OutputProperty

export const RFI_TYPE_PROPERTIES = {
  id: { type: 'string', description: 'RFI type ID' },
  name: { type: 'string', description: 'RFI type name', optional: true, nullable: true },
  wfType: {
    type: 'string',
    description: 'Workflow type: US (one reviewer) or EU (coordinator and reviewer)',
    optional: true,
    nullable: true,
  },
  status: {
    type: 'string',
    description: 'Type status: active, inactive, or hidden',
    optional: true,
    nullable: true,
  },
  isDefault: {
    type: 'boolean',
    description: 'Whether this is the project default RFI type',
    optional: true,
    nullable: true,
  },
  projectReviewer: {
    type: 'array',
    description: 'Who can be assigned as reviewer',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Autodesk ID of the user, company, or role' },
        type: { type: 'string', description: 'Assignee kind: user, company, or role' },
      },
    },
  },
  projectCoordinator: {
    type: 'array',
    description: 'Who can be assigned as coordinator (EU workflow)',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Autodesk ID of the user, company, or role' },
        type: { type: 'string', description: 'Assignee kind: user, company, or role' },
      },
    },
  },
  manager: {
    type: 'array',
    description: 'Who can be assigned as manager',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Autodesk ID of the user, company, or role' },
        type: { type: 'string', description: 'Assignee kind: user, company, or role' },
      },
    },
  },
  watchers: {
    type: 'array',
    description: 'Who can be added as watchers',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Autodesk ID of the user, company, or role' },
        type: { type: 'string', description: 'Assignee kind: user, company, or role' },
      },
    },
  },
  dueDateOffset: {
    type: 'number',
    description: 'Days from creation to the default due date (not applied by the API)',
    optional: true,
    nullable: true,
  },
  locationDescription: {
    type: 'string',
    description: 'Default location text (not applied by the API)',
    optional: true,
    nullable: true,
  },
  costImpact: {
    type: 'string',
    description: 'Default cost impact: Yes, No, or Unknown',
    optional: true,
    nullable: true,
  },
  scheduleImpact: {
    type: 'string',
    description: 'Default schedule impact: Yes, No, or Unknown',
    optional: true,
    nullable: true,
  },
  priority: {
    type: 'string',
    description: 'Default priority (not applied by the API)',
    optional: true,
    nullable: true,
  },
  discipline: {
    type: 'array',
    description: 'Disciplines an RFI can take',
    items: { type: 'string' },
  },
  category: {
    type: 'array',
    description: 'Categories an RFI can take (case-sensitive)',
    items: { type: 'string' },
  },
  reference: {
    type: 'string',
    description: 'Default reference (not applied by the API)',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const RFI_RESPONSE_PROPERTIES = {
  id: { type: 'string', description: 'Response ID' },
  state: {
    type: 'string',
    description: 'Response state: draft or submitted',
    optional: true,
    nullable: true,
  },
  rfiId: { type: 'string', description: 'RFI ID', optional: true, nullable: true },
  text: { type: 'string', description: 'Response text', optional: true, nullable: true },
  status: {
    type: 'string',
    description: 'Whether the response was answered or rejected',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the author',
    optional: true,
    nullable: true,
  },
  onBehalf: {
    type: 'string',
    description: 'Autodesk ID of the user the response was written for',
    optional: true,
    nullable: true,
  },
  isEditable: {
    type: 'boolean',
    description: 'Whether the response can be edited',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the response was created',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the response was last updated',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the response was deleted',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const ATTRIBUTE_MAPPING_PROPERTIES = {
  id: { type: 'string', description: 'Mapping ID' },
  attributeDefinitionId: {
    type: 'string',
    description: 'Custom attribute definition ID',
    optional: true,
    nullable: true,
  },
  mappedItemType: {
    type: 'string',
    description:
      'What the attribute is mapped to: issueType (category in the ACC UI) or issueSubtype (type in the ACC UI)',
    optional: true,
    nullable: true,
  },
  mappedItemId: {
    type: 'string',
    description: 'ID of the issue type or subtype the attribute is mapped to',
    optional: true,
    nullable: true,
  },
  order: {
    type: 'number',
    description: 'Position of the attribute on the type or subtype',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the mapping was created',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the mapping was last updated',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  deletedAt: {
    type: 'string',
    description: 'When the mapping was deleted',
    optional: true,
    nullable: true,
  },
  deletedBy: {
    type: 'string',
    description: 'Autodesk ID of the user who deleted the mapping',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const SUBMITTAL_PACKAGE_PROPERTIES = {
  id: { type: 'string', description: 'Package ID (UUID), used by the packageId filter' },
  specId: {
    type: 'string',
    description: 'ID of the spec section the package belongs to',
    optional: true,
    nullable: true,
  },
  title: { type: 'string', description: 'Package title', optional: true, nullable: true },
  identifier: {
    type: 'number',
    description: 'Package number shown in ACC',
    optional: true,
    nullable: true,
  },
  description: {
    type: 'string',
    description: 'Package description',
    optional: true,
    nullable: true,
  },
  specIdentifier: {
    type: 'string',
    description: 'Spec section number shown in ACC',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const SUBMITTAL_SPEC_PROPERTIES = {
  id: { type: 'string', description: 'Spec section ID (UUID), used by the specId filter' },
  title: { type: 'string', description: 'Spec section title', optional: true, nullable: true },
  identifier: {
    type: 'string',
    description: 'Spec section number shown in ACC',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'string',
    description: 'Autodesk ID of the creator',
    optional: true,
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the spec section was created',
    optional: true,
    nullable: true,
  },
  updatedBy: {
    type: 'string',
    description: 'Autodesk ID of the last updater',
    optional: true,
    nullable: true,
  },
  updatedAt: {
    type: 'string',
    description: 'When the spec section was last updated',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

/** The RFIs `users/me` create permissions: permitted create statuses per workflow type. */
export const RFI_CREATE_PERMISSIONS_OUTPUT = {
  type: 'object',
  description:
    'Statuses the user can create an RFI in, per workflow type; null when the user cannot create RFIs',
  nullable: true,
  properties: {
    wfUS: {
      type: 'array',
      description: 'Permitted create statuses in US (single-reviewer) workflows',
      items: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Status an RFI can be created in' },
          maxAssignees: {
            type: 'number',
            description: 'Maximum number of assignees',
            optional: true,
            nullable: true,
          },
          requiredAttributes: {
            type: 'json',
            description:
              'Attributes that must be set for this status, each { name, values: [{ value, type }] }',
          },
          permittedAttributes: {
            type: 'json',
            description:
              'Attributes that may be set for this status, each { name, values: [{ value, type }] }',
          },
        },
      },
    },
    wfEU: {
      type: 'array',
      description: 'Permitted create statuses in EU (two-reviewer) workflows',
      items: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Status an RFI can be created in' },
          maxAssignees: {
            type: 'number',
            description: 'Maximum number of assignees',
            optional: true,
            nullable: true,
          },
          requiredAttributes: {
            type: 'json',
            description:
              'Attributes that must be set for this status, each { name, values: [{ value, type }] }',
          },
          permittedAttributes: {
            type: 'json',
            description:
              'Attributes that may be set for this status, each { name, values: [{ value, type }] }',
          },
        },
      },
    },
  },
} as const satisfies OutputProperty
