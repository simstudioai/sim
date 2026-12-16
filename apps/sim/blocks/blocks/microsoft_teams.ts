import { MicrosoftTeamsIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, normalizeFileInput } from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * Canonical basic/advanced pairs for the card sentences below. Listing both
 * members is what keeps a sentence working for an advanced-mode user, who has
 * only the manual id filled.
 */
const TEAM_FIELD = ['teamSelector', 'manualTeamId'] as const
const CHAT_FIELD = ['chatSelector', 'manualChatId'] as const
const CHANNEL_FIELD = ['channelSelector', 'manualChannelId'] as const
const ATTACHMENT_FIELD = ['attachmentFiles', 'fileReferences'] as const

/** Operations that address a message in either a chat or a channel, so neither id set is required. */
const MESSAGE_LOOKUP_OPERATIONS = ['get_message', 'set_reaction', 'unset_reaction'] as const
const TEAM_REQUIRED_OPERATIONS = [
  'read_channel',
  'write_channel',
  'update_channel_message',
  'delete_channel_message',
  'reply_to_message',
  'list_team_members',
  'list_channel_members',
  'list_channels',
  'create_channel',
  'update_channel',
  'list_replies',
] as const
const CHAT_REQUIRED_OPERATIONS = [
  'read_chat',
  'write_chat',
  'update_chat_message',
  'delete_chat_message',
  'list_chat_members',
  'add_chat_member',
] as const
const CHANNEL_REQUIRED_OPERATIONS = [
  'read_channel',
  'write_channel',
  'update_channel_message',
  'delete_channel_message',
  'reply_to_message',
  'list_channel_members',
  'update_channel',
  'list_replies',
] as const

export const MicrosoftTeamsBlock: BlockConfig = {
  type: 'microsoft_teams',
  name: 'Microsoft Teams',
  description: 'Manage messages, chats, channels, reactions, and members in Teams',
  authMode: AuthMode.OAuth,
  longDescription:
    "Read, write, update, and delete chat and channel messages. Reply to messages, list a thread's replies, add reactions, and list teams, chats, channels, and their members. Create chats and channels, add people to group chats, and rename channels. Sending files needs a Teams connection made with OneDrive upload permission; reconnect Microsoft Teams if file messages fail. Use trigger mode for message notifications in a selected chat, or an @mention of the outgoing webhook in a channel. Chat subscriptions request creation and update notifications, but Sim deduplicates them by subscription and message ID within a seven-day window. Later edits may not start a separate run. To mention users in messages, wrap their name in `<at>` tags: `<at>userName</at>`",
  docsLink: 'https://docs.sim.ai/integrations/microsoft_teams',
  category: 'tools',
  integrationType: IntegrationType.Communication,
  triggerAllowed: true,
  bgColor: '#FFFFFF',
  icon: MicrosoftTeamsIcon,
  canvasPresentation: {
    defaultTitle: 'Microsoft Teams',
    /*
     * Per-trigger rather than a picker chip: the picker's own labels are
     * "Microsoft Teams Channel" and "Microsoft Teams Chat", so chipping one
     * reads "Runs on Microsoft Teams Channel" under a header already saying
     * Microsoft Teams. The two also watch different things — the channel
     * trigger is an outgoing webhook, which Teams only fires on an @mention and
     * scopes to the team that installed it, so it has no scope field to name;
     * the chat subscription watches one named conversation.
     */
    triggerSentences: {
      byTrigger: {
        microsoftteams_webhook: ['Run on an @mention in a channel'],
        microsoftteams_chat_subscription: [
          'Run on a new message',
          { text: 'in', field: 'triggerChatId', core: true },
        ],
      },
    },
    sentences: {
      byOperation: {
        read_chat: [{ text: 'Read messages from chat', field: CHAT_FIELD, core: true }],
        write_chat: [
          { text: 'Post', field: 'content', core: true },
          { text: 'to chat', field: CHAT_FIELD, core: true },
          { text: ', attaching', field: ATTACHMENT_FIELD },
        ],
        update_chat_message: [
          { text: 'Update chat message', field: 'messageId', core: true },
          { text: 'in', field: CHAT_FIELD },
          { text: ', to read', field: 'content' },
        ],
        delete_chat_message: [
          { text: 'Delete chat message', field: 'messageId', core: true },
          { text: 'from', field: CHAT_FIELD },
        ],
        read_channel: [
          { text: 'Read messages from channel', field: CHANNEL_FIELD, core: true },
          { text: 'in team', field: TEAM_FIELD },
        ],
        write_channel: [
          { text: 'Post', field: 'content', core: true },
          { text: 'to channel', field: CHANNEL_FIELD, core: true },
          { text: 'in team', field: TEAM_FIELD },
        ],
        update_channel_message: [
          { text: 'Update channel message', field: 'messageId', core: true },
          { text: 'in', field: CHANNEL_FIELD },
          { text: ', to read', field: 'content' },
        ],
        delete_channel_message: [
          { text: 'Delete channel message', field: 'messageId', core: true },
          { text: 'from', field: CHANNEL_FIELD },
        ],
        reply_to_message: [
          { text: 'Reply to message', field: 'messageId', core: true },
          { text: 'in channel', field: CHANNEL_FIELD },
          { text: ', with', field: 'content' },
        ],
        get_message: [{ text: 'Fetch message', field: 'messageId', core: true }],
        set_reaction: [
          { text: 'React with', field: 'reactionType', core: true },
          { text: 'to message', field: 'messageId' },
        ],
        unset_reaction: [
          { text: 'Remove reaction', field: 'reactionType', core: true },
          { text: 'from message', field: 'messageId' },
        ],
        list_team_members: [{ text: 'List members of team', field: TEAM_FIELD, core: true }],
        list_channel_members: [
          { text: 'List members of channel', field: CHANNEL_FIELD, core: true },
          { text: 'in team', field: TEAM_FIELD },
        ],
        list_chat_members: [{ text: 'List members of chat', field: CHAT_FIELD, core: true }],
        list_teams: ['List teams the signed-in user has joined'],
        list_chats: ['List chats for the signed-in user'],
        list_channels: [{ text: 'List channels in team', field: TEAM_FIELD, core: true }],
        create_chat: [{ text: 'Start a chat with', field: 'members', core: true }],
        add_chat_member: [
          { text: 'Add', field: 'userId', core: true },
          { text: 'to chat', field: CHAT_FIELD, core: true },
        ],
        create_channel: [
          { text: 'Create channel', field: 'displayName', core: true },
          { text: 'in team', field: TEAM_FIELD },
        ],
        update_channel: [
          { text: 'Update channel', field: CHANNEL_FIELD, core: true },
          { text: 'in team', field: TEAM_FIELD },
        ],
        list_replies: [
          { text: 'List replies to message', field: 'messageId', core: true },
          { text: 'in channel', field: CHANNEL_FIELD },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Chat Messages', id: 'read_chat' },
        { label: 'Write Chat Message', id: 'write_chat' },
        { label: 'Update Chat Message', id: 'update_chat_message' },
        { label: 'Delete Chat Message', id: 'delete_chat_message' },
        { label: 'Read Channel Messages', id: 'read_channel' },
        { label: 'Write Channel Message', id: 'write_channel' },
        { label: 'Update Channel Message', id: 'update_channel_message' },
        { label: 'Delete Channel Message', id: 'delete_channel_message' },
        { label: 'Reply to Channel Message', id: 'reply_to_message' },
        { label: 'Get Message', id: 'get_message' },
        { label: 'Add Reaction', id: 'set_reaction' },
        { label: 'Remove Reaction', id: 'unset_reaction' },
        { label: 'List Team Members', id: 'list_team_members' },
        { label: 'List Channel Members', id: 'list_channel_members' },
        { label: 'List Chat Members', id: 'list_chat_members' },
        { label: 'List Teams', id: 'list_teams' },
        { label: 'List Chats', id: 'list_chats' },
        { label: 'List Channels', id: 'list_channels' },
        { label: 'Create Chat', id: 'create_chat' },
        { label: 'Add Chat Member', id: 'add_chat_member' },
        { label: 'Create Channel', id: 'create_channel' },
        { label: 'Update Channel', id: 'update_channel' },
        { label: 'List Message Replies', id: 'list_replies' },
      ],
      value: () => 'read_chat',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'microsoft-teams',
      requiredScopes: getDefaultToolScopesForProvider('microsoft-teams'),
      placeholder: 'Select Microsoft account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'teamSelector',
      title: 'Select Team',
      type: 'file-selector',
      canonicalParamId: 'teamId',
      serviceId: 'microsoft-teams',
      selectorKey: 'microsoft.teams',
      requiredScopes: [],
      placeholder: 'Select a team',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'read_channel',
          'write_channel',
          'update_channel_message',
          'delete_channel_message',
          'reply_to_message',
          'list_team_members',
          'list_channel_members',
          'list_channels',
          'create_channel',
          'update_channel',
          'list_replies',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...TEAM_REQUIRED_OPERATIONS] },
    },
    {
      id: 'manualTeamId',
      title: 'Team ID',
      type: 'short-input',
      canonicalParamId: 'teamId',
      placeholder: 'Enter team ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'read_channel',
          'write_channel',
          'update_channel_message',
          'delete_channel_message',
          'reply_to_message',
          'list_team_members',
          'list_channel_members',
          'list_channels',
          'create_channel',
          'update_channel',
          'list_replies',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...TEAM_REQUIRED_OPERATIONS] },
    },
    {
      id: 'chatSelector',
      title: 'Select Chat',
      type: 'file-selector',
      canonicalParamId: 'chatId',
      serviceId: 'microsoft-teams',
      selectorKey: 'microsoft.chats',
      requiredScopes: [],
      placeholder: 'Select a chat',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'read_chat',
          'write_chat',
          'update_chat_message',
          'delete_chat_message',
          'list_chat_members',
          'add_chat_member',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...CHAT_REQUIRED_OPERATIONS] },
    },
    {
      id: 'manualChatId',
      title: 'Chat ID',
      type: 'short-input',
      canonicalParamId: 'chatId',
      placeholder: 'Enter chat ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'read_chat',
          'write_chat',
          'update_chat_message',
          'delete_chat_message',
          'list_chat_members',
          'add_chat_member',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...CHAT_REQUIRED_OPERATIONS] },
    },
    {
      id: 'channelSelector',
      title: 'Select Channel',
      type: 'file-selector',
      canonicalParamId: 'channelId',
      serviceId: 'microsoft-teams',
      selectorKey: 'microsoft.channels',
      requiredScopes: [],
      placeholder: 'Select a channel',
      dependsOn: ['credential', 'teamSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'read_channel',
          'write_channel',
          'update_channel_message',
          'delete_channel_message',
          'reply_to_message',
          'list_channel_members',
          'update_channel',
          'list_replies',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...CHANNEL_REQUIRED_OPERATIONS] },
    },
    {
      id: 'manualChannelId',
      title: 'Channel ID',
      type: 'short-input',
      canonicalParamId: 'channelId',
      placeholder: 'Enter channel ID',
      dependsOn: ['credential', 'teamId'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'read_channel',
          'write_channel',
          'update_channel_message',
          'delete_channel_message',
          'reply_to_message',
          'list_channel_members',
          'update_channel',
          'list_replies',
          ...MESSAGE_LOOKUP_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: [...CHANNEL_REQUIRED_OPERATIONS] },
    },
    {
      id: 'messageId',
      title: 'Message ID',
      type: 'short-input',
      placeholder: 'Enter message ID',
      condition: {
        field: 'operation',
        value: [
          'update_chat_message',
          'delete_chat_message',
          'update_channel_message',
          'delete_channel_message',
          'reply_to_message',
          'get_message',
          'set_reaction',
          'unset_reaction',
          'list_replies',
        ],
      },
      required: true,
    },
    {
      id: 'content',
      title: 'Message',
      type: 'long-input',
      placeholder: 'Enter message content',
      condition: {
        field: 'operation',
        value: [
          'write_chat',
          'write_channel',
          'update_chat_message',
          'update_channel_message',
          'reply_to_message',
        ],
      },
      required: true,
    },
    {
      id: 'reactionType',
      title: 'Reaction',
      type: 'short-input',
      placeholder: 'Enter emoji (e.g., ❤️, 👍, 😊)',
      condition: {
        field: 'operation',
        value: ['set_reaction', 'unset_reaction'],
      },
      required: true,
    },
    {
      id: 'contentType',
      title: 'Message Format',
      type: 'dropdown',
      options: [
        { label: 'Plain Text', id: 'text' },
        { label: 'HTML', id: 'html' },
      ],
      value: () => 'text',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'write_chat',
          'write_channel',
          'update_chat_message',
          'update_channel_message',
          'reply_to_message',
        ],
      },
    },
    {
      id: 'includeAttachments',
      title: 'Include Attachments',
      type: 'switch',
      condition: { field: 'operation', value: ['read_chat', 'read_channel'] },
    },
    {
      id: 'includeReplies',
      title: 'Include Thread Replies',
      type: 'switch',
      condition: { field: 'operation', value: 'read_channel' },
    },
    {
      id: 'top',
      title: 'Page Size',
      type: 'short-input',
      placeholder: '50 (max 50)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['read_chat', 'read_channel', 'list_chats', 'list_replies'],
      },
    },
    {
      id: 'pageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'nextPageToken from a previous run',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['read_chat', 'read_channel', 'list_chats', 'list_replies'],
      },
    },
    {
      id: 'chatType',
      title: 'Chat Type',
      type: 'dropdown',
      options: [
        { label: 'Group', id: 'group' },
        { label: 'One-on-one', id: 'oneOnOne' },
      ],
      value: () => 'group',
      condition: { field: 'operation', value: 'create_chat' },
    },
    {
      id: 'members',
      title: 'Members',
      type: 'short-input',
      placeholder: 'User IDs or emails, comma-separated (you are added automatically)',
      condition: { field: 'operation', value: 'create_chat' },
      required: true,
    },
    {
      id: 'topic',
      title: 'Chat Title',
      type: 'short-input',
      placeholder: 'Optional title for a group chat',
      condition: {
        field: 'operation',
        value: 'create_chat',
        and: { field: 'chatType', value: 'group' },
      },
    },
    {
      id: 'userId',
      title: 'User',
      type: 'short-input',
      placeholder: 'User ID or email of the user to add',
      condition: { field: 'operation', value: 'add_chat_member' },
      required: true,
    },
    {
      id: 'shareHistory',
      title: 'Share Chat History',
      type: 'switch',
      condition: { field: 'operation', value: 'add_chat_member' },
    },
    {
      id: 'displayName',
      title: 'Channel Name',
      type: 'short-input',
      placeholder: 'Up to 50 characters',
      condition: { field: 'operation', value: ['create_channel', 'update_channel'] },
      required: { field: 'operation', value: 'create_channel' },
    },
    {
      id: 'description',
      title: 'Channel Description',
      type: 'long-input',
      placeholder: 'Optional description',
      condition: { field: 'operation', value: ['create_channel', 'update_channel'] },
    },
    {
      id: 'membershipType',
      title: 'Channel Type',
      type: 'dropdown',
      options: [
        { label: 'Standard', id: 'standard' },
        { label: 'Private', id: 'private' },
      ],
      value: () => 'standard',
      condition: { field: 'operation', value: 'create_channel' },
    },
    // File upload (basic mode)
    {
      id: 'attachmentFiles',
      title: 'Attachments',
      type: 'file-upload',
      canonicalParamId: 'files',
      placeholder: 'Upload files to attach',
      condition: { field: 'operation', value: ['write_chat', 'write_channel'] },
      mode: 'basic',
      multiple: true,
      required: false,
    },
    // Variable reference (advanced mode)
    {
      id: 'fileReferences',
      title: 'File Attachments',
      type: 'short-input',
      canonicalParamId: 'files',
      placeholder: 'Reference files from previous blocks',
      condition: { field: 'operation', value: ['write_chat', 'write_channel'] },
      mode: 'advanced',
      required: false,
    },
    ...getTrigger('microsoftteams_webhook').subBlocks,
    ...getTrigger('microsoftteams_chat_subscription').subBlocks,
  ],
  tools: {
    access: [
      'microsoft_teams_read_chat',
      'microsoft_teams_write_chat',
      'microsoft_teams_read_channel',
      'microsoft_teams_write_channel',
      'microsoft_teams_update_chat_message',
      'microsoft_teams_update_channel_message',
      'microsoft_teams_delete_chat_message',
      'microsoft_teams_delete_channel_message',
      'microsoft_teams_reply_to_message',
      'microsoft_teams_get_message',
      'microsoft_teams_set_reaction',
      'microsoft_teams_unset_reaction',
      'microsoft_teams_list_team_members',
      'microsoft_teams_list_channel_members',
      'microsoft_teams_list_chat_members',
      'microsoft_teams_list_teams',
      'microsoft_teams_list_chats',
      'microsoft_teams_list_channels',
      'microsoft_teams_create_chat',
      'microsoft_teams_add_chat_member',
      'microsoft_teams_create_channel',
      'microsoft_teams_update_channel',
      'microsoft_teams_list_replies',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read_chat':
            return 'microsoft_teams_read_chat'
          case 'write_chat':
            return 'microsoft_teams_write_chat'
          case 'read_channel':
            return 'microsoft_teams_read_channel'
          case 'write_channel':
            return 'microsoft_teams_write_channel'
          case 'update_chat_message':
            return 'microsoft_teams_update_chat_message'
          case 'update_channel_message':
            return 'microsoft_teams_update_channel_message'
          case 'delete_chat_message':
            return 'microsoft_teams_delete_chat_message'
          case 'delete_channel_message':
            return 'microsoft_teams_delete_channel_message'
          case 'reply_to_message':
            return 'microsoft_teams_reply_to_message'
          case 'get_message':
            return 'microsoft_teams_get_message'
          case 'set_reaction':
            return 'microsoft_teams_set_reaction'
          case 'unset_reaction':
            return 'microsoft_teams_unset_reaction'
          case 'list_team_members':
            return 'microsoft_teams_list_team_members'
          case 'list_channel_members':
            return 'microsoft_teams_list_channel_members'
          case 'list_chat_members':
            return 'microsoft_teams_list_chat_members'
          case 'list_teams':
            return 'microsoft_teams_list_teams'
          case 'list_chats':
            return 'microsoft_teams_list_chats'
          case 'list_channels':
            return 'microsoft_teams_list_channels'
          case 'create_chat':
            return 'microsoft_teams_create_chat'
          case 'add_chat_member':
            return 'microsoft_teams_add_chat_member'
          case 'create_channel':
            return 'microsoft_teams_create_channel'
          case 'update_channel':
            return 'microsoft_teams_update_channel'
          case 'list_replies':
            return 'microsoft_teams_list_replies'
          default:
            return 'microsoft_teams_read_chat'
        }
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const {
          oauthCredential,
          teamId, // Canonical param from teamSelector (basic) or manualTeamId (advanced)
          chatId, // Canonical param from chatSelector (basic) or manualChatId (advanced)
          channelId, // Canonical param from channelSelector (basic) or manualChannelId (advanced)
          files, // Canonical param from attachmentFiles (basic) or fileReferences (advanced)
          messageId,
          reactionType,
          includeAttachments,
          ...rest
        } = params

        const effectiveTeamId = teamId ? String(teamId).trim() : ''
        const effectiveChatId = chatId ? String(chatId).trim() : ''
        const effectiveChannelId = channelId ? String(channelId).trim() : ''

        const baseParams: Record<string, any> = {
          ...rest,
          oauthCredential,
        }

        if ((operation === 'read_chat' || operation === 'read_channel') && includeAttachments) {
          baseParams.includeAttachments = true
        }

        // Add files if provided (canonical param from attachmentFiles or fileReferences)
        if (operation === 'write_chat' || operation === 'write_channel') {
          const normalizedFiles = normalizeFileInput(files)
          if (normalizedFiles) {
            baseParams.files = normalizedFiles
          }
        }

        // Add messageId if provided
        if (messageId) {
          baseParams.messageId = messageId
        }

        // Add reactionType if provided
        if (reactionType) {
          baseParams.reactionType = reactionType
        }

        // Chat operations
        if (
          operation === 'read_chat' ||
          operation === 'write_chat' ||
          operation === 'update_chat_message' ||
          operation === 'delete_chat_message'
        ) {
          return { ...baseParams, chatId: effectiveChatId }
        }

        // Channel operations
        if (
          operation === 'read_channel' ||
          operation === 'write_channel' ||
          operation === 'update_channel_message' ||
          operation === 'delete_channel_message' ||
          operation === 'reply_to_message'
        ) {
          return { ...baseParams, teamId: effectiveTeamId, channelId: effectiveChannelId }
        }

        // Team member operations
        if (operation === 'list_team_members') {
          return { ...baseParams, teamId: effectiveTeamId }
        }

        // Channel member, settings, and thread operations
        if (
          operation === 'list_channel_members' ||
          operation === 'update_channel' ||
          operation === 'list_replies'
        ) {
          return { ...baseParams, teamId: effectiveTeamId, channelId: effectiveChannelId }
        }

        // Chat member operations
        if (operation === 'list_chat_members' || operation === 'add_chat_member') {
          return { ...baseParams, chatId: effectiveChatId }
        }

        // List channels in a team, or create one
        if (operation === 'list_channels' || operation === 'create_channel') {
          return { ...baseParams, teamId: effectiveTeamId }
        }

        // List the user's teams / chats, or start a chat — no additional identifiers required
        if (
          operation === 'list_teams' ||
          operation === 'list_chats' ||
          operation === 'create_chat'
        ) {
          return baseParams
        }

        // Operations that work with either chat or channel (get_message, reactions)
        // These tools handle the routing internally based on what IDs are provided
        if (
          operation === 'get_message' ||
          operation === 'set_reaction' ||
          operation === 'unset_reaction'
        ) {
          if (effectiveChatId) {
            return { ...baseParams, chatId: effectiveChatId }
          }
          if (effectiveTeamId && effectiveChannelId) {
            return { ...baseParams, teamId: effectiveTeamId, channelId: effectiveChannelId }
          }
          throw new Error(
            'Either Chat ID or both Team ID and Channel ID are required for this operation.'
          )
        }

        return baseParams
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft Teams access token' },
    messageId: {
      type: 'string',
      description: 'Message identifier for update/delete/reply/reaction operations',
    },
    // Canonical params (used by params function)
    teamId: { type: 'string', description: 'Team identifier' },
    chatId: { type: 'string', description: 'Chat identifier' },
    channelId: { type: 'string', description: 'Channel identifier' },
    files: { type: 'array', description: 'Files to attach' },
    content: {
      type: 'string',
      description: 'Message content. Mention users with <at>userName</at>',
    },
    reactionType: { type: 'string', description: 'Emoji reaction (e.g., ❤️, 👍, 😊)' },
    includeAttachments: {
      type: 'boolean',
      description: 'Download and include message attachments',
    },
    contentType: { type: 'string', description: 'Message body format: text or html' },
    includeReplies: { type: 'boolean', description: 'Include thread replies (channel reads)' },
    top: { type: 'number', description: 'Page size (1-50)' },
    pageToken: { type: 'string', description: 'nextPageToken from a previous read or list' },
    chatType: { type: 'string', description: 'Chat type to create: oneOnOne or group' },
    members: {
      type: 'string',
      description: 'Comma-separated user IDs or user principal names of the chat members',
    },
    topic: { type: 'string', description: 'Group chat title' },
    userId: { type: 'string', description: 'User ID or user principal name to add to a chat' },
    shareHistory: {
      type: 'boolean',
      description: 'Let a new chat member see the history from before they joined',
    },
    displayName: { type: 'string', description: 'Channel name (up to 50 characters)' },
    description: { type: 'string', description: 'Channel description' },
    membershipType: { type: 'string', description: 'Channel type to create: standard or private' },
  },
  outputs: {
    content: { type: 'string', description: 'Formatted message content from chat/channel' },
    metadata: { type: 'json', description: 'Message metadata with full details' },
    messageCount: { type: 'number', description: 'Number of messages retrieved' },
    messages: { type: 'json', description: 'Array of message objects' },
    totalAttachments: { type: 'number', description: 'Total number of attachments' },
    attachmentTypes: { type: 'json', description: 'Array of attachment content types' },
    attachments: { type: 'file[]', description: 'Downloaded message attachments' },
    files: { type: 'file[]', description: 'Files attached to the message' },
    updatedContent: {
      type: 'boolean',
      description: 'Whether content was successfully updated/sent',
    },
    deleted: { type: 'boolean', description: 'Whether message was successfully deleted' },
    messageId: { type: 'string', description: 'ID of the created/sent/deleted message' },
    createdTime: { type: 'string', description: 'Timestamp when message was created' },
    url: { type: 'string', description: 'Web URL to the message' },
    sender: { type: 'string', description: 'Message sender display name' },
    messageTimestamp: { type: 'string', description: 'Individual message timestamp' },
    messageType: {
      type: 'string',
      description: 'Type of message (message, systemEventMessage, etc.)',
    },
    reactionType: { type: 'string', description: 'Emoji reaction that was added/removed' },
    success: { type: 'boolean', description: 'Whether the operation was successful' },
    members: { type: 'json', description: 'Array of team/channel/chat member objects' },
    memberCount: { type: 'number', description: 'Total number of members' },
    teams: { type: 'json', description: 'Array of teams the user is a member of' },
    teamCount: { type: 'number', description: 'Total number of teams' },
    chats: { type: 'json', description: 'Array of chats the user is part of' },
    chatCount: { type: 'number', description: 'Total number of chats' },
    channels: { type: 'json', description: 'Array of channels in the team' },
    channelCount: { type: 'number', description: 'Total number of channels' },
    hasMore: {
      type: 'boolean',
      description: 'Whether Graph indicated additional pages beyond this response',
    },
    nextPageToken: {
      type: 'string',
      description: 'Pass as Page Token to fetch the next page; null on the last page',
    },
    chatId: { type: 'string', description: 'Chat ID that was read, written, or created' },
    chatType: { type: 'string', description: 'Type of the created chat: oneOnOne or group' },
    membershipId: { type: 'string', description: 'ID of the new chat membership' },
    userId: { type: 'string', description: 'User added to the chat' },
    displayName: { type: 'string', description: 'Name of the created channel' },
    description: { type: 'string', description: 'Description of the created channel' },
    membershipType: { type: 'string', description: 'Type of the created channel' },
    updated: { type: 'boolean', description: 'Whether the channel was updated' },
    replies: { type: 'json', description: 'Replies in a channel message thread' },
    replyCount: { type: 'number', description: 'Number of replies returned' },
    teamId: { type: 'string', description: 'Team ID that was read or written' },
    attachmentCount: { type: 'number', description: 'Total number of attachments found' },
    replyToId: { type: 'string', description: 'Parent message ID (channel replies)' },
    from: {
      type: 'json',
      description:
        'Get Message sender identity set: user, application (bot), or device, each with id and displayName',
    },
    senderId: { type: 'string', description: 'Get Message sender user or application ID' },
    senderType: {
      type: 'string',
      description: 'Get Message sender kind: user, application, device',
    },
    subject: { type: 'string', description: 'Get Message subject' },
    summary: { type: 'string', description: 'Get Message summary (channel messages)' },
    importance: { type: 'string', description: 'Get Message importance: normal, high, urgent' },
    webUrl: {
      type: 'string',
      description: 'Link in Teams to the fetched message, or to the created chat or channel',
    },
    contentType: { type: 'string', description: 'Get Message body type: text or html' },
    lastModifiedDateTime: {
      type: 'string',
      description: 'Get Message last change time (including reactions)',
    },
    lastEditedDateTime: { type: 'string', description: 'Get Message last edit time' },
    deletedDateTime: { type: 'string', description: 'Get Message deletion time' },
    mentions: {
      type: 'json',
      description: 'Get Message mentions: id, mentionText, mentioned (user/application/...)',
    },
    reactions: {
      type: 'json',
      description:
        'Get Message reactions: reactionType, displayName, createdDateTime, userId, userDisplayName',
    },
    type: { type: 'string', description: 'Type of Teams message' },
    id: { type: 'string', description: 'Unique message identifier' },
    timestamp: { type: 'string', description: 'Message timestamp' },
    localTimestamp: { type: 'string', description: 'Local timestamp of the message' },
    serviceUrl: { type: 'string', description: 'Microsoft Teams service URL' },
    channelId: { type: 'string', description: 'Teams channel ID where the event occurred' },
    from_id: { type: 'string', description: 'User ID who sent the message' },
    from_name: { type: 'string', description: 'Username who sent the message' },
    conversation_id: { type: 'string', description: 'Conversation/thread ID' },
    text: { type: 'string', description: 'Message text content' },
  },
  triggers: {
    enabled: true,
    available: ['microsoftteams_webhook', 'microsoftteams_chat_subscription'],
  },
}

export const MicrosoftTeamsBlockMeta = {
  tags: ['messaging', 'microsoft-365'],
  url: 'https://www.microsoft.com/microsoft-teams/group-chat-software',
  templates: [
    {
      icon: MicrosoftTeamsIcon,
      title: 'Microsoft Teams daily brief',
      prompt:
        'Build a scheduled workflow that pulls updates from your project tools — GitHub commits, Jira ticket status changes, and calendar events — and posts a formatted daily brief to your Microsoft Teams channel each morning.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting', 'enterprise'],
      alsoIntegrations: ['github', 'jira'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams incident war room',
      prompt:
        'Build a workflow triggered by a PagerDuty incident that creates a Microsoft Teams war-room channel, invites responders, posts the incident summary, and keeps the channel name in sync with incident state.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'enterprise'],
      alsoIntegrations: ['pagerduty'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams sales-deal channel',
      prompt:
        'Create a workflow that listens for new Salesforce opportunities above a threshold, creates a Microsoft Teams channel for the deal, invites the account team, and pins the opportunity link.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'enterprise'],
      alsoIntegrations: ['salesforce'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams approval router',
      prompt:
        'Build a workflow that posts approval requests with quick-action buttons in Microsoft Teams, captures the decision, writes it back to the source record, and notifies the requester.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'automation'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams weekly metrics digest',
      prompt:
        'Create a scheduled weekly workflow that aggregates key business metrics from Stripe and HubSpot, formats them into a polished Microsoft Teams adaptive card, and posts to the leadership channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'enterprise'],
      alsoIntegrations: ['stripe', 'hubspot'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams onboarding bot',
      prompt:
        'Build a Microsoft Teams bot that greets new hires when added to the org, walks them through onboarding tasks with progress checkboxes, and writes completion status to an HR table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
    },
    {
      icon: MicrosoftTeamsIcon,
      title: 'Teams ticket-bridge for Zendesk',
      prompt:
        'Create a workflow that mirrors high-priority Zendesk tickets into Microsoft Teams channels, keeps replies synced both ways, and closes the Teams thread when the ticket is resolved.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'enterprise'],
      alsoIntegrations: ['zendesk'],
    },
  ],
  skills: [
    {
      name: 'post-channel-announcement',
      description: 'Write a formatted message to a specific Microsoft Teams channel.',
      content:
        '# Post Channel Announcement\n\nSend an announcement or update to a Microsoft Teams channel.\n\n## Steps\n1. Identify the team and channel to post to, selecting the channel id.\n2. Compose the message body, using clear headings and bullets so it reads well in Teams.\n3. Run Write Channel Message with the channel id and the formatted content.\n4. If a thread already exists for the topic, use Reply to Channel Message instead to keep context together.\n\n## Output\nConfirm the posted message id and channel. Quote the first line of what was posted.',
    },
    {
      name: 'summarize-channel-activity',
      description:
        'Read recent Microsoft Teams channel messages and produce a concise digest of decisions and action items.',
      content:
        '# Summarize Channel Activity\n\nTurn a busy Microsoft Teams channel into a short readable digest.\n\n## Steps\n1. Run Read Channel Messages for the target channel.\n2. Group messages by topic or thread and drop noise such as greetings and reactions.\n3. Extract decisions made, open questions, and any explicit action items with owners.\n4. Optionally post the digest back to the channel as a new message.\n\n## Output\nThree short sections: Decisions, Open Questions, Action Items. Each item one line with the person responsible when known.',
    },
    {
      name: 'acknowledge-with-reaction',
      description: 'React to a specific Microsoft Teams message to acknowledge it.',
      content:
        '# Acknowledge with Reaction\n\nAdd or remove an emoji reaction on a Microsoft Teams message.\n\n## Steps\n1. Locate the message using Get Message or the known message id and channel/chat id.\n2. Run Add Reaction with the desired reactionType to acknowledge or signal status.\n3. Use Remove Reaction when the acknowledgment should be cleared.\n\n## Output\nConfirm the reaction applied and on which message. Keep the response to one line.',
    },
    {
      name: 'list-team-members',
      description: 'List the members of a Microsoft Teams team or channel for routing or auditing.',
      content:
        '# List Team Members\n\nRetrieve who belongs to a Microsoft Teams team or channel.\n\n## Steps\n1. Decide whether you need team-wide membership or a single channel and pick List Team Members or List Channel Members.\n2. Run the operation with the team id (and channel id when needed).\n3. Normalize the result into a clean roster of names and roles.\n\n## Output\nA roster list with display name and role. Note the total count at the top.',
    },
    {
      name: 'discover-teams-chats-channels',
      description:
        'Enumerate the teams, chats, and channels available to the connected Microsoft account before acting on them.',
      content:
        '# Discover Teams, Chats, and Channels\n\nResolve human-friendly names to the ids other Microsoft Teams operations need.\n\n## Steps\n1. Run List Teams to see every team the connected account belongs to, or List Chats to see active chats.\n2. If the target is a channel, run List Channels with the resolved team id to find the channel id.\n3. If the target is a chat, run List Chat Members to confirm the right people are present before writing to it.\n4. Feed the resolved team id, channel id, or chat id into the read/write/reply/reaction operations.\n\n## Output\nReturn the matched team, chat, or channel name alongside its id so subsequent steps can reference it.',
    },
  ],
} as const satisfies BlockMeta
