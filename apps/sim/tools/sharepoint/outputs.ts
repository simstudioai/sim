import type { OutputProperty } from '@/tools/types'

export const DRIVE_ITEM_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'The unique ID of the drive item' },
  name: { type: 'string', description: 'The name of the file or folder' },
  webUrl: { type: 'string', description: 'The URL to access the item', optional: true },
  size: { type: 'number', description: 'The size of the item in bytes', optional: true },
  createdDateTime: { type: 'string', description: 'When the item was created', optional: true },
  lastModifiedDateTime: {
    type: 'string',
    description: 'When the item was last modified',
    optional: true,
  },
  file: {
    type: 'object',
    description: 'Present if the item is a file (contains mimeType)',
    optional: true,
    nullable: true,
  },
  folder: {
    type: 'object',
    description: 'Present if the item is a folder (contains childCount)',
    optional: true,
    nullable: true,
  },
  parentReference: {
    type: 'object',
    description: 'Reference to the parent folder/drive',
    optional: true,
    nullable: true,
  },
  createdBy: {
    type: 'object',
    description: 'Identity set of the creator (e.g. user.displayName, user.email)',
    optional: true,
    nullable: true,
  },
  lastModifiedBy: {
    type: 'object',
    description: 'Identity set of the last modifier (e.g. user.displayName, user.email)',
    optional: true,
    nullable: true,
  },
}

export const PERMISSION_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'The permission ID' },
  roles: { type: 'array', description: 'Roles granted (read, write, owner)' },
  link: {
    type: 'object',
    description: 'Sharing link details when the permission is a link',
    optional: true,
    nullable: true,
    properties: {
      type: { type: 'string', description: 'Link type (view or edit)' },
      scope: { type: 'string', description: 'Link scope (anonymous, organization or users)' },
      webUrl: { type: 'string', description: 'The sharing URL' },
    },
  },
  grantedToV2: {
    type: 'object',
    description: 'The user, group or site group the permission is granted to',
    optional: true,
    nullable: true,
  },
  grantedToIdentitiesV2: {
    type: 'array',
    description: 'Identities a sharing link permission is granted to',
    optional: true,
  },
  inheritedFrom: {
    type: 'object',
    description:
      'Ancestor item the permission is inherited from (inherited permissions cannot be removed here)',
    optional: true,
    nullable: true,
  },
  invitation: {
    type: 'object',
    description: 'Invitation details, if any',
    optional: true,
    nullable: true,
  },
  expirationDateTime: {
    type: 'string',
    description: 'When the permission expires',
    optional: true,
    nullable: true,
  },
  hasPassword: {
    type: 'boolean',
    description: 'Whether the sharing link is password protected',
    optional: true,
    nullable: true,
  },
}

export const DELTA_OUTPUTS: Record<string, OutputProperty> = {
  items: {
    type: 'array',
    description:
      'Changed items. A deleted item carries a "deleted" facet; an item can appear more than once',
  },
  nextPageUrl: {
    type: 'string',
    description: 'More changes are waiting: pass this as deltaLink to read the next page',
    optional: true,
  },
  deltaLink: {
    type: 'string',
    description: 'All changes were read: save this and pass it as deltaLink on the next run',
    optional: true,
  },
}
