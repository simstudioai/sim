'use client'

import { type ReactNode, useId } from 'react'
import {
  Chip,
  ChipCopyInput,
  ChipDropdown,
  chipFieldSurfaceClass,
  Code,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Check, Duplicate } from '@sim/emcn/icons'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsRow } from '@/components/settings/settings-row'

interface ConnectClientOption<T extends string> {
  value: T
  label: string
}

/** What the chosen client needs: a settings file entry, or one value such as a command or URL. */
type ConnectClientConfig =
  | {
      kind: 'code'
      code: string
      language: 'json' | 'bash' | 'toml'
      /** Laid over the code's top right, such as an "Add to Cursor" link. */
      overlay?: ReactNode
    }
  | { kind: 'value'; title: string; value: string; copyLabel: string }

interface ConnectClientSectionProps<T extends string> {
  clients: readonly ConnectClientOption<T>[]
  value: T
  onChange: (value: T) => void
  /** The chosen client's configuration, or `null` when `children` connects it instead. */
  config: ConnectClientConfig | null
  /** Where the configuration goes, or what to replace in it. */
  hint?: ReactNode
  /** The chosen client's own step when it has no configuration to copy. */
  children?: ReactNode
}

interface CopyConfigurationProps {
  code: string
  descriptionId?: string
}

function CopyConfiguration({ code, descriptionId }: CopyConfigurationProps) {
  const { copied, copy } = useCopyToClipboard()
  return (
    <Chip
      variant='border-shadow'
      className='self-start'
      leftIcon={copied ? Check : Duplicate}
      onClick={() =>
        void copy(code).then((ok) => {
          if (!ok) toast.error("Couldn't copy configuration")
        })
      }
      aria-describedby={descriptionId}
    >
      {copied ? 'Copied' : 'Copy configuration'}
    </Chip>
  )
}

/**
 * The one "connect your client" block: pick the client in a settings row, then copy what it
 * needs, with the hint tied to the copy control. Published MCP servers and Search MCP both render
 * it; each passes its clients and builds the configuration.
 */
export function ConnectClientSection<T extends string>({
  clients,
  value,
  onChange,
  config,
  hint,
  children,
}: ConnectClientSectionProps<T>) {
  const fieldId = useId()
  const hintId = useId()
  const selected = clients.find((client) => client.value === value)
  const describedBy = hint ? hintId : undefined
  return (
    <>
      <SettingsRow label='MCP client'>
        <div className='w-45 shrink-0'>
          <ChipDropdown
            value={value}
            onChange={onChange}
            options={clients.map((client) => ({ value: client.value, label: client.label }))}
            aria-label={`MCP client: ${selected?.label ?? value}`}
            align='start'
            fullWidth
          />
        </div>
      </SettingsRow>
      {config && (
        <SettingsField
          label={config.kind === 'value' ? config.title : 'Configuration'}
          htmlFor={config.kind === 'value' ? fieldId : undefined}
          hint={hint && <span id={hintId}>{hint}</span>}
        >
          {config.kind === 'value' ? (
            <ChipCopyInput
              key={`${value}:${config.value}`}
              id={fieldId}
              value={config.value}
              copyLabel={config.copyLabel}
              aria-describedby={describedBy}
            />
          ) : (
            <>
              <div className='relative'>
                <Code.Viewer
                  code={config.code}
                  language={config.language}
                  density='compact'
                  wrapText
                  className={chipFieldSurfaceClass}
                />
                {config.overlay}
              </div>
              <CopyConfiguration
                key={`${value}:${config.code}`}
                code={config.code}
                descriptionId={describedBy}
              />
            </>
          )}
        </SettingsField>
      )}
      {children}
    </>
  )
}
