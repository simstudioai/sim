'use client'

import {
  Chip,
  chipContentIconClass,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { Brain, ChevronDown } from '@sim/emcn/icons'
import {
  MOTHERSHIP_EFFORT_OPTIONS,
  MOTHERSHIP_SIMPLE_EFFORT_OPTIONS,
  type MothershipEffort,
  resolveMothershipEffort,
} from '@/lib/mothership/model-options'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import {
  useMothershipChatHistory,
  useSetMothershipChatEffort,
} from '@/hooks/queries/mothership-chats'
import { useMothershipEffortStore } from '@/stores/mothership-effort/store'

interface EffortSelectorProps {
  plan?: boolean
}

/**
 * A composer toolbar under 320px shows the trigger as a square brain glyph: its label and chevron
 * (every child after the glyph) drop out, and the `aria-label` still names the level.
 */
const NARROW_TOOLBAR_GLYPH_FACE =
  '@max-[320px]/input-toolbar:w-[var(--chip-height,30px)] @max-[320px]/input-toolbar:justify-center @max-[320px]/input-toolbar:gap-0 @max-[320px]/input-toolbar:px-0 @max-[320px]/input-toolbar:*:not-first:hidden'

/**
 * Reasoning effort for Build and Plan chat composers: a picker trigger showing the current level,
 * or only a glyph in a narrow composer.
 */
export function EffortSelector({ plan = false }: EffortSelectorProps) {
  const { chatId } = useChatSurface()
  const { data: chatHistory } = useMothershipChatHistory(chatId)
  const chatPick = useMothershipEffortStore((state) =>
    chatId ? state.chatEfforts[chatId]?.effort : undefined
  )
  const newChatEffort = useMothershipEffortStore((state) => state.newChatEffort)
  const setNewChatEffort = useMothershipEffortStore((state) => state.setNewChatEffort)
  const { mutate: saveChatEffort } = useSetMothershipChatEffort(chatId)
  const effortChoice = chatId ? (chatPick ?? chatHistory?.effort) : newChatEffort
  const effort = resolveMothershipEffort(effortChoice, plan)
  const options = plan ? MOTHERSHIP_EFFORT_OPTIONS : MOTHERSHIP_SIMPLE_EFFORT_OPTIONS
  const setEffort = (choice: MothershipEffort) => {
    if (chatId) saveChatEffort(choice)
    else setNewChatEffort(choice)
  }

  const effortLabel = options.find((option) => option.value === effort)?.label ?? effort

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip
          shape='round'
          leftAdornment={
            <Brain
              className={cn(chipContentIconClass, 'hidden @max-[320px]/input-toolbar:block')}
            />
          }
          rightIcon={ChevronDown}
          aria-label={`${effortLabel} reasoning effort`}
          className={NARROW_TOOLBAR_GLYPH_FACE}
        >
          {effortLabel}
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent side='top' align='start' width='menu'>
        <DropdownMenuRadioGroup
          aria-label='Reasoning effort'
          value={effort}
          onValueChange={(value) => {
            const choice = options.find((option) => option.value === value)
            if (choice) setEffort(choice.value)
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
