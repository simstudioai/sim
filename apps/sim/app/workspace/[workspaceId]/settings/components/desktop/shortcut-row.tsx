'use client'

import { ChipDropdown } from '@sim/emcn'
import { isMacPlatform } from '@/lib/core/utils/platform'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'

const OFF = 'off'

/** A Mac's own symbol for each modifier, in the order a Mac writes them. */
const MAC_MODIFIERS = [
  ['Control', '⌃'],
  ['Alt', '⌥'],
  ['Shift', '⇧'],
  ['CommandOrControl', '⌘'],
  ['Command', '⌘'],
] as const

/** An Electron accelerator as this computer's keyboard shows it. */
function shortcutLabel(shortcut: string): string {
  if (!isMacPlatform()) return shortcut.replace('CommandOrControl', 'Ctrl')
  const parts = shortcut.split('+')
  const key = parts.at(-1) ?? ''
  const modifiers = MAC_MODIFIERS.filter(([name]) => parts.includes(name)).map(
    ([, symbol]) => symbol
  )
  return `${modifiers.join('')}${key.length > 1 ? ' ' : ''}${key}`
}

interface ShortcutRowProps<Shortcut extends string> {
  label: string
  description: string
  value: Shortcut | null
  options: readonly Shortcut[]
  /** False when another app already holds the shortcut. */
  available?: boolean
  disabled?: boolean
  onChange: (value: Shortcut | null) => void
}

/** Picks a desktop-wide shortcut, or turns it off. */
export function ShortcutRow<Shortcut extends string>({
  label,
  description,
  value,
  options,
  available = true,
  disabled,
  onChange,
}: ShortcutRowProps<Shortcut>) {
  return (
    <SettingsRow
      label={label}
      description={value && !available ? 'Another app is using this shortcut' : description}
    >
      <div className='w-45'>
        <ChipDropdown
          aria-label={`${label}: ${value ? shortcutLabel(value) : 'Off'}`}
          align='start'
          fullWidth
          value={value ?? OFF}
          onChange={(next) => onChange(options.find((option) => option === next) ?? null)}
          disabled={disabled}
          options={[
            { label: 'Off', value: OFF },
            ...options.map((option) => ({ label: shortcutLabel(option), value: option })),
          ]}
        />
      </div>
    </SettingsRow>
  )
}
