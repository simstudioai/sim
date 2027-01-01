import { MiroIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  NO_CHANGE_OPTION,
  parseOptionalNumberInput,
} from '@/blocks/utils'

const BOARD_FIELD_OPERATIONS = ['miro_create_board', 'miro_update_board', 'miro_copy_board']

const STICKY_NOTE_OPERATIONS = ['miro_create_sticky_note', 'miro_update_sticky_note']
const CARD_OPERATIONS = ['miro_create_card', 'miro_update_card']
const SHAPE_OPERATIONS = ['miro_create_shape', 'miro_update_shape']
const TEXT_OPERATIONS = ['miro_create_text', 'miro_update_text']
const FRAME_OPERATIONS = ['miro_create_frame', 'miro_update_frame']
const CONNECTOR_FIELD_OPERATIONS = ['miro_create_connector', 'miro_update_connector']
const TAG_FIELD_OPERATIONS = ['miro_create_tag', 'miro_update_tag']

/** Operations that create an item from a URL. */
const URL_ITEM_OPERATIONS = ['miro_create_image', 'miro_create_document', 'miro_create_embed']

/** Every operation that works inside one board. */
const BOARD_SCOPED_OPERATIONS = [
  'miro_get_board',
  'miro_update_board',
  'miro_delete_board',
  'miro_list_board_members',
  'miro_get_board_member',
  'miro_share_board',
  'miro_update_board_member',
  'miro_remove_board_member',
  'miro_list_items',
  'miro_get_item',
  'miro_update_item_position',
  'miro_delete_item',
  ...STICKY_NOTE_OPERATIONS,
  ...CARD_OPERATIONS,
  ...SHAPE_OPERATIONS,
  ...TEXT_OPERATIONS,
  ...FRAME_OPERATIONS,
  ...URL_ITEM_OPERATIONS,
  'miro_list_connectors',
  'miro_get_connector',
  'miro_create_connector',
  'miro_update_connector',
  'miro_delete_connector',
  'miro_list_tags',
  'miro_get_tag',
  'miro_create_tag',
  'miro_update_tag',
  'miro_delete_tag',
  'miro_list_item_tags',
  'miro_attach_tag',
  'miro_remove_tag',
  'miro_list_items_by_tag',
]

const ITEM_ID_OPERATIONS = [
  'miro_get_item',
  'miro_update_item_position',
  'miro_delete_item',
  'miro_update_sticky_note',
  'miro_update_card',
  'miro_update_shape',
  'miro_update_text',
  'miro_update_frame',
  'miro_list_item_tags',
  'miro_attach_tag',
  'miro_remove_tag',
]

const MEMBER_ID_OPERATIONS = [
  'miro_get_board_member',
  'miro_update_board_member',
  'miro_remove_board_member',
]

const CONNECTOR_ID_OPERATIONS = [
  'miro_get_connector',
  'miro_update_connector',
  'miro_delete_connector',
]

const TAG_ID_OPERATIONS = [
  'miro_get_tag',
  'miro_update_tag',
  'miro_delete_tag',
  'miro_attach_tag',
  'miro_remove_tag',
  'miro_list_items_by_tag',
]

const POSITIONED_OPERATIONS = [
  'miro_update_item_position',
  ...STICKY_NOTE_OPERATIONS,
  ...CARD_OPERATIONS,
  ...SHAPE_OPERATIONS,
  ...TEXT_OPERATIONS,
  ...FRAME_OPERATIONS,
  ...URL_ITEM_OPERATIONS,
]

/** Frames cannot be placed inside another frame. */
const PARENTED_OPERATIONS = POSITIONED_OPERATIONS.filter((op) => !FRAME_OPERATIONS.includes(op))

const WIDTH_OPERATIONS = [
  ...STICKY_NOTE_OPERATIONS,
  ...CARD_OPERATIONS,
  ...SHAPE_OPERATIONS,
  ...TEXT_OPERATIONS,
  ...FRAME_OPERATIONS,
  'miro_create_image',
  'miro_create_embed',
]

const HEIGHT_OPERATIONS = WIDTH_OPERATIONS.filter((op) => !TEXT_OPERATIONS.includes(op))

const ROTATION_OPERATIONS = [
  ...CARD_OPERATIONS,
  ...SHAPE_OPERATIONS,
  ...TEXT_OPERATIONS,
  'miro_create_image',
]

const OFFSET_PAGED_OPERATIONS = [
  'miro_list_boards',
  'miro_list_board_members',
  'miro_list_tags',
  'miro_list_items_by_tag',
]

const CURSOR_PAGED_OPERATIONS = ['miro_list_items', 'miro_list_connectors']

const ACCESS_LEVELS = [
  { label: 'Private', id: 'private' },
  { label: 'Can view', id: 'view' },
  { label: 'Can comment', id: 'comment' },
  { label: 'Can edit', id: 'edit' },
]

const TEXT_ALIGN_OPTIONS = [
  { label: 'Left', id: 'left' },
  { label: 'Center', id: 'center' },
  { label: 'Right', id: 'right' },
]

const TEXT_ALIGN_VERTICAL_OPTIONS = [
  { label: 'Top', id: 'top' },
  { label: 'Middle', id: 'middle' },
  { label: 'Bottom', id: 'bottom' },
]

const STROKE_CAP_OPTIONS = [
  { label: 'None', id: 'none' },
  { label: 'Stealth', id: 'stealth' },
  { label: 'Rounded stealth', id: 'rounded_stealth' },
  { label: 'Arrow', id: 'arrow' },
  { label: 'Triangle', id: 'triangle' },
  { label: 'Filled triangle', id: 'filled_triangle' },
  { label: 'Diamond', id: 'diamond' },
  { label: 'Filled diamond', id: 'filled_diamond' },
  { label: 'Oval', id: 'oval' },
  { label: 'Filled oval', id: 'filled_oval' },
  { label: 'ERD one', id: 'erd_one' },
  { label: 'ERD many', id: 'erd_many' },
  { label: 'ERD only one', id: 'erd_only_one' },
  { label: 'ERD zero or one', id: 'erd_zero_or_one' },
  { label: 'ERD one or many', id: 'erd_one_or_many' },
  { label: 'ERD zero or many', id: 'erd_zero_or_many' },
]

const SNAP_TO_OPTIONS = [
  { label: 'Auto', id: 'auto' },
  { label: 'Top', id: 'top' },
  { label: 'Right', id: 'right' },
  { label: 'Bottom', id: 'bottom' },
  { label: 'Left', id: 'left' },
]

const SHAPE_TYPES = [
  'rectangle',
  'round_rectangle',
  'circle',
  'triangle',
  'rhombus',
  'parallelogram',
  'trapezoid',
  'pentagon',
  'hexagon',
  'octagon',
  'wedge_round_rectangle_callout',
  'star',
  'flow_chart_predefined_process',
  'cloud',
  'cross',
  'can',
  'right_arrow',
  'left_arrow',
  'left_right_arrow',
  'left_brace',
  'right_brace',
  'flow_chart_connector',
  'flow_chart_magnetic_disk',
  'flow_chart_input_output',
  'flow_chart_decision',
  'flow_chart_delay',
  'flow_chart_display',
  'flow_chart_document',
  'flow_chart_magnetic_drum',
  'flow_chart_internal_storage',
  'flow_chart_manual_input',
  'flow_chart_manual_operation',
  'flow_chart_merge',
  'flow_chart_multidocuments',
  'flow_chart_note_curly_left',
  'flow_chart_note_curly_right',
  'flow_chart_note_square',
  'flow_chart_offpage_connector',
  'flow_chart_or',
  'flow_chart_predefined_process_2',
  'flow_chart_preparation',
  'flow_chart_process',
  'flow_chart_online_storage',
  'flow_chart_summing_junction',
  'flow_chart_terminator',
]

const FONT_FAMILIES = [
  'arial',
  'abril_fatface',
  'bangers',
  'eb_garamond',
  'georgia',
  'graduate',
  'gravitas_one',
  'fredoka_one',
  'nixie_one',
  'open_sans',
  'permanent_marker',
  'pt_sans',
  'pt_sans_narrow',
  'pt_serif',
  'rammetto_one',
  'roboto',
  'roboto_condensed',
  'roboto_slab',
  'caveat',
  'times_new_roman',
  'titan_one',
  'lemon_tuesday',
  'roboto_mono',
  'noto_sans',
  'plex_sans',
  'plex_serif',
  'plex_mono',
  'spoof',
  'tiempos_text',
  'formular',
]

const STICKY_COLORS = [
  'gray',
  'light_yellow',
  'yellow',
  'orange',
  'light_green',
  'green',
  'dark_green',
  'cyan',
  'light_pink',
  'pink',
  'violet',
  'red',
  'light_blue',
  'blue',
  'dark_blue',
  'black',
]

const TAG_COLORS = [
  'red',
  'light_green',
  'cyan',
  'yellow',
  'magenta',
  'green',
  'blue',
  'gray',
  'violet',
  'dark_green',
  'dark_blue',
  'black',
]

const ITEM_TYPES = [
  'sticky_note',
  'card',
  'shape',
  'text',
  'frame',
  'image',
  'document',
  'embed',
  'app_card',
  'preview',
  'doc_format',
  'data_table_format',
]

/** `snake_case` → `Snake case` for option labels. */
function optionLabel(id: string): string {
  const words = id.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function choices(ids: readonly string[]) {
  return ids.map((id) => ({ label: optionLabel(id), id }))
}

/**
 * Options for an optional dropdown a create and an update share. Both send nothing for the blank
 * option: a create leads with `unsetLabel` (Miro's default), an update with "No change". Pair it
 * with `dependsOn: ['operation']` so switching the operation clears the value.
 */
function unsetOrNoChange(unsetLabel: string, list: ReadonlyArray<{ label: string; id: string }>) {
  return (params?: { values: Record<string, unknown> }) => {
    const operation = params?.values.operation
    const blank =
      typeof operation === 'string' && operation.startsWith('miro_update_')
        ? NO_CHANGE_OPTION
        : { label: unsetLabel, id: '' }
    return [blank, ...list]
  }
}

const ITEM_OUTPUT_FIELDS =
  'id, type, data, style, position {x, y, origin, relativeTo}, geometry {width, height, rotation}, parentId, createdAt, createdById, modifiedAt, modifiedById'

const BOARD_OUTPUT_FIELDS =
  'id, name, description, viewLink, team {id, name}, projectId, owner {id, name}, createdBy, modifiedBy, currentUserRole, policy {sharingPolicy, permissionsPolicy}, createdAt, modifiedAt, lastOpenedAt'

const CONNECTOR_OUTPUT_FIELDS =
  'id, shape, startItem {itemId, position}, endItem {itemId, position}, captions, style, isSupported, createdAt, createdById, modifiedAt, modifiedById'

/** Miro boards, board items, connectors, and tags. */
export const MiroBlock: BlockConfig = {
  type: 'miro',
  name: 'Miro',
  description: 'Create and organize Miro boards, sticky notes, cards, shapes, and connectors',
  longDescription:
    'List, create, copy, update, and delete Miro boards, and invite, update, or remove board members. Add sticky notes, cards, shapes, text, and frames, add images, documents, and embeds from a URL, and read, move, update, or delete any item. Draw and restyle connectors between items, and create tags, attach them to sticky notes and cards, and find items by tag. Connects with an access token from a Miro app you install in your own team.',
  docsLink: 'https://docs.sim.ai/integrations/miro',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FDE050',
  icon: MiroIcon,
  authMode: AuthMode.OAuth,
  canvasPresentation: {
    defaultTitle: 'Miro',
    sentences: {
      byOperation: {
        miro_get_token_info: ['Read the connected Miro token'],
        miro_list_boards: ['List boards', { text: 'matching', field: 'query' }],
        miro_get_board: [{ text: 'Read board', field: 'boardId', core: true }],
        miro_create_board: ['Create board', { text: '', field: 'name' }],
        miro_update_board: [{ text: 'Update board', field: 'boardId', core: true }],
        miro_copy_board: [
          { text: 'Copy board', field: 'copyFrom', core: true },
          { text: 'as', field: 'name' },
        ],
        miro_delete_board: [{ text: 'Delete board', field: 'boardId', core: true }],
        miro_list_board_members: [{ text: 'List members of', field: 'boardId', core: true }],
        miro_get_board_member: [
          { text: 'Read member', field: 'memberId', core: true },
          { text: 'of', field: 'boardId' },
        ],
        miro_share_board: [
          { text: 'Invite', field: 'emails', core: true },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_board_member: [
          { text: 'Change the role of', field: 'memberId', core: true },
          { text: 'to', field: 'role' },
        ],
        miro_remove_board_member: [
          { text: 'Remove', field: 'memberId', core: true },
          { text: 'from', field: 'boardId' },
        ],
        miro_list_items: [{ text: 'List items on', field: 'boardId', core: true }],
        miro_get_item: [{ text: 'Read item', field: 'itemId', core: true }],
        miro_update_item_position: [{ text: 'Move item', field: 'itemId', core: true }],
        miro_delete_item: [{ text: 'Delete item', field: 'itemId', core: true }],
        miro_create_sticky_note: [
          'Add sticky note',
          { text: '', field: 'content' },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_sticky_note: [{ text: 'Update sticky note', field: 'itemId', core: true }],
        miro_create_card: [
          'Add card',
          { text: '', field: 'title' },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_card: [{ text: 'Update card', field: 'itemId', core: true }],
        miro_create_shape: [
          'Add shape',
          { text: '', field: 'content' },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_shape: [{ text: 'Update shape', field: 'itemId', core: true }],
        miro_create_text: [
          { text: 'Add text', field: 'content', core: true },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_text: [{ text: 'Update text', field: 'itemId', core: true }],
        miro_create_frame: [
          'Add frame',
          { text: '', field: 'title' },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_update_frame: [{ text: 'Update frame', field: 'itemId', core: true }],
        miro_create_image: [
          { text: 'Add image', field: 'url', core: true },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_create_document: [
          { text: 'Add document', field: 'url', core: true },
          { text: 'to', field: 'boardId', core: true },
        ],
        miro_create_embed: [
          { text: 'Embed', field: 'url', core: true },
          { text: 'on', field: 'boardId', core: true },
        ],
        miro_list_connectors: [{ text: 'List connectors on', field: 'boardId', core: true }],
        miro_get_connector: [{ text: 'Read connector', field: 'connectorId', core: true }],
        miro_create_connector: [
          { text: 'Connect', field: 'startItemId', core: true },
          { text: 'to', field: 'endItemId', core: true },
        ],
        miro_update_connector: [{ text: 'Update connector', field: 'connectorId', core: true }],
        miro_delete_connector: [{ text: 'Delete connector', field: 'connectorId', core: true }],
        miro_list_tags: [{ text: 'List tags on', field: 'boardId', core: true }],
        miro_get_tag: [{ text: 'Read tag', field: 'tagId', core: true }],
        miro_create_tag: [
          { text: 'Create tag', field: 'title', core: true },
          { text: 'on', field: 'boardId', core: true },
        ],
        miro_update_tag: [{ text: 'Update tag', field: 'tagId', core: true }],
        miro_delete_tag: [{ text: 'Delete tag', field: 'tagId', core: true }],
        miro_list_item_tags: [{ text: 'List tags on item', field: 'itemId', core: true }],
        miro_attach_tag: [
          { text: 'Tag item', field: 'itemId', core: true },
          { text: 'with', field: 'tagId', core: true },
        ],
        miro_remove_tag: [
          { text: 'Remove tag', field: 'tagId', core: true },
          { text: 'from item', field: 'itemId', core: true },
        ],
        miro_list_items_by_tag: [{ text: 'List items tagged', field: 'tagId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Boards', id: 'miro_list_boards' },
        { label: 'Get Board', id: 'miro_get_board' },
        { label: 'Create Board', id: 'miro_create_board' },
        { label: 'Update Board', id: 'miro_update_board' },
        { label: 'Copy Board', id: 'miro_copy_board' },
        { label: 'Delete Board', id: 'miro_delete_board' },
        { label: 'List Board Members', id: 'miro_list_board_members' },
        { label: 'Get Board Member', id: 'miro_get_board_member' },
        { label: 'Share Board', id: 'miro_share_board' },
        { label: 'Update Board Member', id: 'miro_update_board_member' },
        { label: 'Remove Board Member', id: 'miro_remove_board_member' },
        { label: 'List Items', id: 'miro_list_items' },
        { label: 'Get Item', id: 'miro_get_item' },
        { label: 'Move Item', id: 'miro_update_item_position' },
        { label: 'Delete Item', id: 'miro_delete_item' },
        { label: 'Create Sticky Note', id: 'miro_create_sticky_note' },
        { label: 'Update Sticky Note', id: 'miro_update_sticky_note' },
        { label: 'Create Card', id: 'miro_create_card' },
        { label: 'Update Card', id: 'miro_update_card' },
        { label: 'Create Shape', id: 'miro_create_shape' },
        { label: 'Update Shape', id: 'miro_update_shape' },
        { label: 'Create Text', id: 'miro_create_text' },
        { label: 'Update Text', id: 'miro_update_text' },
        { label: 'Create Frame', id: 'miro_create_frame' },
        { label: 'Update Frame', id: 'miro_update_frame' },
        { label: 'Create Image', id: 'miro_create_image' },
        { label: 'Create Document', id: 'miro_create_document' },
        { label: 'Create Embed', id: 'miro_create_embed' },
        { label: 'List Connectors', id: 'miro_list_connectors' },
        { label: 'Get Connector', id: 'miro_get_connector' },
        { label: 'Create Connector', id: 'miro_create_connector' },
        { label: 'Update Connector', id: 'miro_update_connector' },
        { label: 'Delete Connector', id: 'miro_delete_connector' },
        { label: 'List Tags', id: 'miro_list_tags' },
        { label: 'Get Tag', id: 'miro_get_tag' },
        { label: 'Create Tag', id: 'miro_create_tag' },
        { label: 'Update Tag', id: 'miro_update_tag' },
        { label: 'Delete Tag', id: 'miro_delete_tag' },
        { label: 'List Item Tags', id: 'miro_list_item_tags' },
        { label: 'Attach Tag', id: 'miro_attach_tag' },
        { label: 'Remove Tag', id: 'miro_remove_tag' },
        { label: 'List Items by Tag', id: 'miro_list_items_by_tag' },
        { label: 'Get Token Info', id: 'miro_get_token_info' },
      ],
      value: () => 'miro_list_boards',
    },
    {
      id: 'credential',
      title: 'Miro Account',
      type: 'oauth-input',
      serviceId: 'miro',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Miro credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Miro Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'boardId',
      title: 'Board ID',
      type: 'short-input',
      placeholder: 'Board ID from the board URL, such as uXjVOfjkmAk=',
      condition: { field: 'operation', value: BOARD_SCOPED_OPERATIONS },
      required: true,
    },
    {
      id: 'copyFrom',
      title: 'Board to Copy',
      type: 'short-input',
      placeholder: 'ID of the board or template to copy',
      condition: { field: 'operation', value: 'miro_copy_board' },
      required: true,
    },
    {
      id: 'name',
      title: 'Board Name',
      type: 'short-input',
      placeholder: 'Enter board name',
      condition: { field: 'operation', value: BOARD_FIELD_OPERATIONS },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter description',
      condition: { field: 'operation', value: [...BOARD_FIELD_OPERATIONS, ...CARD_OPERATIONS] },
    },
    {
      id: 'memberId',
      title: 'Member ID',
      type: 'short-input',
      placeholder: 'Board member ID from List Board Members',
      condition: { field: 'operation', value: MEMBER_ID_OPERATIONS },
      required: true,
    },
    {
      id: 'emails',
      title: 'Emails',
      type: 'long-input',
      placeholder: 'alex@example.com, sam@example.com (up to 20)',
      condition: { field: 'operation', value: 'miro_share_board' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of up to 20 email addresses to invite to the Miro board, such as alex@example.com, sam@example.com. Return ONLY the comma-separated list.',
      },
    },
    {
      id: 'role',
      title: 'Role',
      type: 'dropdown',
      options: [
        { label: 'Viewer', id: 'viewer' },
        { label: 'Commenter', id: 'commenter' },
        { label: 'Editor', id: 'editor' },
        { label: 'Co-owner', id: 'coowner' },
        { label: 'Owner', id: 'owner' },
      ],
      value: () => 'commenter',
      condition: { field: 'operation', value: ['miro_share_board', 'miro_update_board_member'] },
      required: { field: 'operation', value: 'miro_update_board_member' },
    },
    {
      id: 'message',
      title: 'Invitation Message',
      type: 'long-input',
      placeholder: 'Message to include in the invitation email',
      condition: { field: 'operation', value: 'miro_share_board' },
      mode: 'advanced',
    },
    {
      id: 'itemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'Item ID from List Items or a create operation',
      condition: { field: 'operation', value: ITEM_ID_OPERATIONS },
      required: true,
    },
    {
      id: 'connectorId',
      title: 'Connector ID',
      type: 'short-input',
      placeholder: 'Connector ID from List Connectors',
      condition: { field: 'operation', value: CONNECTOR_ID_OPERATIONS },
      required: true,
    },
    {
      id: 'tagId',
      title: 'Tag ID',
      type: 'short-input',
      placeholder: 'Tag ID from List Tags or Create Tag',
      condition: { field: 'operation', value: TAG_ID_OPERATIONS },
      required: true,
    },
    {
      id: 'content',
      title: 'Text',
      type: 'long-input',
      placeholder: 'Enter the text to show',
      condition: {
        field: 'operation',
        value: [...STICKY_NOTE_OPERATIONS, ...SHAPE_OPERATIONS, ...TEXT_OPERATIONS],
      },
      required: { field: 'operation', value: 'miro_create_text' },
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter title',
      condition: {
        field: 'operation',
        value: [
          ...CARD_OPERATIONS,
          ...FRAME_OPERATIONS,
          'miro_create_image',
          'miro_create_document',
          ...TAG_FIELD_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: 'miro_create_tag' },
    },
    {
      id: 'url',
      title: 'URL',
      type: 'short-input',
      placeholder: 'https://example.com/diagram.png',
      condition: { field: 'operation', value: URL_ITEM_OPERATIONS },
      required: true,
    },
    {
      id: 'stickyShape',
      title: 'Sticky Note Shape',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default (square)', [
        { label: 'Square', id: 'square' },
        { label: 'Rectangle', id: 'rectangle' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: STICKY_NOTE_OPERATIONS },
    },
    {
      id: 'stickyColor',
      title: 'Color',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default (light yellow)', choices(STICKY_COLORS)),
      value: () => '',
      condition: { field: 'operation', value: STICKY_NOTE_OPERATIONS },
    },
    {
      id: 'shapeType',
      title: 'Shape',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default (rectangle)', choices(SHAPE_TYPES)),
      value: () => '',
      condition: { field: 'operation', value: SHAPE_OPERATIONS },
    },
    {
      id: 'dueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: '2026-03-30T12:00:00Z',
      condition: { field: 'operation', value: CARD_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a UTC ISO 8601 timestamp for the requested due date, such as 2026-03-30T12:00:00Z. Return ONLY the timestamp string.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'assigneeId',
      title: 'Assignee ID',
      type: 'short-input',
      placeholder: 'Miro user ID of the assignee',
      condition: { field: 'operation', value: CARD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'cardTheme',
      title: 'Card Color',
      type: 'short-input',
      placeholder: 'Hex border color, such as #2d9bf0',
      condition: { field: 'operation', value: CARD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'fillColor',
      title: 'Fill Color',
      type: 'short-input',
      placeholder: 'Hex color, such as #fff9b1',
      condition: {
        field: 'operation',
        value: [...SHAPE_OPERATIONS, ...TEXT_OPERATIONS, ...FRAME_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'tagColor',
      title: 'Tag Color',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', choices(TAG_COLORS)),
      value: () => '',
      condition: { field: 'operation', value: TAG_FIELD_OPERATIONS },
    },
    {
      id: 'fillOpacity',
      title: 'Fill Opacity',
      type: 'short-input',
      placeholder: '0.0 to 1.0',
      condition: { field: 'operation', value: [...SHAPE_OPERATIONS, ...TEXT_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'textColor',
      title: 'Text Color',
      type: 'short-input',
      placeholder: 'Hex color, such as #1a1a1a',
      condition: {
        field: 'operation',
        value: [...SHAPE_OPERATIONS, ...TEXT_OPERATIONS, ...CONNECTOR_FIELD_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'fontSize',
      title: 'Font Size',
      type: 'short-input',
      placeholder: 'Defaults to 14',
      condition: {
        field: 'operation',
        value: [...SHAPE_OPERATIONS, ...TEXT_OPERATIONS, ...CONNECTOR_FIELD_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'fontFamily',
      title: 'Font',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', choices(FONT_FAMILIES)),
      value: () => '',
      condition: { field: 'operation', value: [...SHAPE_OPERATIONS, ...TEXT_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'textAlign',
      title: 'Text Alignment',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', TEXT_ALIGN_OPTIONS),
      value: () => '',
      condition: {
        field: 'operation',
        value: [...STICKY_NOTE_OPERATIONS, ...SHAPE_OPERATIONS, ...TEXT_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'textAlignVertical',
      title: 'Vertical Alignment',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', TEXT_ALIGN_VERTICAL_OPTIONS),
      value: () => '',
      condition: { field: 'operation', value: [...STICKY_NOTE_OPERATIONS, ...SHAPE_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'borderColor',
      title: 'Border Color',
      type: 'short-input',
      placeholder: 'Hex color, such as #1a1a1a',
      condition: { field: 'operation', value: SHAPE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'borderOpacity',
      title: 'Border Opacity',
      type: 'short-input',
      placeholder: '0.0 to 1.0',
      condition: { field: 'operation', value: SHAPE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'borderWidth',
      title: 'Border Width',
      type: 'short-input',
      placeholder: '1 to 24',
      condition: { field: 'operation', value: SHAPE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'borderStyle',
      title: 'Border Style',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', [
        { label: 'Normal', id: 'normal' },
        { label: 'Dotted', id: 'dotted' },
        { label: 'Dashed', id: 'dashed' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: SHAPE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'embedMode',
      title: 'Display Mode',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Inline', id: 'inline' },
        { label: 'Modal', id: 'modal' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'miro_create_embed' },
      mode: 'advanced',
    },
    {
      id: 'previewUrl',
      title: 'Preview Image URL',
      type: 'short-input',
      placeholder: 'https://example.com/preview.png',
      condition: { field: 'operation', value: 'miro_create_embed' },
      mode: 'advanced',
    },
    {
      id: 'startItemId',
      title: 'Start Item ID',
      type: 'short-input',
      placeholder: 'ID of the item the line starts at',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      required: { field: 'operation', value: 'miro_create_connector' },
    },
    {
      id: 'endItemId',
      title: 'End Item ID',
      type: 'short-input',
      placeholder: 'ID of the item the line ends at',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      required: { field: 'operation', value: 'miro_create_connector' },
    },
    {
      id: 'connectorShape',
      title: 'Line Path',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default (curved)', [
        { label: 'Straight', id: 'straight' },
        { label: 'Elbowed', id: 'elbowed' },
        { label: 'Curved', id: 'curved' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
    },
    {
      id: 'captions',
      title: 'Captions',
      type: 'code',
      language: 'json',
      placeholder: '[{"content": "Yes", "position": "50%"}]',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Miro connector captions. Each caption is an object with "content" (the text, required), and optionally "position" (a percentage along the line, such as "50%") and "textAlignVertical" ("top", "middle", or "bottom"). Return ONLY the JSON array.',
        generationType: 'json-object',
      },
    },
    {
      id: 'textOrientation',
      title: 'Caption Orientation',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default (aligned)', [
        { label: 'Aligned with the line', id: 'aligned' },
        { label: 'Horizontal', id: 'horizontal' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'startSnapTo',
      title: 'Start Side',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', SNAP_TO_OPTIONS),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'endSnapTo',
      title: 'End Side',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', SNAP_TO_OPTIONS),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'strokeColor',
      title: 'Line Color',
      type: 'short-input',
      placeholder: 'Hex color, such as #000000',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'strokeWidth',
      title: 'Line Width',
      type: 'short-input',
      placeholder: '1 to 24',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'strokeStyle',
      title: 'Line Style',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', [
        { label: 'Normal', id: 'normal' },
        { label: 'Dotted', id: 'dotted' },
        { label: 'Dashed', id: 'dashed' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'startStrokeCap',
      title: 'Start Cap',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', STROKE_CAP_OPTIONS),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'endStrokeCap',
      title: 'End Cap',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Default', STROKE_CAP_OPTIONS),
      value: () => '',
      condition: { field: 'operation', value: CONNECTOR_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'x',
      title: 'X',
      type: 'short-input',
      placeholder: 'X in pixels from the board center; set with Y',
      condition: { field: 'operation', value: POSITIONED_OPERATIONS },
    },
    {
      id: 'y',
      title: 'Y',
      type: 'short-input',
      placeholder: 'Y in pixels from the board center; set with X',
      condition: { field: 'operation', value: POSITIONED_OPERATIONS },
    },
    {
      id: 'parentId',
      title: 'Frame ID',
      type: 'short-input',
      placeholder: 'ID of the frame to place the item in',
      condition: { field: 'operation', value: PARENTED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'width',
      title: 'Width',
      type: 'short-input',
      placeholder: 'Width in pixels',
      condition: { field: 'operation', value: WIDTH_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'height',
      title: 'Height',
      type: 'short-input',
      placeholder: 'Height in pixels',
      condition: { field: 'operation', value: HEIGHT_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'rotation',
      title: 'Rotation',
      type: 'short-input',
      placeholder: 'Degrees; positive turns clockwise',
      condition: { field: 'operation', value: ROTATION_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'query',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Text to match in board names and descriptions',
      condition: { field: 'operation', value: 'miro_list_boards' },
      mode: 'advanced',
    },
    {
      id: 'teamId',
      title: 'Team ID',
      type: 'short-input',
      placeholder: 'Team ID, as returned by Get Token Info',
      condition: {
        field: 'operation',
        value: ['miro_list_boards', ...BOARD_FIELD_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'projectId',
      title: 'Space ID',
      type: 'short-input',
      placeholder: 'Space (formerly project) ID',
      condition: {
        field: 'operation',
        value: ['miro_list_boards', 'miro_create_board', 'miro_update_board'],
      },
      mode: 'advanced',
    },
    {
      id: 'owner',
      title: 'Owner ID',
      type: 'short-input',
      placeholder: 'User ID of the board owner',
      condition: { field: 'operation', value: 'miro_list_boards' },
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Last modified', id: 'last_modified' },
        { label: 'Last opened', id: 'last_opened' },
        { label: 'Last created', id: 'last_created' },
        { label: 'Alphabetically', id: 'alphabetically' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'miro_list_boards' },
      mode: 'advanced',
    },
    {
      id: 'access',
      title: 'Link Access',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Keep default', ACCESS_LEVELS),
      value: () => '',
      condition: { field: 'operation', value: BOARD_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'teamAccess',
      title: 'Team Access',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Keep default', ACCESS_LEVELS),
      value: () => '',
      condition: { field: 'operation', value: BOARD_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'organizationAccess',
      title: 'Organization Access',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Keep default', ACCESS_LEVELS),
      value: () => '',
      condition: { field: 'operation', value: BOARD_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'copyAccess',
      title: 'Who Can Copy',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: unsetOrNoChange('Keep default', [
        { label: 'Anyone', id: 'anyone' },
        { label: 'Team members', id: 'team_members' },
        { label: 'Team editors', id: 'team_editors' },
        { label: 'Board owner', id: 'board_owner' },
      ]),
      value: () => '',
      condition: { field: 'operation', value: BOARD_FIELD_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'itemType',
      title: 'Item Type',
      type: 'dropdown',
      options: [{ label: 'All types', id: '' }, ...choices(ITEM_TYPES)],
      value: () => '',
      condition: { field: 'operation', value: 'miro_list_items' },
      mode: 'advanced',
    },
    {
      id: 'parentItemId',
      title: 'Inside Frame',
      type: 'short-input',
      placeholder: 'Frame ID to list the items of',
      condition: { field: 'operation', value: 'miro_list_items' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: '1 to 50 (10 to 50 for items and connectors)',
      condition: {
        field: 'operation',
        value: [...OFFSET_PAGED_OPERATIONS, ...CURSOR_PAGED_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Defaults to 0',
      condition: { field: 'operation', value: OFFSET_PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'Cursor from the previous page',
      condition: { field: 'operation', value: CURSOR_PAGED_OPERATIONS },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'miro_get_token_info',
      'miro_list_boards',
      'miro_get_board',
      'miro_create_board',
      'miro_update_board',
      'miro_copy_board',
      'miro_delete_board',
      'miro_list_board_members',
      'miro_get_board_member',
      'miro_share_board',
      'miro_update_board_member',
      'miro_remove_board_member',
      'miro_list_items',
      'miro_get_item',
      'miro_update_item_position',
      'miro_delete_item',
      'miro_create_sticky_note',
      'miro_update_sticky_note',
      'miro_create_card',
      'miro_update_card',
      'miro_create_shape',
      'miro_update_shape',
      'miro_create_text',
      'miro_update_text',
      'miro_create_frame',
      'miro_update_frame',
      'miro_create_image',
      'miro_create_document',
      'miro_create_embed',
      'miro_list_connectors',
      'miro_get_connector',
      'miro_create_connector',
      'miro_update_connector',
      'miro_delete_connector',
      'miro_list_tags',
      'miro_get_tag',
      'miro_create_tag',
      'miro_update_tag',
      'miro_delete_tag',
      'miro_list_item_tags',
      'miro_attach_tag',
      'miro_remove_tag',
      'miro_list_items_by_tag',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const shapeField = STICKY_NOTE_OPERATIONS.includes(operation)
          ? params.stickyShape
          : SHAPE_OPERATIONS.includes(operation)
            ? params.shapeType
            : CONNECTOR_FIELD_OPERATIONS.includes(operation)
              ? params.connectorShape
              : undefined
        const colorField = STICKY_NOTE_OPERATIONS.includes(operation)
          ? params.stickyColor
          : TAG_FIELD_OPERATIONS.includes(operation)
            ? params.tagColor
            : params.fillColor
        return {
          shape: blockFieldOrToolArg(context, shapeField, params.shape),
          fillColor: blockFieldOrToolArg(context, colorField, params.fillColor),
          type: blockFieldOrToolArg(context, params.itemType, params.type),
          mode: blockFieldOrToolArg(context, params.embedMode, params.mode),
          x: parseOptionalNumberInput(params.x, 'X'),
          y: parseOptionalNumberInput(params.y, 'Y'),
          width: parseOptionalNumberInput(params.width, 'Width'),
          height: parseOptionalNumberInput(params.height, 'Height'),
          rotation: parseOptionalNumberInput(params.rotation, 'Rotation'),
          limit: parseOptionalNumberInput(params.limit, 'Limit'),
          offset: parseOptionalNumberInput(params.offset, 'Offset'),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Miro credential' },
    boardId: { type: 'string', description: 'Board ID' },
    copyFrom: { type: 'string', description: 'ID of the board to copy' },
    name: { type: 'string', description: 'Board name' },
    description: { type: 'string', description: 'Board or card description' },
    teamId: { type: 'string', description: 'Team ID' },
    projectId: { type: 'string', description: 'Space (formerly project) ID' },
    query: { type: 'string', description: 'Board search text' },
    owner: { type: 'string', description: 'Board owner user ID filter' },
    sort: { type: 'string', description: 'Board sort order' },
    access: { type: 'string', description: 'Access for anyone with the link' },
    teamAccess: { type: 'string', description: 'Access for team members' },
    organizationAccess: { type: 'string', description: 'Access for organization members' },
    copyAccess: { type: 'string', description: 'Who can copy the board' },
    memberId: { type: 'string', description: 'Board member ID' },
    emails: { type: 'string', description: 'Email addresses to invite, comma separated' },
    role: { type: 'string', description: 'Board member role' },
    message: { type: 'string', description: 'Invitation email message' },
    itemId: { type: 'string', description: 'Item ID' },
    itemType: { type: 'string', description: 'Item type filter for List Items' },
    parentItemId: { type: 'string', description: 'Frame ID to list the items of' },
    content: { type: 'string', description: 'Text of a sticky note, shape, or text item' },
    title: { type: 'string', description: 'Title of a card, frame, image, document, or tag' },
    url: { type: 'string', description: 'URL of the image, document, or embed' },
    stickyShape: { type: 'string', description: 'Sticky note shape' },
    stickyColor: { type: 'string', description: 'Sticky note color' },
    shapeType: { type: 'string', description: 'Shape type' },
    dueDate: { type: 'string', description: 'Card due date (ISO 8601)' },
    assigneeId: { type: 'string', description: 'Card assignee user ID' },
    cardTheme: { type: 'string', description: 'Card border color' },
    fillColor: { type: 'string', description: 'Fill color (hex)' },
    tagColor: { type: 'string', description: 'Tag color' },
    fillOpacity: { type: 'string', description: 'Fill opacity' },
    textColor: { type: 'string', description: 'Text or connector caption color (hex)' },
    fontSize: { type: 'string', description: 'Font size of text or connector captions' },
    fontFamily: { type: 'string', description: 'Font' },
    textAlign: { type: 'string', description: 'Horizontal text alignment' },
    textAlignVertical: { type: 'string', description: 'Vertical text alignment' },
    borderColor: { type: 'string', description: 'Shape border color (hex)' },
    borderOpacity: { type: 'string', description: 'Shape border opacity' },
    borderWidth: { type: 'string', description: 'Shape border width' },
    borderStyle: { type: 'string', description: 'Shape border style' },
    embedMode: { type: 'string', description: 'Embed display mode' },
    previewUrl: { type: 'string', description: 'Embed preview image URL' },
    connectorId: { type: 'string', description: 'Connector ID' },
    startItemId: { type: 'string', description: 'Connector start item ID' },
    endItemId: { type: 'string', description: 'Connector end item ID' },
    connectorShape: { type: 'string', description: 'Connector line path' },
    captions: { type: 'json', description: 'Connector captions' },
    textOrientation: { type: 'string', description: 'Connector caption orientation' },
    startSnapTo: { type: 'string', description: 'Side of the start item to attach to' },
    endSnapTo: { type: 'string', description: 'Side of the end item to attach to' },
    strokeColor: { type: 'string', description: 'Connector line color' },
    strokeWidth: { type: 'string', description: 'Connector line width' },
    strokeStyle: { type: 'string', description: 'Connector line style' },
    startStrokeCap: { type: 'string', description: 'Connector start cap' },
    endStrokeCap: { type: 'string', description: 'Connector end cap' },
    tagId: { type: 'string', description: 'Tag ID' },
    x: { type: 'number', description: 'X coordinate' },
    y: { type: 'number', description: 'Y coordinate' },
    parentId: { type: 'string', description: 'Parent frame ID' },
    width: { type: 'number', description: 'Width in pixels' },
    height: { type: 'number', description: 'Height in pixels' },
    rotation: { type: 'number', description: 'Rotation in degrees' },
    limit: { type: 'number', description: 'Page size' },
    offset: { type: 'number', description: 'Page offset' },
    cursor: { type: 'string', description: 'Page cursor' },
  },
  outputs: {
    boards: {
      type: 'json',
      description: `Boards (${BOARD_OUTPUT_FIELDS})`,
      condition: { field: 'operation', value: 'miro_list_boards' },
    },
    board: {
      type: 'json',
      description: `Board (${BOARD_OUTPUT_FIELDS})`,
      condition: {
        field: 'operation',
        value: ['miro_get_board', 'miro_create_board', 'miro_update_board', 'miro_copy_board'],
      },
    },
    members: {
      type: 'json',
      description: 'Board members (id, name, role)',
      condition: { field: 'operation', value: 'miro_list_board_members' },
    },
    member: {
      type: 'json',
      description: 'Board member (id, name, role)',
      condition: {
        field: 'operation',
        value: ['miro_get_board_member', 'miro_update_board_member'],
      },
    },
    queued: {
      type: 'boolean',
      description: 'Whether Miro accepted the update to apply later (no board returned)',
      condition: { field: 'operation', value: 'miro_update_board' },
    },
    successful: {
      type: 'json',
      description: 'IDs Miro returned for the invitations it sent, as text',
      condition: { field: 'operation', value: 'miro_share_board' },
    },
    failed: {
      type: 'json',
      description: 'Invitations that failed (email, reason)',
      condition: { field: 'operation', value: 'miro_share_board' },
    },
    items: {
      type: 'json',
      description: `Items (${ITEM_OUTPUT_FIELDS})`,
      condition: { field: 'operation', value: ['miro_list_items', 'miro_list_items_by_tag'] },
    },
    item: {
      type: 'json',
      description: `Item (${ITEM_OUTPUT_FIELDS})`,
      condition: {
        field: 'operation',
        value: [
          'miro_get_item',
          'miro_update_item_position',
          ...STICKY_NOTE_OPERATIONS,
          ...CARD_OPERATIONS,
          ...SHAPE_OPERATIONS,
          ...TEXT_OPERATIONS,
          ...FRAME_OPERATIONS,
          ...URL_ITEM_OPERATIONS,
        ],
      },
    },
    connectors: {
      type: 'json',
      description: `Connectors (${CONNECTOR_OUTPUT_FIELDS})`,
      condition: { field: 'operation', value: 'miro_list_connectors' },
    },
    connector: {
      type: 'json',
      description: `Connector (${CONNECTOR_OUTPUT_FIELDS})`,
      condition: {
        field: 'operation',
        value: ['miro_get_connector', 'miro_create_connector', 'miro_update_connector'],
      },
    },
    tags: {
      type: 'json',
      description: 'Tags (id, title, fillColor)',
      condition: { field: 'operation', value: ['miro_list_tags', 'miro_list_item_tags'] },
    },
    tag: {
      type: 'json',
      description: 'Tag (id, title, fillColor)',
      condition: {
        field: 'operation',
        value: ['miro_get_tag', 'miro_create_tag', 'miro_update_tag'],
      },
    },
    itemId: {
      type: 'string',
      description: 'ID of the item the tag was attached to or removed from',
      condition: { field: 'operation', value: ['miro_attach_tag', 'miro_remove_tag'] },
    },
    tagId: {
      type: 'string',
      description: 'ID of the attached or removed tag',
      condition: { field: 'operation', value: ['miro_attach_tag', 'miro_remove_tag'] },
    },
    deleted: {
      type: 'boolean',
      description: 'True when the delete or removal succeeded',
      condition: {
        field: 'operation',
        value: [
          'miro_delete_board',
          'miro_remove_board_member',
          'miro_delete_item',
          'miro_delete_connector',
          'miro_delete_tag',
        ],
      },
    },
    total: {
      type: 'number',
      description: 'Total number of results',
      condition: {
        field: 'operation',
        value: [...OFFSET_PAGED_OPERATIONS, ...CURSOR_PAGED_OPERATIONS],
      },
    },
    size: {
      type: 'number',
      description: 'Number of results in this page',
      condition: {
        field: 'operation',
        value: [...OFFSET_PAGED_OPERATIONS, ...CURSOR_PAGED_OPERATIONS],
      },
    },
    limit: {
      type: 'number',
      description: 'Page size used',
      condition: {
        field: 'operation',
        value: [...OFFSET_PAGED_OPERATIONS, ...CURSOR_PAGED_OPERATIONS],
      },
    },
    offset: {
      type: 'number',
      description: 'Offset of the first result',
      condition: { field: 'operation', value: OFFSET_PAGED_OPERATIONS },
    },
    cursor: {
      type: 'string',
      description: 'Cursor for the next page; empty when there are no more results',
      condition: { field: 'operation', value: CURSOR_PAGED_OPERATIONS },
    },
    type: {
      type: 'string',
      description: 'Token type',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
    scopes: {
      type: 'json',
      description: 'Scopes granted to the token',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
    team: {
      type: 'json',
      description: 'Team the app is installed in (id, name)',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
    organization: {
      type: 'json',
      description: 'Organization of the team (id, name)',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
    user: {
      type: 'json',
      description: 'User the token acts as (id, name)',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
    createdBy: {
      type: 'json',
      description: 'User who installed the app (id, name)',
      condition: { field: 'operation', value: 'miro_get_token_info' },
    },
  },
}

export const MiroBlockMeta = {
  tags: ['project-management', 'automation'],
  url: 'https://miro.com',
  templates: [
    {
      icon: MiroIcon,
      title: 'Miro retro board from template',
      prompt:
        'Build a scheduled workflow that runs at the end of each sprint, copies our Miro retrospective template board with the sprint name, invites the team by email as editors, and posts the board link to the team Slack channel.',
      modules: ['scheduled', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'collaboration'],
      alsoIntegrations: ['slack'],
      featured: true,
    },
    {
      icon: MiroIcon,
      title: 'Form responses to sticky notes',
      prompt:
        'Create a workflow triggered by each new Typeform response that turns the answer into a Miro sticky note on our research board, colored by the respondent’s segment and placed in that segment’s frame.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['research', 'automation'],
      alsoIntegrations: ['typeform'],
    },
    {
      icon: MiroIcon,
      title: 'Jira issues as Miro cards',
      prompt:
        'Build a workflow that lists the Jira issues in the current sprint and adds each one to a Miro planning board as a card with its title, description, due date, and a tag for its status, laid out in a grid.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['planning', 'sync'],
      alsoIntegrations: ['jira'],
    },
    {
      icon: MiroIcon,
      title: 'Cluster brainstorm sticky notes',
      prompt:
        'Create an agent that reads every sticky note on a Miro brainstorming board, groups the ideas into themes, creates a frame for each theme, moves each sticky note into its frame, and tags it with the theme.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['analysis', 'collaboration'],
    },
    {
      icon: MiroIcon,
      title: 'Meeting notes to a Miro board',
      prompt:
        'Build a workflow that takes the action items from a meeting transcript, creates a Miro card for each with an owner and due date, and connects each card to the decision it came from.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['meetings', 'automation'],
    },
    {
      icon: MiroIcon,
      title: 'Flowchart from a process description',
      prompt:
        'Create an agent that reads a written process description, adds a Miro flowchart shape for each step and decision, and draws connectors with Yes and No captions between them on a new board.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['diagrams', 'documentation'],
    },
    {
      icon: MiroIcon,
      title: 'Board inventory to a table',
      prompt:
        'Build a scheduled weekly workflow that lists the Miro boards in our team, records each board’s name, owner, last modified and last opened dates, and link in a table, and flags boards nobody has opened in 90 days.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'governance'],
    },
    {
      icon: MiroIcon,
      title: 'Customer feedback wall',
      prompt:
        'Create a workflow triggered by new Zendesk tickets tagged as feedback that summarizes each ticket into a Miro sticky note on the product feedback board and tags it with the product area.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['feedback', 'automation'],
      alsoIntegrations: ['zendesk'],
    },
  ],
  skills: [
    {
      name: 'add-ideas-as-sticky-notes',
      description: 'Add a list of ideas to a Miro board as sticky notes laid out in a grid.',
      content:
        '# Add Ideas as Sticky Notes\n\nPut a list of ideas on a Miro board.\n\n## Steps\n1. Split the input into one short idea per sticky note.\n2. For each idea, run Create Sticky Note on the board with the idea as its text, stepping X and Y so the notes form a grid (for example 250 pixels apart).\n3. Pick one sticky note color per theme when the ideas have themes.\n\n## Output\nThe IDs of the sticky notes created.',
    },
    {
      name: 'create-board-from-template',
      description: 'Copy a Miro template board for a new project and share it with the team.',
      content:
        '# Create Board From Template\n\nStart a project board from a template.\n\n## Steps\n1. Run Copy Board with the template board ID and the new board name.\n2. Run Share Board with the team emails and the editor role.\n3. Report the new board’s view link.\n\n## Output\nThe new board ID, its link, and any invitations that failed.',
    },
    {
      name: 'summarize-board',
      description: 'Read the sticky notes and cards on a Miro board and summarize them.',
      content:
        '# Summarize Board\n\nSummarize what is on a Miro board.\n\n## Steps\n1. Run List Items with type sticky_note, passing the cursor until it is empty, then again with type card.\n2. Read each item’s data for its text, title, and description.\n3. Group the items into themes and count how many fall in each.\n\n## Output\nA summary of the themes, with the most common ideas and any cards with due dates.',
    },
    {
      name: 'cluster-sticky-notes-into-frames',
      description: 'Group a board’s sticky notes into themed frames and tag them.',
      content:
        '# Cluster Sticky Notes Into Frames\n\nAffinity-map the sticky notes on a board.\n\n## Steps\n1. Run List Items with type sticky_note to read every note.\n2. Decide the themes, then run Create Frame for each theme and Create Tag for each theme name.\n3. For each note, run Move Item with the theme frame as its frame ID, then Attach Tag with the theme tag.\n\n## Output\nThe frames created and how many notes went into each.',
    },
    {
      name: 'draw-process-flowchart',
      description: 'Draw a flowchart of a process on a Miro board with shapes and connectors.',
      content:
        '# Draw Process Flowchart\n\nTurn a process description into a Miro flowchart.\n\n## Steps\n1. List the steps and decisions in order.\n2. Run Create Shape for each one: flow_chart_terminator for start and end, flow_chart_process for steps, and flow_chart_decision for decisions, placing them top to bottom.\n3. Run Create Connector between consecutive shapes, with Yes or No captions on decision branches.\n\n## Output\nThe shape and connector IDs, and the board link.',
    },
    {
      name: 'tag-board-items',
      description: 'Find the sticky notes and cards that carry a Miro tag, or tag new ones.',
      content:
        '# Tag Board Items\n\nUse Miro tags to sort board items.\n\n## Steps\n1. Run List Tags to find the tag, or Create Tag when it does not exist.\n2. Run Attach Tag on each sticky note or card that matches; an item holds up to 8 tags.\n3. Run List Items by Tag to confirm which items now carry it.\n\n## Output\nThe tag ID and the items that carry it.',
    },
  ],
} as const satisfies BlockMeta
