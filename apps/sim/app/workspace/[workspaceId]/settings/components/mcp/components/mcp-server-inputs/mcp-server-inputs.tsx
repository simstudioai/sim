'use client'

import { useState } from 'react'
import { ChipInput, type ChipModalFieldAria, cn } from '@sim/emcn'
import {
  checkEnvVarTrigger,
  EnvVarDropdown,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/env-var-dropdown'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'

export interface McpHeaderEntry {
  key: string
  value: string
}

/** The Client ID field's hint, the same on the add form and a connection's detail. */
export const MCP_CLIENT_ID_HINT =
  "Only needed for servers that don't support automatic client registration"

const ENV_VAR_PATTERN = /\{\{[^{}]+\}\}/

function hasEnvVarInHostname(url: string): boolean {
  const globalPattern = new RegExp(ENV_VAR_PATTERN.source, 'g')
  if (url.trim().replace(globalPattern, '').trim() === '') return true
  const protocolEnd = url.indexOf('://')
  if (protocolEnd === -1) return ENV_VAR_PATTERN.test(url)
  const afterProtocol = url.substring(protocolEnd + 3)
  const authorityEnd = afterProtocol.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterProtocol : afterProtocol.substring(0, authorityEnd)
  return ENV_VAR_PATTERN.test(authority)
}

/** Whether the workspace's MCP domain policy lets a server live at `url` (`null` allows any). */
export function isMcpDomainAllowed(
  url: string | undefined,
  allowedDomains: string[] | null
): boolean {
  if (allowedDomains === null) return true
  if (!url) return false
  if (hasEnvVarInHostname(url)) return true
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    return allowedDomains.includes(hostname)
  } catch {
    return false
  }
}

/** The header rows as the record the API takes, skipping rows without a name. */
export function mcpHeadersToRecord(headers: McpHeaderEntry[]): Record<string, string> {
  const record: Record<string, string> = {}
  for (const header of headers) {
    if (header.key.trim()) {
      record[header.key] = header.value
    }
  }
  return record
}

/** Saved headers as editable rows, always ending in one empty row to type the next header into. */
export function mcpHeaderRows(
  headers: Record<string, string> | null | undefined
): McpHeaderEntry[] {
  const rows = Object.entries(headers ?? {}).map(([key, value]) => ({ key, value }))
  return [...rows, { key: '', value: '' }]
}

/**
 * Updates one header cell, adding an empty row when the last one is typed in and dropping any
 * other row left empty.
 */
function updateHeaderRows(
  headers: McpHeaderEntry[],
  index: number,
  field: 'key' | 'value',
  value: string
): McpHeaderEntry[] {
  const updated = headers.map((header, i) => (i === index ? { ...header, [field]: value } : header))
  const last = updated[updated.length - 1]
  if (index === updated.length - 1 && last && (last.key || last.value)) {
    updated.push({ key: '', value: '' })
  }
  const lastIndex = updated.length - 1
  return updated.filter((h, i) => i === lastIndex || h.key !== '' || h.value !== '')
}

interface McpEnvVarInputProps extends ChipModalFieldAria {
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  workspaceId: string
  availableEnvVars?: Set<string>
  disabled?: boolean
  /** Inserts a picked variable as its bare name (a header name), not as a `{{reference}}`. */
  bareName?: boolean
}

/**
 * A text input that highlights `{{VARIABLE}}` references and offers the workspace's variables
 * after `{{`. The text is drawn by an overlay that scrolls with the transparent input under it.
 */
export function McpEnvVarInput({
  placeholder,
  value,
  onChange,
  workspaceId,
  availableEnvVars,
  disabled,
  bareName = false,
  ...inputProps
}: McpEnvVarInputProps) {
  const [scrollLeft, setScrollLeft] = useState(0)
  const [envVarQuery, setEnvVarQuery] = useState<{
    searchTerm: string
    cursorPosition: number
  } | null>(null)

  const handleScroll = (e: { currentTarget: HTMLInputElement }) => {
    setScrollLeft(e.currentTarget.scrollLeft)
  }

  return (
    <div className='relative' data-chip-modal-enter-owner={envVarQuery ? '' : undefined}>
      <ChipInput
        {...inputProps}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const cursorPosition = e.target.selectionStart ?? 0
          const trigger = checkEnvVarTrigger(e.target.value, cursorPosition)
          setEnvVarQuery(trigger.show ? { searchTerm: trigger.searchTerm, cursorPosition } : null)
          onChange(e.target.value)
        }}
        onScroll={handleScroll}
        onInput={handleScroll}
        inputClassName='font-sans text-transparent caret-[var(--text-primary)]'
      />
      <div
        className={cn(
          'pointer-events-none absolute inset-0 flex items-center overflow-hidden px-2 py-1.5 font-sans text-sm',
          disabled && 'opacity-40'
        )}
      >
        <div className='whitespace-nowrap' style={{ transform: `translateX(-${scrollLeft}px)` }}>
          {formatDisplayText(value, { availableEnvVars })}
        </div>
      </div>
      {envVarQuery && (
        <EnvVarDropdown
          visible
          onSelect={(newValue) => {
            onChange(bareName ? newValue.replace(/[{}]/g, '') : newValue)
            setEnvVarQuery(null)
          }}
          searchTerm={envVarQuery.searchTerm}
          inputValue={value}
          cursorPosition={envVarQuery.cursorPosition}
          workspaceId={workspaceId}
          onClose={() => setEnvVarQuery(null)}
          className='w-full'
          maxHeight='200px'
          style={{ top: '100%', left: 0 }}
        />
      )}
    </div>
  )
}

interface McpHeadersInputProps {
  headers: McpHeaderEntry[]
  onChange: (headers: McpHeaderEntry[]) => void
  workspaceId: string
  availableEnvVars?: Set<string>
  disabled?: boolean
}

/** Name/value rows for an MCP server's request headers, with a fresh row always at the end. */
export function McpHeadersInput({
  headers,
  onChange,
  workspaceId,
  availableEnvVars,
  disabled,
}: McpHeadersInputProps) {
  return (
    <div className='flex max-h-80 flex-col gap-2 overflow-y-auto'>
      {headers.map((header, index) => (
        <div
          key={index}
          className='relative grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-x-3'
        >
          <McpEnvVarInput
            aria-label='Header name'
            placeholder='Authorization'
            value={header.key}
            onChange={(value) => onChange(updateHeaderRows(headers, index, 'key', value))}
            workspaceId={workspaceId}
            availableEnvVars={availableEnvVars}
            disabled={disabled}
            bareName
          />
          <McpEnvVarInput
            aria-label='Header value'
            placeholder='Bearer {{API_KEY}}'
            value={header.value}
            onChange={(value) => onChange(updateHeaderRows(headers, index, 'value', value))}
            workspaceId={workspaceId}
            availableEnvVars={availableEnvVars}
            disabled={disabled}
          />
        </div>
      ))}
    </div>
  )
}
