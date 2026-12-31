import { z } from 'zod'
import { RawFileInputArraySchema } from '@/lib/uploads/utils/file-schemas'

const MAX_TEAMS_MESSAGE_FILES = 25

const messageFilesSchema = RawFileInputArraySchema.max(
  MAX_TEAMS_MESSAGE_FILES,
  `At most ${MAX_TEAMS_MESSAGE_FILES} files can be attached to one Teams message`
)

export const microsoftTeamsWriteChatInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  chatId: z.string().min(1, 'Chat ID is required'),
  content: z.string().min(1, 'Message content is required'),
  files: messageFilesSchema.optional().nullable(),
  contentType: z.enum(['text', 'html']).optional().nullable(),
})

export const microsoftTeamsWriteChannelInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  teamId: z.string().min(1, 'Team ID is required'),
  channelId: z.string().min(1, 'Channel ID is required'),
  content: z.string().min(1, 'Message content is required'),
  files: messageFilesSchema.optional().nullable(),
  contentType: z.enum(['text', 'html']).optional().nullable(),
})

export type MicrosoftTeamsWriteChatInput = z.infer<typeof microsoftTeamsWriteChatInputSchema>
export type MicrosoftTeamsWriteChannelInput = z.infer<typeof microsoftTeamsWriteChannelInputSchema>

export const microsoftTeamsCreateChatInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  chatType: z.enum(['oneOnOne', 'group']),
  members: z.string().min(1, 'At least one member is required'),
  topic: z.string().optional().nullable(),
})

export const microsoftTeamsCreateChannelInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  teamId: z.string().min(1, 'Team ID is required'),
  displayName: z
    .string()
    .trim()
    .min(1, 'Channel name is required')
    .max(50, 'Channel name must be 50 characters or fewer'),
  description: z.string().optional().nullable(),
  membershipType: z.enum(['standard', 'private']).optional().nullable(),
})

export type MicrosoftTeamsCreateChatInput = z.infer<typeof microsoftTeamsCreateChatInputSchema>
export type MicrosoftTeamsCreateChannelInput = z.infer<
  typeof microsoftTeamsCreateChannelInputSchema
>
