'use client'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
} from '@sim/emcn'
import { Brain } from '@sim/emcn/icons'
import {
  MOTHERSHIP_EFFORT_OPTIONS,
  MOTHERSHIP_SIMPLE_EFFORT_OPTIONS,
  type MothershipEffort,
  resolveMothershipModelSettings,
} from '@/lib/mothership/model-options'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { ModelSettingTrigger } from '@/app/workspace/[workspaceId]/home/components/user-input/components/model-setting-trigger'
import {
  useMothershipChatHistory,
  useSetMothershipChatEffort,
} from '@/hooks/queries/mothership-chats'
import { useMothershipEffortStore } from '@/stores/mothership-effort/store'

interface ModelSelectorProps {
  plan?: boolean
}

/** Reasoning effort for Build and Plan chat composers. */
export function ModelSelector({ plan = false }: ModelSelectorProps) {
  const { chatId } = useChatSurface()
  const { data: chatHistory } = useMothershipChatHistory(chatId)
  const chatPick = useMothershipEffortStore((state) =>
    chatId ? state.chatEfforts[chatId]?.effort : undefined
  )
  const newChatEffort = useMothershipEffortStore((state) => state.newChatEffort)
  const setNewChatEffort = useMothershipEffortStore((state) => state.setNewChatEffort)
  const { mutate: saveChatEffort } = useSetMothershipChatEffort(chatId)
  const effortChoice = chatId ? (chatPick ?? chatHistory?.effort) : newChatEffort
  const { effort } = resolveMothershipModelSettings(effortChoice ?? undefined, plan)
  const options = plan ? MOTHERSHIP_EFFORT_OPTIONS : MOTHERSHIP_SIMPLE_EFFORT_OPTIONS
  const setEffort = (choice: MothershipEffort) => {
    if (chatId) saveChatEffort(choice)
    else setNewChatEffort(choice)
  }

  const effortLabel = options.find((option) => option.value === effort)?.label ?? effort

  return (
    <DropdownMenu>
      <ModelSettingTrigger label='Reasoning effort' valueLabel={effortLabel} icon={Brain} />
      <DropdownMenuContent side='top' align='start'>
        <DropdownMenuRadioGroup aria-label='Reasoning effort'>
          {options.map((option) => (
            <DropdownMenuItem
              key={option.value}
              role='menuitemradio'
              aria-checked={effort === option.value}
              onSelect={() => setEffort(option.value)}
            >
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
