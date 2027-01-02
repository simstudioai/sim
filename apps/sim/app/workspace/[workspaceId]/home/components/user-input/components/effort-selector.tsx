'use client'

import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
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

/** Reasoning effort for Build and Plan chat composers: a picker trigger showing the current level. */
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
        <Chip shape='round' rightIcon={ChevronDown} aria-label={`${effortLabel} reasoning effort`}>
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
