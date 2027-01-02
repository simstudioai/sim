import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { OutputProperty } from '@/tools/types'

/** A Figma user: https://developers.figma.com/docs/rest-api/global-properties/#user-type */
export const FIGMA_USER_PROPERTIES = {
  id: { type: 'string', description: 'Unique, stable user ID' },
  handle: { type: 'string', description: 'Name of the user' },
  imgUrl: { type: 'string', description: "URL of the user's profile image" },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaUser(value: unknown) {
  const user = toRecordOrNull(value)
  if (!user) return null
  return {
    id: toStringOrNull(user.id),
    handle: toStringOrNull(user.handle),
    imgUrl: toStringOrNull(user.img_url),
  }
}

const USER_OUTPUT = {
  type: 'object',
  description: 'The user',
  properties: FIGMA_USER_PROPERTIES,
} as const satisfies OutputProperty

export const FIGMA_REACTION_PROPERTIES = {
  user: { ...USER_OUTPUT, description: 'The user who reacted' },
  emoji: { type: 'string', description: 'Emoji shortcode, such as :heart:' },
  createdAt: { type: 'string', description: 'When the reaction was left (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaReaction(value: unknown) {
  const reaction = toRecord(value)
  return {
    user: mapFigmaUser(reaction.user),
    emoji: toStringOrNull(reaction.emoji),
    createdAt: toStringOrNull(reaction.created_at),
  }
}

export const FIGMA_COMMENT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  fileKey: { type: 'string', description: 'Key of the file the comment is on' },
  parentId: {
    type: 'string',
    description: 'ID of the comment this one replies to; null for a top-level comment',
    nullable: true,
  },
  user: { ...USER_OUTPUT, description: 'The user who left the comment' },
  createdAt: { type: 'string', description: 'When the comment was left (ISO 8601)' },
  resolvedAt: {
    type: 'string',
    description: 'When the comment was resolved (ISO 8601); null while it is open',
    nullable: true,
  },
  message: { type: 'string', description: 'Text of the comment' },
  orderId: {
    type: 'string',
    description: 'Number shown with a top-level comment in Figma; null for replies',
    nullable: true,
  },
  clientMeta: {
    type: 'json',
    description:
      'Where the comment is pinned: canvas coordinates {x, y}, a frame offset {node_id, node_offset}, or a region with region_height, region_width and comment_pin_corner',
    nullable: true,
  },
  reactions: {
    type: 'array',
    description: 'Reactions to the comment',
    items: { type: 'object', properties: FIGMA_REACTION_PROPERTIES },
  },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaComment(value: unknown) {
  const comment = toRecord(value)
  return {
    id: toStringOrNull(comment.id),
    fileKey: toStringOrNull(comment.file_key),
    parentId: toStringOrNull(comment.parent_id),
    user: mapFigmaUser(comment.user),
    createdAt: toStringOrNull(comment.created_at),
    resolvedAt: toStringOrNull(comment.resolved_at),
    message: toStringOrNull(comment.message),
    orderId: toStringOrNull(comment.order_id),
    clientMeta: toRecordOrNull(comment.client_meta),
    reactions: toArray(comment.reactions).map(mapFigmaReaction),
  }
}

export const FIGMA_VERSION_PROPERTIES = {
  id: { type: 'string', description: 'Version ID' },
  createdAt: { type: 'string', description: 'When the version was created (ISO 8601)' },
  label: { type: 'string', description: 'Label given to the version', nullable: true },
  description: { type: 'string', description: 'Description of the version', nullable: true },
  user: { ...USER_OUTPUT, description: 'The user who created the version' },
  thumbnailUrl: {
    type: 'string',
    description: 'URL of a thumbnail of the version',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaVersion(value: unknown) {
  const version = toRecord(value)
  return {
    id: toStringOrNull(version.id),
    createdAt: toStringOrNull(version.created_at),
    label: toStringOrNull(version.label),
    description: toStringOrNull(version.description),
    user: mapFigmaUser(version.user),
    thumbnailUrl: toStringOrNull(version.thumbnail_url),
  }
}

const FRAME_PROPERTIES = {
  nodeId: { type: 'string', description: 'ID of the frame node', nullable: true },
  name: { type: 'string', description: 'Name of the frame node', nullable: true },
  backgroundColor: {
    type: 'string',
    description: 'Background color of the frame node',
    nullable: true,
  },
  pageId: { type: 'string', description: 'ID of the page holding the frame' },
  pageName: { type: 'string', description: 'Name of the page holding the frame' },
  containingComponentSet: {
    type: 'object',
    description: 'Component set holding the frame, if any',
    nullable: true,
    properties: {
      nodeId: { type: 'string', description: 'ID of the component set node' },
      name: { type: 'string', description: 'Name of the component set node' },
    },
  },
} as const satisfies Record<string, OutputProperty>

function mapFrame(value: unknown) {
  const frame = toRecordOrNull(value)
  if (!frame) return null
  const set = toRecordOrNull(frame.containingComponentSet)
  return {
    nodeId: toStringOrNull(frame.nodeId),
    name: toStringOrNull(frame.name),
    backgroundColor: toStringOrNull(frame.backgroundColor),
    pageId: toStringOrNull(frame.pageId),
    pageName: toStringOrNull(frame.pageName),
    containingComponentSet: set
      ? { nodeId: toStringOrNull(set.nodeId), name: toStringOrNull(set.name) }
      : null,
  }
}

/** A published component or component set: the two share every documented field. */
export const FIGMA_PUBLISHED_COMPONENT_PROPERTIES = {
  key: { type: 'string', description: 'Unique key of the published asset' },
  fileKey: { type: 'string', description: 'Key of the file that holds it' },
  nodeId: { type: 'string', description: 'ID of its node in that file' },
  thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description entered by the publisher' },
  createdAt: { type: 'string', description: 'When it was created (ISO 8601)' },
  updatedAt: { type: 'string', description: 'When it was last updated (ISO 8601)' },
  user: { ...USER_OUTPUT, description: 'The user who last updated it' },
  containingFrame: {
    type: 'object',
    description: 'The frame it sits in',
    nullable: true,
    properties: FRAME_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaPublishedComponent(value: unknown) {
  const asset = toRecord(value)
  return {
    key: toStringOrNull(asset.key),
    fileKey: toStringOrNull(asset.file_key),
    nodeId: toStringOrNull(asset.node_id),
    thumbnailUrl: toStringOrNull(asset.thumbnail_url),
    name: toStringOrNull(asset.name),
    description: toStringOrNull(asset.description),
    createdAt: toStringOrNull(asset.created_at),
    updatedAt: toStringOrNull(asset.updated_at),
    user: mapFigmaUser(asset.user),
    containingFrame: mapFrame(asset.containing_frame),
  }
}

export const FIGMA_PUBLISHED_STYLE_PROPERTIES = {
  key: { type: 'string', description: 'Unique key of the style' },
  fileKey: { type: 'string', description: 'Key of the file that holds the style' },
  nodeId: { type: 'string', description: 'ID of the style node in that file' },
  styleType: { type: 'string', description: 'Style type: FILL, TEXT, EFFECT or GRID' },
  thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
  name: { type: 'string', description: 'Name of the style' },
  description: { type: 'string', description: 'Description entered by the publisher' },
  createdAt: { type: 'string', description: 'When the style was created (ISO 8601)' },
  updatedAt: { type: 'string', description: 'When the style was last updated (ISO 8601)' },
  user: { ...USER_OUTPUT, description: 'The user who last updated the style' },
  sortPosition: { type: 'string', description: 'User-set sort order of the style' },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaPublishedStyle(value: unknown) {
  const style = toRecord(value)
  return {
    key: toStringOrNull(style.key),
    fileKey: toStringOrNull(style.file_key),
    nodeId: toStringOrNull(style.node_id),
    styleType: toStringOrNull(style.style_type),
    thumbnailUrl: toStringOrNull(style.thumbnail_url),
    name: toStringOrNull(style.name),
    description: toStringOrNull(style.description),
    createdAt: toStringOrNull(style.created_at),
    updatedAt: toStringOrNull(style.updated_at),
    user: mapFigmaUser(style.user),
    sortPosition: toStringOrNull(style.sort_position),
  }
}

/** Figma's before/after cursor for team library lists. */
export const FIGMA_CURSOR_OUTPUT = {
  type: 'object',
  description:
    'Paging cursor: pass after to get the next page or before to get the previous one; null when there is nothing more',
  nullable: true,
  properties: {
    before: { type: 'number', description: 'Cursor of the previous page', nullable: true },
    after: { type: 'number', description: 'Cursor of the next page', nullable: true },
  },
} as const satisfies OutputProperty

export function mapFigmaCursor(value: unknown) {
  const cursor = toRecordOrNull(value)
  if (!cursor) return null
  return { before: toNumberOrNull(cursor.before), after: toNumberOrNull(cursor.after) }
}

export const FIGMA_FOLDER_PROPERTIES = {
  id: { type: 'string', description: 'Folder ID' },
  name: { type: 'string', description: 'Folder name' },
  parentFolderId: {
    type: 'string',
    description: 'ID of the parent folder; null for a top-level folder in a team',
    nullable: true,
  },
  sharingAudienceControl: {
    type: 'string',
    description:
      'Who can open the folder: plan_view, plan_edit, invite_only, workspace_view or workspace_edit',
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the folder was created (ISO 8601)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaFolder(value: unknown) {
  const folder = toRecord(value)
  return {
    id: toStringOrNull(folder.id),
    name: toStringOrNull(folder.name),
    parentFolderId: toStringOrNull(folder.parent_folder_id),
    sharingAudienceControl: toStringOrNull(folder.sharing_audience_control),
    createdAt: toStringOrNull(folder.created_at),
  }
}

const BRANCH_PROPERTIES = {
  key: { type: 'string', description: 'File key of the branch' },
  name: { type: 'string', description: 'Name of the branch' },
  thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
  lastModified: { type: 'string', description: 'When the branch was last modified (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

export const FIGMA_BRANCHES_OUTPUT = {
  type: 'array',
  description: 'Branches of the file, when branch data was requested and the file has any',
  items: { type: 'object', properties: BRANCH_PROPERTIES },
} as const satisfies OutputProperty

export function mapFigmaBranch(value: unknown) {
  const branch = toRecord(value)
  return {
    key: toStringOrNull(branch.key),
    name: toStringOrNull(branch.name),
    thumbnailUrl: toStringOrNull(branch.thumbnail_url),
    lastModified: toStringOrNull(branch.last_modified),
  }
}

export const FIGMA_FOLDER_FILE_PROPERTIES = {
  key: { type: 'string', description: 'File key' },
  name: { type: 'string', description: 'File name' },
  thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
  lastModified: { type: 'string', description: 'When the file was last modified (ISO 8601)' },
  branches: FIGMA_BRANCHES_OUTPUT,
} as const satisfies Record<string, OutputProperty>

export function mapFigmaFolderFile(value: unknown) {
  const file = toRecord(value)
  return {
    key: toStringOrNull(file.key),
    name: toStringOrNull(file.name),
    thumbnailUrl: toStringOrNull(file.thumbnail_url),
    lastModified: toStringOrNull(file.last_modified),
    branches: toArray(file.branches).map(mapFigmaBranch),
  }
}

export const FIGMA_DEV_RESOURCE_PROPERTIES = {
  id: { type: 'string', description: 'Dev resource ID' },
  name: { type: 'string', description: 'Name of the dev resource' },
  url: { type: 'string', description: 'URL the dev resource links to' },
  fileKey: { type: 'string', description: 'Key of the file it belongs to' },
  nodeId: { type: 'string', description: 'ID of the node it is attached to' },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaDevResource(value: unknown) {
  const resource = toRecord(value)
  return {
    id: toStringOrNull(resource.id),
    name: toStringOrNull(resource.name),
    url: toStringOrNull(resource.url),
    fileKey: toStringOrNull(resource.file_key),
    nodeId: toStringOrNull(resource.node_id),
  }
}

export const FIGMA_WEBHOOK_PROPERTIES = {
  id: { type: 'string', description: 'Webhook ID' },
  eventType: {
    type: 'string',
    description:
      'Event it fires on: PING, FILE_UPDATE, FILE_VERSION_UPDATE, FILE_DELETE, LIBRARY_PUBLISH, FILE_COMMENT or DEV_MODE_STATUS_UPDATE',
  },
  teamId: {
    type: 'string',
    description:
      'Team the webhook is subscribed to (deprecated by Figma; use context and contextId)',
    nullable: true,
  },
  context: { type: 'string', description: 'What it is attached to: TEAM, PROJECT or FILE' },
  contextId: { type: 'string', description: 'ID of the team, project or file it is attached to' },
  planApiId: {
    type: 'string',
    description: 'Plan API ID of the team or organization it was created in',
    nullable: true,
  },
  status: { type: 'string', description: 'ACTIVE or PAUSED' },
  clientId: {
    type: 'string',
    description: 'Client ID of the OAuth app that registered it, if any',
    nullable: true,
  },
  endpoint: { type: 'string', description: 'URL that receives the events' },
  description: { type: 'string', description: 'Description of the webhook', nullable: true },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaWebhook(value: unknown) {
  const webhook = toRecord(value)
  return {
    id: toStringOrNull(webhook.id),
    eventType: toStringOrNull(webhook.event_type),
    teamId: toStringOrNull(webhook.team_id),
    context: toStringOrNull(webhook.context),
    contextId: toStringOrNull(webhook.context_id),
    planApiId: toStringOrNull(webhook.plan_api_id),
    status: toStringOrNull(webhook.status),
    clientId: toStringOrNull(webhook.client_id),
    endpoint: toStringOrNull(webhook.endpoint),
    description: toStringOrNull(webhook.description),
  }
}

export const FIGMA_WEBHOOK_OUTPUT = {
  type: 'object',
  description: 'The webhook',
  properties: FIGMA_WEBHOOK_PROPERTIES,
} as const satisfies OutputProperty

/** Figma's previous/next page links, given as full URLs. */
export const FIGMA_PAGINATION_PROPERTIES = {
  nextPage: {
    type: 'string',
    description: 'URL of the next page; null when there is none',
    nullable: true,
  },
  prevPage: {
    type: 'string',
    description: 'URL of the previous page; null when there is none',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export function mapFigmaPagination(value: unknown) {
  const pagination = toRecord(value)
  return {
    nextPage: toStringOrNull(pagination.next_page),
    prevPage: toStringOrNull(pagination.prev_page),
  }
}

/** The values of a Figma map keyed by ID (variables, collections), as a list. */
export function figmaMapValues(value: unknown): Record<string, unknown>[] {
  if (!isRecordLike(value)) return []
  return Object.values(value).filter(isRecordLike)
}
