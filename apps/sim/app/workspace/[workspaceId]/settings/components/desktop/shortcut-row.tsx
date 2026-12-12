'use client'

import { ChipSelect, Label } from '@sim/emcn'
import { isMacPlatform } from '@/lib/core/utils/platform'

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
  value,
  options,
  available = true,
  disabled,
  onChange,
}: ShortcutRowProps<Shortcut>) {
  return (
    <div className='flex items-center justify-between gap-4'>
      <div className='flex min-w-0 flex-col gap-1'>
        <Label>{label}</Label>
        {value && !available && (
          <p className='text-[var(--text-muted)] text-caption'>
            Another app is using this shortcut
          </p>
        )}
      </div>
      <div className='w-[240px] max-w-[55%] shrink-0 md:max-w-none'>
        <ChipSelect
          aria-label={label}
          align='start'
          fullWidth
          dropdownWidth='trigger'
          value={value ?? OFF}
          onChange={(next) => onChange(options.find((option) => option === next) ?? null)}
          disabled={disabled}
          options={[
            { label: 'Off', value: OFF },
            ...options.map((option) => ({ label: shortcutLabel(option), value: option })),
          ]}
        />
      </div>
    </div>
  )
}
