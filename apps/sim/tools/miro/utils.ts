import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  MiroBoardPolicyParams,
  MiroCardParams,
  MiroConnectorFieldsParams,
  MiroFrameParams,
  MiroItemPlacementParams,
  MiroShapeParams,
  MiroStickyNoteParams,
  MiroTextParams,
} from '@/tools/miro/types'
import { parseJsonParam } from '@/tools/shared/json-param'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const MIRO_API_BASE = 'https://api.miro.com'

export const MIRO_OAUTH = {
  required: true,
  provider: 'miro',
  credentialKind: 'service-account',
} as const

export const MIRO_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Access token resolved from the selected Miro credential',
  },
} as const satisfies ToolConfig['params']

export const MIRO_BOARD_ID_PARAM = {
  boardId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Miro board ID, as in the board URL (miro.com/app/board/<boardId>/)',
  },
} as const satisfies ToolConfig['params']

export const MIRO_ITEM_ID_PARAM = {
  itemId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Item ID, as returned by List Items or a create operation',
  },
} as const satisfies ToolConfig['params']

export const MIRO_MEMBER_ID_PARAM = {
  memberId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Board member ID, as returned by List Board Members',
  },
} as const satisfies ToolConfig['params']

export const MIRO_CONNECTOR_ID_PARAM = {
  connectorId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Connector ID, as returned by List Connectors or Create Connector',
  },
} as const satisfies ToolConfig['params']

export const MIRO_TAG_ID_PARAM = {
  tagId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Tag ID, as returned by List Tags or Create Tag',
  },
} as const satisfies ToolConfig['params']

export const MIRO_TAG_COLOR_PARAM = {
  fillColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Tag color: red, light_green, cyan, yellow, magenta, green, blue, gray, violet, dark_green, dark_blue, or black (Miro default on create: red)',
  },
} as const satisfies ToolConfig['params']

export function miroHeaders(params: { accessToken: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken.trim()}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

/** The request of a tool that only reads; it retries on rate limits and transient failures. */
export const MIRO_READ = {
  method: 'GET',
  headers: miroHeaders,
  retry: {
    enabled: true,
    maxRetries: 2,
    initialDelayMs: 1000,
    maxDelayMs: 10000,
    retryIdempotentOnly: true,
  },
} as const

type MiroQueryValue = string | number | undefined

/** Builds a URL on Miro's API host, skipping blank query values. */
export function miroUrl(path: string, query: Record<string, MiroQueryValue> = {}): string {
  const url = new URL(`${MIRO_API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    const text = String(value).trim()
    if (text) url.searchParams.set(key, text)
  }
  return url.toString()
}

/** `/v2/boards/{boardId}` plus optional child segments, each encoded as one path segment. */
export function miroBoardPath(boardId: string, ...segments: Array<[string, string] | string>) {
  let path = `/v2/boards/${safeUrlPathSegment(String(boardId ?? ''), 'boardId')}`
  for (const segment of segments) {
    if (typeof segment === 'string') {
      path += `/${segment}`
    } else {
      path += `/${safeUrlPathSegment(String(segment[1] ?? ''), segment[0])}`
    }
  }
  return path
}

/** A trimmed string, or undefined when blank. */
export function miroText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text ? text : undefined
}

/** A finite number, or undefined when blank. `label` leads the error. */
function miroNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  if (!Number.isFinite(number)) throw new Error(`${label} must be a number`)
  return number
}

/** A whole number in Miro's documented range for the parameter, or undefined when blank. */
export function miroWholeNumber(
  value: unknown,
  label: string,
  min: number,
  max?: number
): number | undefined {
  const number = miroNumber(value, label)
  if (number === undefined) return undefined
  if (!Number.isInteger(number) || number < min || (max !== undefined && number > max)) {
    throw new Error(
      max === undefined
        ? `${label} must be a whole number of ${min} or more`
        : `${label} must be a whole number between ${min} and ${max}`
    )
  }
  return number
}

/** Drops undefined values; returns undefined when nothing is left, so empty objects aren't sent. */
export function miroCompact<T extends Record<string, unknown>>(value: T): Partial<T> | undefined {
  const compact = filterUndefined(value)
  return Object.keys(compact).length ? compact : undefined
}

/**
 * `{ x, y }` for the request, or undefined when neither is set. Miro fills an omitted coordinate
 * with 0, so a lone coordinate would silently move the item to that axis; both are required.
 */
export function miroPosition(params: { x?: unknown; y?: unknown }) {
  const x = miroNumber(params.x, 'X')
  const y = miroNumber(params.y, 'Y')
  if (x === undefined && y === undefined) return undefined
  if (x === undefined || y === undefined) {
    throw new Error('Provide both X and Y to position the item')
  }
  return { x, y }
}

export function miroParent(params: { parentId?: unknown }) {
  const id = miroText(params.parentId)
  return id ? { id } : undefined
}

type GeometryKey = 'width' | 'height' | 'rotation'

/**
 * The item's geometry from the keys its type accepts. `fixedRatio` items (sticky notes, images,
 * embeds) take a width or a height, never both, as Miro documents.
 */
function miroGeometry(
  params: MiroItemPlacementParams,
  keys: readonly GeometryKey[],
  options: { fixedRatio?: boolean } = {}
) {
  const geometry = miroCompact({
    width: keys.includes('width') ? miroNumber(params.width, 'Width') : undefined,
    height: keys.includes('height') ? miroNumber(params.height, 'Height') : undefined,
    rotation: keys.includes('rotation') ? miroNumber(params.rotation, 'Rotation') : undefined,
  })
  if (options.fixedRatio && geometry?.width !== undefined && geometry.height !== undefined) {
    throw new Error('Set either the width or the height of this item, not both')
  }
  return geometry
}

/** Body fields every item create and update shares: position, geometry, and parent frame. */
export function miroPlacement(
  params: MiroItemPlacementParams,
  keys: readonly GeometryKey[],
  options: { fixedRatio?: boolean; parent?: boolean } = {}
) {
  return {
    position: miroPosition(params),
    geometry: miroGeometry(params, keys, options),
    parent: options.parent === false ? undefined : miroParent(params),
  }
}

/** The `policy` object of a board create, update, or copy body. */
export function miroBoardPolicy(params: MiroBoardPolicyParams) {
  const sharingPolicy = miroCompact({
    access: miroText(params.access),
    teamAccess: miroText(params.teamAccess),
    organizationAccess: miroText(params.organizationAccess),
  })
  const permissionsPolicy = miroCompact({ copyAccess: miroText(params.copyAccess) })
  return miroCompact({ sharingPolicy, permissionsPolicy })
}

/** The connector body fields shared by create and update. */
export function miroConnectorBody(params: MiroConnectorFieldsParams) {
  const end = (id: unknown, snapTo: unknown) =>
    miroCompact({ id: miroText(id), snapTo: miroText(snapTo) })
  return miroCompact({
    startItem: end(params.startItemId, params.startSnapTo),
    endItem: end(params.endItemId, params.endSnapTo),
    shape: miroText(params.shape),
    captions: miroCaptions(params.captions),
    style: miroCompact({
      strokeColor: miroText(params.strokeColor),
      strokeWidth: miroText(params.strokeWidth),
      strokeStyle: miroText(params.strokeStyle),
      startStrokeCap: miroText(params.startStrokeCap),
      endStrokeCap: miroText(params.endStrokeCap),
      color: miroText(params.textColor),
      fontSize: miroText(params.fontSize),
      textOrientation: miroText(params.textOrientation),
    }),
  })
}

/** Parses connector captions given as an array or a JSON array string of `{ content, ... }`. */
function miroCaptions(value: unknown) {
  const parsed = parseJsonParam(value, 'Captions')
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed)) {
    throw new Error('Captions must be a JSON array like [{"content": "Yes"}]')
  }
  return parsed.map((caption) => {
    const record = toRecord(caption)
    const content = miroText(record.content)
    if (!content) throw new Error('Each caption needs a content value')
    return miroCompact({
      content,
      position: miroText(record.position),
      textAlignVertical: miroText(record.textAlignVertical),
    })
  })
}

/** Splits a comma or newline separated list (or takes an array) of email addresses. */
export function miroEmails(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,;\n]/)
  const emails = raw.map((email) => String(email).trim()).filter(Boolean)
  if (emails.length === 0) throw new Error('Provide at least one email address')
  if (emails.length > 20) throw new Error('Miro accepts up to 20 email addresses per invitation')
  return emails
}

export function mapUserRef(value: unknown) {
  const record = toRecordOrNull(value)
  if (!record) return null
  return { id: toStringOrNull(record.id), name: toStringOrNull(record.name) }
}

export function mapMiroBoard(value: unknown) {
  const board = toRecord(value)
  const policy = toRecordOrNull(board.policy)
  return {
    id: String(board.id ?? ''),
    name: String(board.name ?? ''),
    description: toStringOrNull(board.description),
    viewLink: toStringOrNull(board.viewLink),
    team: mapUserRef(board.team),
    projectId: toStringOrNull(toRecord(board.project).id),
    owner: mapUserRef(board.owner),
    createdBy: mapUserRef(board.createdBy),
    modifiedBy: mapUserRef(board.modifiedBy),
    currentUserRole: toStringOrNull(toRecord(board.currentUserMembership).role),
    policy: policy
      ? {
          sharingPolicy: toRecordOrNull(policy.sharingPolicy),
          permissionsPolicy: toRecordOrNull(policy.permissionsPolicy),
        }
      : null,
    createdAt: toStringOrNull(board.createdAt),
    modifiedAt: toStringOrNull(board.modifiedAt),
    lastOpenedAt: toStringOrNull(board.lastOpenedAt),
  }
}

export function mapMiroBoardMember(value: unknown) {
  const member = toRecord(value)
  return {
    id: String(member.id ?? ''),
    name: String(member.name ?? ''),
    role: toStringOrNull(member.role),
  }
}

export function mapMiroItem(value: unknown) {
  const item = toRecord(value)
  const position = toRecordOrNull(item.position)
  const geometry = toRecordOrNull(item.geometry)
  return {
    id: String(item.id ?? ''),
    type: String(item.type ?? ''),
    data: toRecordOrNull(item.data),
    style: toRecordOrNull(item.style),
    position: position
      ? {
          x: toNumberOrNull(position.x),
          y: toNumberOrNull(position.y),
          origin: toStringOrNull(position.origin),
          relativeTo: toStringOrNull(position.relativeTo),
        }
      : null,
    geometry: geometry
      ? {
          width: toNumberOrNull(geometry.width),
          height: toNumberOrNull(geometry.height),
          rotation: toNumberOrNull(geometry.rotation),
        }
      : null,
    parentId: toStringOrNull(toRecord(item.parent).id),
    createdAt: toStringOrNull(item.createdAt),
    createdById: toStringOrNull(toRecord(item.createdBy).id),
    modifiedAt: toStringOrNull(item.modifiedAt),
    modifiedById: toStringOrNull(toRecord(item.modifiedBy).id),
  }
}

function mapConnectorEnd(value: unknown) {
  const end = toRecordOrNull(value)
  if (!end) return null
  const position = toRecordOrNull(end.position)
  return {
    itemId: toStringOrNull(end.id),
    position: position ? { x: toStringOrNull(position.x), y: toStringOrNull(position.y) } : null,
  }
}

export function mapMiroConnector(value: unknown) {
  const connector = toRecord(value)
  return {
    id: String(connector.id ?? ''),
    shape: toStringOrNull(connector.shape),
    startItem: mapConnectorEnd(connector.startItem),
    endItem: mapConnectorEnd(connector.endItem),
    captions: toArray(connector.captions).map((caption) => {
      const record = toRecord(caption)
      return {
        content: String(record.content ?? ''),
        position: toStringOrNull(record.position),
        textAlignVertical: toStringOrNull(record.textAlignVertical),
      }
    }),
    style: toRecordOrNull(connector.style),
    isSupported: toBooleanOrNull(connector.isSupported),
    createdAt: toStringOrNull(connector.createdAt),
    createdById: toStringOrNull(toRecord(connector.createdBy).id),
    modifiedAt: toStringOrNull(connector.modifiedAt),
    modifiedById: toStringOrNull(toRecord(connector.modifiedBy).id),
  }
}

export function mapMiroTag(value: unknown) {
  const tag = toRecord(value)
  return {
    id: String(tag.id ?? ''),
    title: String(tag.title ?? ''),
    fillColor: String(tag.fillColor ?? ''),
  }
}

export function mapMiroOffsetPage(value: Record<string, unknown>) {
  return {
    total: toNumberOrNull(value.total),
    size: toNumberOrNull(value.size),
    offset: toNumberOrNull(value.offset),
    limit: toNumberOrNull(value.limit),
  }
}

export function mapMiroCursorPage(value: Record<string, unknown>) {
  return {
    total: toNumberOrNull(value.total),
    size: toNumberOrNull(value.size),
    limit: toNumberOrNull(value.limit),
    cursor: toStringOrNull(value.cursor),
  }
}

/** A string output field the response may omit. */
function optionalText(description: string) {
  return { type: 'string', description, optional: true } as const
}

export const USER_REF_PROPERTIES = {
  id: { type: 'string', description: 'ID', nullable: true },
  name: { type: 'string', description: 'Name', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const MIRO_BOARD_PROPERTIES = {
  id: { type: 'string', description: 'Board ID' },
  name: { type: 'string', description: 'Board name' },
  description: { type: 'string', description: 'Board description', nullable: true },
  viewLink: { type: 'string', description: 'URL to open the board', nullable: true },
  team: {
    type: 'json',
    description: 'Team the board belongs to',
    nullable: true,
    properties: USER_REF_PROPERTIES,
  },
  projectId: {
    type: 'string',
    description: 'ID of the space (formerly project) the board is in',
    nullable: true,
  },
  owner: {
    type: 'json',
    description: 'Board owner',
    nullable: true,
    properties: USER_REF_PROPERTIES,
  },
  createdBy: {
    type: 'json',
    description: 'User who created the board',
    nullable: true,
    properties: USER_REF_PROPERTIES,
  },
  modifiedBy: {
    type: 'json',
    description: 'User who last modified the board',
    nullable: true,
    properties: USER_REF_PROPERTIES,
  },
  currentUserRole: {
    type: 'string',
    description: 'Role of the token user on the board (viewer, commenter, editor, coowner, owner)',
    nullable: true,
  },
  policy: {
    type: 'json',
    description: 'Sharing and permissions policies of the board',
    nullable: true,
    properties: {
      sharingPolicy: {
        type: 'json',
        description: 'Who can open the board, and with what access',
        nullable: true,
        properties: {
          access: optionalText('Access for anyone with the link: private, view, comment, or edit'),
          teamAccess: optionalText('Access for team members: private, view, comment, or edit'),
          organizationAccess: optionalText(
            'Access for organization members: private, view, comment, or edit'
          ),
          inviteToAccountAndBoardLinkAccess: optionalText(
            'Role given through the team and board invite link, or no_access'
          ),
          accessPasswordRequired: {
            type: 'boolean',
            description: 'Whether a password is required to open the board',
            optional: true,
          },
        },
      },
      permissionsPolicy: {
        type: 'json',
        description: 'Who can copy, share, and run collaboration tools on the board',
        nullable: true,
        properties: {
          copyAccess: optionalText(
            'Who can copy the board: anyone, team_members, team_editors, or board_owner'
          ),
          sharingAccess: optionalText(
            'Who can change access and invite: team_members_with_editing_rights or owner_and_coowners'
          ),
          collaborationToolsStartAccess: optionalText(
            'Who can start timers, voting, and video: all_editors or board_owners_and_coowners'
          ),
        },
      },
    },
  },
  createdAt: {
    type: 'string',
    description: 'When the board was created (ISO 8601)',
    nullable: true,
  },
  modifiedAt: {
    type: 'string',
    description: 'When the board was last modified (ISO 8601)',
    nullable: true,
  },
  lastOpenedAt: {
    type: 'string',
    description: 'When the board was last opened by anyone (ISO 8601)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const MIRO_BOARD_MEMBER_PROPERTIES = {
  id: { type: 'string', description: 'User ID of the board member' },
  name: { type: 'string', description: 'Name of the board member' },
  role: {
    type: 'string',
    description: 'Role on the board (viewer, commenter, editor, coowner, owner)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Fields Miro documents in an item's `data`, across item types. */
const MIRO_ITEM_DATA_PROPERTIES = {
  content: optionalText('Text of a sticky note, shape, or text item'),
  shape: optionalText('Shape of a sticky note (square, rectangle) or a shape item'),
  title: optionalText('Title of a card, frame, image, document, embed, or app card'),
  description: optionalText('Description of a card, app card, or embed'),
  dueDate: optionalText('Card due date (ISO 8601)'),
  assigneeId: optionalText('User ID of the card assignee'),
  imageUrl: optionalText('Image download URL; requires the access token'),
  documentUrl: optionalText('Document download URL; requires the access token'),
  url: optionalText('URL of the embedded content'),
  mode: optionalText('Embed display mode: inline or modal'),
  previewUrl: optionalText('Embed preview image URL'),
  html: optionalText('HTML of the embedded content'),
  contentType: optionalText('Type of the embedded content'),
  providerName: optionalText('Name of the embedded content provider'),
  providerUrl: optionalText('URL of the embedded content provider'),
  format: optionalText('Frame format, such as custom'),
  type: optionalText('Frame type, such as freeform'),
  status: optionalText('App card sync status: connected, disconnected, or disabled'),
  owned: {
    type: 'boolean',
    description: 'Whether the app card belongs to the calling app',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Fields Miro documents in an item's `style`, across item types. Numeric values are strings. */
const MIRO_ITEM_STYLE_PROPERTIES = {
  fillColor: optionalText('Fill color: a color name for sticky notes, a hex value otherwise'),
  fillOpacity: optionalText('Fill opacity from 0.0 to 1.0'),
  color: optionalText('Text color as a hex value'),
  fontFamily: optionalText('Font'),
  fontSize: optionalText('Font size'),
  textAlign: optionalText('Horizontal text alignment'),
  textAlignVertical: optionalText('Vertical text alignment'),
  borderColor: optionalText('Shape border color as a hex value'),
  borderOpacity: optionalText('Shape border opacity from 0.0 to 1.0'),
  borderStyle: optionalText('Shape border style: normal, dotted, or dashed'),
  borderWidth: optionalText('Shape border width'),
  cardTheme: optionalText('Card border color as a hex value'),
} as const satisfies Record<string, OutputProperty>

export const MIRO_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Item ID' },
  type: {
    type: 'string',
    description: 'Item type, such as sticky_note, card, shape, text, frame, image, document, embed',
  },
  data: {
    type: 'json',
    description: 'Type-specific content; each item type returns only its own fields',
    nullable: true,
    open: true,
    properties: MIRO_ITEM_DATA_PROPERTIES,
  },
  style: {
    type: 'json',
    description:
      'Type-specific style, returned by the create, update, and get endpoints of each item type; each type returns only its own fields',
    nullable: true,
    open: true,
    properties: MIRO_ITEM_STYLE_PROPERTIES,
  },
  position: {
    type: 'json',
    description: 'Position of the item on the board',
    nullable: true,
    properties: {
      x: { type: 'number', description: 'X coordinate', nullable: true },
      y: { type: 'number', description: 'Y coordinate', nullable: true },
      origin: { type: 'string', description: 'Point the coordinates refer to', nullable: true },
      relativeTo: {
        type: 'string',
        description: 'canvas_center, or parent_top_left inside a frame',
        nullable: true,
      },
    },
  },
  geometry: {
    type: 'json',
    description: 'Size and rotation of the item',
    nullable: true,
    properties: {
      width: { type: 'number', description: 'Width in pixels', nullable: true },
      height: { type: 'number', description: 'Height in pixels', nullable: true },
      rotation: { type: 'number', description: 'Rotation in degrees', nullable: true },
    },
  },
  parentId: { type: 'string', description: 'ID of the parent frame', nullable: true },
  createdAt: {
    type: 'string',
    description: 'When the item was created (ISO 8601)',
    nullable: true,
  },
  createdById: {
    type: 'string',
    description: 'ID of the user who created the item',
    nullable: true,
  },
  modifiedAt: {
    type: 'string',
    description: 'When the item was last modified (ISO 8601)',
    nullable: true,
  },
  modifiedById: {
    type: 'string',
    description: 'ID of the user who last modified the item',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

const CONNECTOR_END_PROPERTIES = {
  itemId: { type: 'string', description: 'ID of the connected item', nullable: true },
  position: {
    type: 'json',
    description: 'Attachment point on the item, as percentages',
    nullable: true,
    properties: {
      x: { type: 'string', description: 'Relative X, such as 50%', nullable: true },
      y: { type: 'string', description: 'Relative Y, such as 0%', nullable: true },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const MIRO_CONNECTOR_PROPERTIES = {
  id: { type: 'string', description: 'Connector ID' },
  shape: {
    type: 'string',
    description: 'Line path: straight, elbowed, or curved',
    nullable: true,
  },
  startItem: {
    type: 'json',
    description: 'Start of the connector',
    nullable: true,
    properties: CONNECTOR_END_PROPERTIES,
  },
  endItem: {
    type: 'json',
    description: 'End of the connector',
    nullable: true,
    properties: CONNECTOR_END_PROPERTIES,
  },
  captions: {
    type: 'array',
    description: 'Text shown on the connector',
    items: {
      type: 'json',
      properties: {
        content: { type: 'string', description: 'Caption text' },
        position: { type: 'string', description: 'Position along the line', nullable: true },
        textAlignVertical: {
          type: 'string',
          description: 'top, middle, or bottom',
          nullable: true,
        },
      },
    },
  },
  style: {
    type: 'json',
    description: 'Line and caption style',
    nullable: true,
    properties: {
      strokeColor: optionalText('Line color as a hex value'),
      strokeWidth: optionalText('Line thickness from 1 to 24'),
      strokeStyle: optionalText('Line pattern: normal, dotted, or dashed'),
      startStrokeCap: optionalText('Start decoration, such as arrow or none'),
      endStrokeCap: optionalText('End decoration, such as arrow or none'),
      color: optionalText('Caption text color as a hex value'),
      fontSize: optionalText('Caption font size'),
      textOrientation: optionalText('Caption orientation: horizontal or aligned'),
    },
  },
  isSupported: {
    type: 'boolean',
    description: 'False when the API cannot update or delete this connector',
    nullable: true,
  },
  createdAt: {
    type: 'string',
    description: 'When the connector was created (ISO 8601)',
    nullable: true,
  },
  createdById: {
    type: 'string',
    description: 'ID of the user who created the connector',
    nullable: true,
  },
  modifiedAt: {
    type: 'string',
    description: 'When the connector was last modified (ISO 8601)',
    nullable: true,
  },
  modifiedById: {
    type: 'string',
    description: 'ID of the user who last modified the connector',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const MIRO_TAG_PROPERTIES = {
  id: { type: 'string', description: 'Tag ID' },
  title: { type: 'string', description: 'Tag text' },
  fillColor: { type: 'string', description: 'Tag color' },
} as const satisfies Record<string, OutputProperty>

export const MIRO_OFFSET_PAGE_OUTPUTS = {
  total: { type: 'number', description: 'Total number of results', nullable: true },
  size: { type: 'number', description: 'Number of results in this page', nullable: true },
  offset: { type: 'number', description: 'Offset of the first result', nullable: true },
  limit: { type: 'number', description: 'Page size used', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const MIRO_CURSOR_PAGE_OUTPUTS = {
  total: { type: 'number', description: 'Total number of results', nullable: true },
  size: { type: 'number', description: 'Number of results in this page', nullable: true },
  limit: { type: 'number', description: 'Page size used', nullable: true },
  cursor: {
    type: 'string',
    description: 'Cursor for the next page; empty when there are no more results',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const MIRO_POSITION_PARAMS = {
  x: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'X coordinate in pixels, from the board center (or the parent frame’s top left). Set together with Y.',
  },
  y: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Y coordinate in pixels, from the board center (or the parent frame’s top left). Set together with X.',
  },
} as const satisfies ToolConfig['params']

export const MIRO_PARENT_PARAM = {
  parentId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the frame to place the item in',
  },
} as const satisfies ToolConfig['params']

const MIRO_SIZE_PARAMS = {
  width: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Width in pixels',
  },
  height: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Height in pixels',
  },
} as const satisfies ToolConfig['params']

export const MIRO_ROTATION_PARAM = {
  rotation: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Rotation in degrees; positive turns clockwise',
  },
} as const satisfies ToolConfig['params']

/** Position, parent, width, height, and rotation. */
const MIRO_PLACEMENT_PARAMS = {
  ...MIRO_POSITION_PARAMS,
  ...MIRO_PARENT_PARAM,
  ...MIRO_SIZE_PARAMS,
  ...MIRO_ROTATION_PARAM,
} as const satisfies ToolConfig['params']

/** Position, parent, and a width or a height (never both), for fixed-ratio items. */
export const MIRO_FIXED_RATIO_PLACEMENT_PARAMS = {
  ...MIRO_POSITION_PARAMS,
  ...MIRO_PARENT_PARAM,
  width: {
    ...MIRO_SIZE_PARAMS.width,
    description: 'Width in pixels. Set a width or a height, not both.',
  },
  height: {
    ...MIRO_SIZE_PARAMS.height,
    description: 'Height in pixels. Set a width or a height, not both.',
  },
} as const satisfies ToolConfig['params']

export const MIRO_BOARD_POLICY_PARAMS = {
  access: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Access for anyone with the link: private, view, comment, or edit',
  },
  teamAccess: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Access for team members: private, view, comment, or edit',
  },
  organizationAccess: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Access for organization members: private, view, comment, or edit',
  },
  copyAccess: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Who can copy the board and its content: anyone, team_members, team_editors, or board_owner',
  },
} as const satisfies ToolConfig['params']

export const MIRO_CONNECTOR_STYLE_PARAMS = {
  shape: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Line path: straight, elbowed, or curved (Miro default: curved)',
  },
  captions: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Text on the connector, as an array like [{"content": "Yes", "position": "50%", "textAlignVertical": "top"}]',
  },
  strokeColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Line color as a hex value, such as #000000',
  },
  strokeWidth: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Line thickness from 1 to 24',
  },
  strokeStyle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Line pattern: normal, dotted, or dashed',
  },
  startStrokeCap: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Start decoration, such as none, stealth, arrow, filled_triangle, diamond, oval, or an ERD cap like erd_one_or_many',
  },
  endStrokeCap: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'End decoration, such as none, stealth, arrow, filled_triangle, diamond, oval, or an ERD cap like erd_one_or_many',
  },
  textColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Caption text color as a hex value (Miro default: #1a1a1a)',
  },
  fontSize: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Caption font size from 10 to 288 (Miro default: 14)',
  },
  textOrientation: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Caption orientation: horizontal, or aligned with the line (Miro default: aligned)',
  },
  startSnapTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Side of the start item to attach to: auto, top, right, bottom, or left',
  },
  endSnapTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Side of the end item to attach to: auto, top, right, bottom, or left',
  },
} as const satisfies ToolConfig['params']

/** Fields of a shape create and update: type, text, style, and placement. */
export const MIRO_SHAPE_PARAMS = {
  shape: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Shape type, such as rectangle, round_rectangle, circle, triangle, rhombus, star, cloud, right_arrow, flow_chart_process, flow_chart_decision, or flow_chart_terminator (Miro default: rectangle)',
  },
  content: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Text inside the shape',
  },
  fillColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Fill color as a hex value, such as #fff9b1',
  },
  fillOpacity: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Fill opacity from 0.0 (transparent) to 1.0 (solid)',
  },
  borderColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Border color as a hex value',
  },
  borderOpacity: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Border opacity from 0.0 (transparent) to 1.0 (solid)',
  },
  borderWidth: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Border thickness from 1 to 24',
  },
  borderStyle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Border pattern: normal, dotted, or dashed',
  },
  textColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Text color as a hex value',
  },
  fontSize: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Font size from 10 to 288',
  },
  fontFamily: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Font, such as arial, open_sans, roboto, or times_new_roman',
  },
  textAlign: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Horizontal text alignment: left, right, or center',
  },
  textAlignVertical: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Vertical text alignment: top, middle, or bottom',
  },
  ...MIRO_PLACEMENT_PARAMS,
} as const satisfies ToolConfig['params']

export function miroShapeBody(params: MiroShapeParams) {
  return {
    data: miroCompact({ shape: miroText(params.shape), content: miroText(params.content) }),
    style: miroCompact({
      fillColor: miroText(params.fillColor),
      fillOpacity: miroText(params.fillOpacity),
      borderColor: miroText(params.borderColor),
      borderOpacity: miroText(params.borderOpacity),
      borderWidth: miroText(params.borderWidth),
      borderStyle: miroText(params.borderStyle),
      color: miroText(params.textColor),
      fontSize: miroText(params.fontSize),
      fontFamily: miroText(params.fontFamily),
      textAlign: miroText(params.textAlign),
      textAlignVertical: miroText(params.textAlignVertical),
    }),
    ...miroPlacement(params, ['width', 'height', 'rotation']),
  }
}

/** Fields of a text item create and update: content, style, and placement. */
export const MIRO_TEXT_PARAMS = {
  content: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'The text',
  },
  textColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Text color as a hex value (Miro default: #1a1a1a)',
  },
  fillColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Background color as a hex value',
  },
  fillOpacity: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Background opacity from 0.0 (transparent) to 1.0 (solid)',
  },
  fontSize: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Font size, 1 or more (Miro default: 14)',
  },
  fontFamily: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Font, such as arial, open_sans, roboto, or times_new_roman',
  },
  textAlign: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Horizontal alignment: left, right, or center',
  },
  ...MIRO_POSITION_PARAMS,
  ...MIRO_PARENT_PARAM,
  width: MIRO_SIZE_PARAMS.width,
  ...MIRO_ROTATION_PARAM,
} as const satisfies ToolConfig['params']

export function miroTextBody(params: MiroTextParams) {
  return {
    data: miroCompact({ content: miroText(params.content) }),
    style: miroCompact({
      color: miroText(params.textColor),
      fillColor: miroText(params.fillColor),
      fillOpacity: miroText(params.fillOpacity),
      fontSize: miroText(params.fontSize),
      fontFamily: miroText(params.fontFamily),
      textAlign: miroText(params.textAlign),
    }),
    ...miroPlacement(params, ['width', 'rotation']),
  }
}

/** Fields of a sticky note create and update: text, shape, style, and placement. */
export const MIRO_STICKY_NOTE_PARAMS = {
  content: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Text on the sticky note',
  },
  shape: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'square or rectangle (Miro default: square)',
  },
  fillColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Color name: gray, light_yellow, yellow, orange, light_green, green, dark_green, cyan, light_pink, pink, violet, red, light_blue, blue, dark_blue, or black (Miro default: light_yellow)',
  },
  textAlign: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Horizontal text alignment: left, right, or center',
  },
  textAlignVertical: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Vertical text alignment: top, middle, or bottom',
  },
  ...MIRO_FIXED_RATIO_PLACEMENT_PARAMS,
} as const satisfies ToolConfig['params']

export function miroStickyNoteBody(params: MiroStickyNoteParams) {
  return {
    data: miroCompact({ content: miroText(params.content), shape: miroText(params.shape) }),
    style: miroCompact({
      fillColor: miroText(params.fillColor),
      textAlign: miroText(params.textAlign),
      textAlignVertical: miroText(params.textAlignVertical),
    }),
    ...miroPlacement(params, ['width', 'height'], { fixedRatio: true }),
  }
}

/** Fields of a card create and update: content, theme, and placement. */
export const MIRO_CARD_PARAMS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Card title',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Card description',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date in UTC ISO 8601, such as 2026-03-30T12:00:00Z',
  },
  assigneeId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Miro user ID of the assignee, such as a board member ID',
  },
  cardTheme: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Border color as a hex value (Miro default: #2d9bf0)',
  },
  ...MIRO_PLACEMENT_PARAMS,
} as const satisfies ToolConfig['params']

export function miroCardBody(params: MiroCardParams) {
  return {
    data: miroCompact({
      title: miroText(params.title),
      description: miroText(params.description),
      dueDate: miroText(params.dueDate),
      assigneeId: miroText(params.assigneeId),
    }),
    style: miroCompact({ cardTheme: miroText(params.cardTheme) }),
    ...miroPlacement(params, ['width', 'height', 'rotation']),
  }
}

/** Fields of a frame create and update: title, color, position, and size. */
export const MIRO_FRAME_PARAMS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Frame title shown above the frame',
  },
  fillColor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Fill color as a hex value, such as #f5f6f8',
  },
  ...MIRO_POSITION_PARAMS,
  ...MIRO_SIZE_PARAMS,
} as const satisfies ToolConfig['params']

export function miroFrameBody(params: MiroFrameParams) {
  return {
    data: miroCompact({ title: miroText(params.title) }),
    style: miroCompact({ fillColor: miroText(params.fillColor) }),
    ...miroPlacement(params, ['width', 'height'], { parent: false }),
  }
}
