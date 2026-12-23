'use client'

import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
  OverflowText,
  Tooltip,
} from '@sim/emcn'
import { Brain } from '@sim/emcn/icons'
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
 * Reasoning effort for Build and Plan chat composers. In narrow composers the trigger shows an
 * icon in place of its label and stays one accessible control.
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
  const effort = resolveMothershipEffort(effortChoice ?? undefined, plan)
  const options = plan ? MOTHERSHIP_EFFORT_OPTIONS : MOTHERSHIP_SIMPLE_EFFORT_OPTIONS
  const setEffort = (choice: MothershipEffort) => {
    if (chatId) saveChatEffort(choice)
    else setNewChatEffort(choice)
  }

  const effortLabel = options.find((option) => option.value === effort)?.label ?? effort

  return (
    <DropdownMenu>
      <Tooltip.Root preferAbove>
        <Tooltip.Trigger asChild>
          <DropdownMenuTrigger asChild>
            <Chip
              shape='round'
              aria-label='Reasoning effort'
              aria-description={effortLabel}
              leftAdornment={
                <>
                  <Brain className='hidden size-[14px] text-[var(--text-icon)] @max-[320px]/input-toolbar:block' />
                  <span className='min-w-0 @max-[320px]/input-toolbar:hidden'>
                    <OverflowText
                      label={effortLabel}
                      className='text-sm text-[var(--text-icon)]'
                      focusTarget='nearest-interactive'
                    />
                  </span>
                </>
              }
            />
          </DropdownMenuTrigger>
        </Tooltip.Trigger>
        <Tooltip.Content>Reasoning effort: {effortLabel}</Tooltip.Content>
      </Tooltip.Root>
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
