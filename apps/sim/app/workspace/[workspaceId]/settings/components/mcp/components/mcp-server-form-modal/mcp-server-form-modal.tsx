'use client'

import { useState } from 'react'
import {
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  type ChipModalFooterAction,
  ChipModalHeader,
  SecretInput,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { AutofillDecoy } from '@/components/ui'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { McpAuthType, McpTransport } from '@/lib/mcp/types'
import {
  isMcpDomainAllowed,
  MCP_CLIENT_ID_HINT,
  McpEnvVarInput,
  type McpHeaderEntry,
  mcpHeaderRows,
  McpHeadersInput,
  mcpHeadersToRecord,
} from '@/app/workspace/[workspaceId]/settings/components/mcp/components/mcp-server-inputs'
import { useMcpServerTest } from '@/hooks/queries/mcp'

const logger = createLogger('McpServerFormModal')

interface McpServerFormData {
  name: string
  url: string
  headers: McpHeaderEntry[]
  oauthClientId: string
  oauthClientSecret: string
}

interface McpServerFormConfig {
  name: string
  transport: McpTransport
  url: string
  headers: Record<string, string>
  timeout: number
  oauthClientId?: string
  oauthClientSecret?: string
  authType?: McpAuthType
}

export interface McpServerFormModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (config: McpServerFormConfig) => Promise<void>
  workspaceId: string
  availableEnvVars?: Set<string>
  allowedMcpDomains: string[] | null
  domainPolicyUnavailable?: boolean
  domainPolicyError?: string
}

const DEFAULT_FORM_DATA: McpServerFormData = {
  name: '',
  url: '',
  headers: mcpHeaderRows(null),
  oauthClientId: '',
  oauthClientSecret: '',
}

function extractStringHeaders(headers: unknown): Record<string, string> {
  if (typeof headers !== 'object' || headers === null) return {}
  return Object.fromEntries(
    Object.entries(headers).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
}

/**
 * Adds an MCP connection, from the form or a pasted client config. Editing a saved connection
 * happens in place on its settings detail.
 */
export function McpServerFormModal({
  open,
  onOpenChange,
  onSubmit,
  workspaceId,
  availableEnvVars,
  allowedMcpDomains,
  domainPolicyUnavailable = false,
  domainPolicyError,
}: McpServerFormModalProps) {
  const [formData, setFormData] = useState<McpServerFormData>(DEFAULT_FORM_DATA)

  const [formMode, setFormMode] = useState<'form' | 'json'>('form')
  const [jsonInput, setJsonInput] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const { testConnection } = useMcpServerTest()

  const [prevOpen, setPrevOpen] = useState(false)
  if (open && !prevOpen) {
    setFormData(DEFAULT_FORM_DATA)
    setFormMode('form')
    setJsonInput('')
    setJsonError(null)
    setIsSubmitting(false)
    setSubmitError(null)
  }
  if (open !== prevOpen) {
    setPrevOpen(open)
  }

  const updateForm = (patch: Partial<McpServerFormData>) => {
    if (submitError) setSubmitError(null)
    setFormData((prev) => ({ ...prev, ...patch }))
  }

  const isDomainBlocked =
    !!formData.url.trim() && !isMcpDomainAllowed(formData.url, allowedMcpDomains)
  const isFormValid = !!(formData.name.trim() && formData.url.trim())

  const parseJsonConfig = (
    json: string
  ): { name: string; url: string; headers: Record<string, string> } | null => {
    try {
      const parsed = JSON.parse(json)

      if (parsed.mcpServers && typeof parsed.mcpServers === 'object') {
        const entries = Object.entries(parsed.mcpServers)
        if (entries.length === 0) {
          setJsonError('No servers found in mcpServers')
          return null
        }
        if (entries.length > 1) {
          setJsonError(
            `Only the first server ("${entries[0][0]}") will be imported. Paste each config separately to add others`
          )
        }
        const [name, config] = entries[0] as [string, Record<string, unknown>]
        if (!config.url || typeof config.url !== 'string') {
          setJsonError('Server config must include a "url" field')
          return null
        }
        if (entries.length <= 1) setJsonError(null)
        return { name, url: config.url, headers: extractStringHeaders(config.headers) }
      }

      if (parsed.url && typeof parsed.url === 'string') {
        setJsonError(null)
        return { name: '', url: parsed.url, headers: extractStringHeaders(parsed.headers) }
      }

      setJsonError('JSON must contain "mcpServers" or a "url" field')
      return null
    } catch {
      setJsonError('Invalid JSON')
      return null
    }
  }

  const submit = async (config: {
    name: string
    url: string
    headers: Record<string, string>
    oauthClientId?: string
    oauthClientSecret?: string
  }) => {
    setIsSubmitting(true)
    setSubmitError(null)
    try {
      const connectionResult = await testConnection({
        name: config.name,
        transport: 'streamable-http',
        url: config.url,
        headers: config.headers,
        timeout: 30000,
        workspaceId,
      })

      if (!connectionResult.success && !connectionResult.authRequired) {
        setSubmitError(connectionResult.error || "Couldn't connect to server")
        return
      }

      await onSubmit({
        ...config,
        transport: 'streamable-http',
        timeout: 30000,
        authType: connectionResult.authType,
      })

      onOpenChange(false)
    } catch (error) {
      setSubmitError(getUserFacingErrorMessage(error, "Couldn't save server. Try again"))
      logger.error('Failed to save MCP server:', error)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSubmitForm = () => {
    if (!isFormValid || isDomainBlocked || domainPolicyUnavailable) return
    void submit({
      name: formData.name.trim(),
      url: formData.url,
      headers: mcpHeadersToRecord(formData.headers),
      oauthClientId: formData.oauthClientId.trim() || undefined,
      oauthClientSecret: formData.oauthClientSecret.trim() || undefined,
    })
  }

  const handleSubmitJson = () => {
    if (domainPolicyUnavailable) return
    const config = parseJsonConfig(jsonInput)
    if (!config) return

    if (!config.name) {
      setJsonError('Server name is required. Use: { "mcpServers": { "name": { "url": "..." } } }')
      return
    }

    if (!isMcpDomainAllowed(config.url, allowedMcpDomains)) {
      setJsonError('Domain not permitted by server policy')
      return
    }

    void submit(config)
  }

  const title = 'Add MCP connection'

  const primaryAction: ChipModalFooterAction =
    formMode === 'json'
      ? {
          label: isSubmitting ? 'Adding…' : 'Add connection',
          onClick: handleSubmitJson,
          disabled: domainPolicyUnavailable || isSubmitting || !jsonInput.trim(),
        }
      : {
          label: isSubmitting ? 'Adding…' : 'Add connection',
          onClick: handleSubmitForm,
          disabled: domainPolicyUnavailable || isSubmitting || !isFormValid || isDomainBlocked,
        }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle={title} size='lg'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>{title}</ChipModalHeader>
      <ChipModalBody>
        {formMode === 'json' ? (
          <ChipModalField
            type='textarea'
            title='Configuration'
            value={jsonInput}
            onChange={(value) => {
              setJsonInput(value)
              if (jsonError) setJsonError(null)
              if (submitError) setSubmitError(null)
            }}
            placeholder={`{\n  "mcpServers": {\n    "server-name": {\n      "url": "https://...",\n      "headers": {\n        "X-API-Key": "..."\n      }\n    }\n  }\n}`}
            minHeight={280}
            resizable
            error={jsonError}
          />
        ) : (
          <>
            <AutofillDecoy />
            <ChipModalField
              type='input'
              required
              title='Server name'
              value={formData.name}
              onChange={(name) => updateForm({ name })}
            />

            <ChipModalField
              type='custom'
              required
              title='Server URL'
              error={isDomainBlocked ? 'Domain not permitted by server policy' : undefined}
            >
              {(aria) => (
                <McpEnvVarInput
                  {...aria}
                  placeholder='https://mcp.server.dev/{{YOUR_API_KEY}}/sse'
                  value={formData.url}
                  onChange={(url) => updateForm({ url })}
                  workspaceId={workspaceId}
                  availableEnvVars={availableEnvVars}
                />
              )}
            </ChipModalField>

            <ChipModalField type='custom' title='Headers'>
              <McpHeadersInput
                headers={formData.headers}
                onChange={(headers) => updateForm({ headers })}
                workspaceId={workspaceId}
                availableEnvVars={availableEnvVars}
              />
            </ChipModalField>

            <ChipModalField type='custom' title='Client ID' hint={MCP_CLIENT_ID_HINT}>
              {(aria) => (
                <ChipInput
                  {...aria}
                  value={formData.oauthClientId}
                  name='mcp_oauth_client_id'
                  autoComplete='off'
                  autoCorrect='off'
                  autoCapitalize='off'
                  data-lpignore='true'
                  data-form-type='other'
                  onChange={(e) => updateForm({ oauthClientId: e.target.value })}
                />
              )}
            </ChipModalField>
            <ChipModalField type='custom' title='Client secret'>
              {(aria) => (
                <SecretInput
                  {...aria}
                  value={formData.oauthClientSecret}
                  name='mcp_oauth_client_secret'
                  autoComplete='new-password'
                  autoCorrect='off'
                  autoCapitalize='off'
                  data-lpignore='true'
                  data-form-type='other'
                  onChange={(oauthClientSecret) => updateForm({ oauthClientSecret })}
                />
              )}
            </ChipModalField>
          </>
        )}
        <ChipModalError>{submitError ?? domainPolicyError}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        secondaryActions={[
          {
            label: formMode === 'form' ? 'Edit JSON' : 'Edit form',
            onClick: () => {
              setFormMode(formMode === 'form' ? 'json' : 'form')
              setJsonError(null)
              setSubmitError(null)
            },
          },
        ]}
        primaryAction={primaryAction}
      />
    </ChipModal>
  )
}
