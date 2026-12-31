'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Button,
  ChipConfirmModal,
  ChipEmailsInput,
  ChipInput,
  ChipModalError,
  ChipModalField,
  ChipSwitch,
  ChipTextarea,
  FieldError,
  Label,
  Spinner,
  Switch,
  Tooltip,
} from '@sim/emcn'
import { ArrowUpRight, Check } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { LoadingStatus } from '@/components/ui'
import { GeneratedPasswordInput } from '@/components/ui/generated-password-input'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { buildChatDeploymentUrl } from '@/lib/chat-deployments/urls'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { validateAllowlistEntry } from '@/lib/messaging/email/validation'
import { formatInternalOutputSelector } from '@/lib/workflows/streaming/output-selector'
import { OutputSelect } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/chat/components/output-select/output-select'
import { useIdentifierValidation } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/chat/hooks'
import {
  hasExistingPassword,
  isPasswordRequired,
  isWhitespaceOnlyPassword,
  shouldConfirmPasswordChange,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/chat/utils'
import {
  type AuthType,
  type ChatFormData,
  useCreateChat,
  useDeleteChat,
  useRevealChatPassword,
  useUpdateChat,
} from '@/hooks/queries/chats'
import type { ChatDetail } from '@/hooks/queries/deployments'
import { usePermissionConfig } from '@/hooks/use-permission-config'

const logger = createLogger('ChatDeploy')

const IDENTIFIER_PATTERN = /^[a-z0-9-]+$/

interface ChatDeployProps {
  workflowId: string
  existingChat: ExistingChat | null
  isLoadingChat: boolean
  onRefetchChat: () => Promise<void>
  chatSubmitting: boolean
  setChatSubmitting: (submitting: boolean) => void
  onValidationChange?: (isValid: boolean) => void
  /** Why Launch chat is disabled: the first required field still missing, or null. */
  onDisabledReasonChange?: (reason: string | null) => void
  showDeleteConfirmation?: boolean
  setShowDeleteConfirmation?: (show: boolean) => void
  onDeploymentComplete?: () => void
  onDeployed?: () => void
  onVersionActivated?: () => void
}

export type ExistingChat = ChatDetail

interface FormErrors {
  identifier?: string
  title?: string
  password?: string
  emails?: string
  outputBlocks?: string
  general?: string
}

const initialFormData: ChatFormData = {
  identifier: '',
  title: '',
  description: '',
  authType: 'public',
  password: '',
  emails: [],
  welcomeMessage: 'Hi there! How can I help you today?',
  selectedOutputBlocks: [],
  includeThinking: false,
  includeToolCalls: false,
}

export function ChatDeploy({
  workflowId,
  existingChat,
  isLoadingChat,
  onRefetchChat,
  chatSubmitting,
  setChatSubmitting,
  onValidationChange,
  onDisabledReasonChange,
  showDeleteConfirmation: externalShowDeleteConfirmation,
  setShowDeleteConfirmation: externalSetShowDeleteConfirmation,
  onDeploymentComplete,
  onDeployed,
  onVersionActivated,
}: ChatDeployProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [internalShowDeleteConfirmation, setInternalShowDeleteConfirmation] = useState(false)
  const [showPasswordChangeConfirmation, setShowPasswordChangeConfirmation] = useState(false)

  const showDeleteConfirmation =
    externalShowDeleteConfirmation !== undefined
      ? externalShowDeleteConfirmation
      : internalShowDeleteConfirmation

  const setShowDeleteConfirmation =
    externalSetShowDeleteConfirmation || setInternalShowDeleteConfirmation

  const [formData, setFormData] = useState<ChatFormData>(initialFormData)
  const [errors, setErrors] = useState<FormErrors>({})
  const formRef = useRef<HTMLFormElement>(null)
  const [formInitCounter, setFormInitCounter] = useState(0)

  const createChatMutation = useCreateChat()
  const updateChatMutation = useUpdateChat()
  const deleteChatMutation = useDeleteChat()
  const [isIdentifierValid, setIsIdentifierValid] = useState(false)
  const hasInitializedFormRef = useRef(false)
  const existingPassword = hasExistingPassword(existingChat)

  const updateField = <K extends keyof ChatFormData>(field: K, value: ChatFormData[K]) => {
    setFormData((prev) => ({ ...prev, [field]: value }))
    if (errors[field as keyof FormErrors]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }))
    }
  }

  const setError = (field: keyof FormErrors, message: string) => {
    setErrors((prev) => ({ ...prev, [field]: message }))
  }

  const validateForm = (): boolean => {
    const newErrors: FormErrors = {}

    if (!formData.identifier.trim()) {
      newErrors.identifier = 'URL is required'
    } else if (!IDENTIFIER_PATTERN.test(formData.identifier)) {
      newErrors.identifier = 'URL can only contain lowercase letters, numbers, and hyphens'
    }

    if (!formData.title.trim()) {
      newErrors.title = 'Title is required'
    }

    if (isPasswordRequired(formData.authType, formData.password, existingPassword)) {
      newErrors.password = 'Password is required'
    } else if (formData.authType === 'password' && isWhitespaceOnlyPassword(formData.password)) {
      newErrors.password = 'Password cannot contain only whitespace'
    }

    if (
      (formData.authType === 'email' || formData.authType === 'sso') &&
      formData.emails.length === 0
    ) {
      newErrors.emails = 'Add at least one email or domain'
    }

    if (formData.selectedOutputBlocks.length === 0) {
      newErrors.outputBlocks = 'Select at least one output'
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const isFormValid =
    isIdentifierValid &&
    Boolean(formData.title.trim()) &&
    formData.selectedOutputBlocks.length > 0 &&
    !isPasswordRequired(formData.authType, formData.password, existingPassword) &&
    (formData.authType !== 'password' || !isWhitespaceOnlyPassword(formData.password)) &&
    ((formData.authType !== 'email' && formData.authType !== 'sso') || formData.emails.length > 0)

  useEffect(() => {
    onValidationChange?.(isFormValid)
  }, [isFormValid, onValidationChange])

  // A URL that is set but checking or taken is explained by its own field.
  const disabledReason = !formData.identifier.trim()
    ? 'Add a URL'
    : !formData.title.trim()
      ? 'Add a title'
      : formData.selectedOutputBlocks.length === 0
        ? 'Choose an output'
        : isPasswordRequired(formData.authType, formData.password, existingPassword)
          ? 'Add a password'
          : formData.authType === 'password' && isWhitespaceOnlyPassword(formData.password)
            ? 'Password cannot contain only whitespace'
            : (formData.authType === 'email' || formData.authType === 'sso') &&
                formData.emails.length === 0
              ? 'Add at least one email or domain'
              : null

  useEffect(() => {
    onDisabledReasonChange?.(disabledReason)
  }, [disabledReason, onDisabledReasonChange])

  useEffect(() => {
    if (existingChat && !hasInitializedFormRef.current) {
      setFormData({
        identifier: existingChat.identifier || '',
        title: existingChat.title || '',
        description: existingChat.description || '',
        authType: existingChat.authType || 'public',
        password: '',
        emails: Array.isArray(existingChat.allowedEmails) ? [...existingChat.allowedEmails] : [],
        welcomeMessage:
          existingChat.customizations?.welcomeMessage || 'Hi there! How can I help you today?',
        selectedOutputBlocks: Array.isArray(existingChat.outputConfigs)
          ? existingChat.outputConfigs.map(
              (config: { workflowId?: string; blockId: string; path: string }) =>
                formatInternalOutputSelector(config.blockId, config.path, config.workflowId)
            )
          : [],
        includeThinking: existingChat.includeThinking ?? false,
        includeToolCalls: existingChat.includeToolCalls ?? false,
      })

      if (existingChat.customizations?.imageUrl) {
        setImageUrl(existingChat.customizations.imageUrl)
      }

      hasInitializedFormRef.current = true
    } else if (!existingChat && !isLoadingChat) {
      setFormData(initialFormData)
      setImageUrl(null)
      hasInitializedFormRef.current = false
    }
  }, [existingChat, isLoadingChat])

  const submitChat = async (passwordChangeConfirmed = false) => {
    if (chatSubmitting) return

    setChatSubmitting(true)

    const isNewChat = !existingChat?.id

    const newTab = isNewChat ? window.open('', '_blank') : null

    try {
      if (!validateForm()) {
        newTab?.close()
        return
      }

      if (!isIdentifierValid && formData.identifier !== existingChat?.identifier) {
        newTab?.close()
        setError('identifier', 'Wait for the URL check to finish')
        return
      }

      if (
        !passwordChangeConfirmed &&
        shouldConfirmPasswordChange(existingPassword, formData.authType, formData.password)
      ) {
        setShowPasswordChangeConfirmation(true)
        return
      }

      let chatUrl: string

      if (existingChat?.id) {
        const result = await updateChatMutation.mutateAsync({
          chatId: existingChat.id,
          workflowId,
          formData,
          imageUrl,
        })
        chatUrl = result.chatUrl
      } else {
        const result = await createChatMutation.mutateAsync({
          workflowId,
          formData,
          imageUrl,
        })
        chatUrl = result.chatUrl
      }

      onDeployed?.()
      onVersionActivated?.()

      if (newTab && chatUrl) {
        newTab.opener = null
        newTab.location.href = chatUrl
      } else if (newTab) {
        newTab.close()
      }

      hasInitializedFormRef.current = false
      await onRefetchChat()
      setFormInitCounter((c) => c + 1)
    } catch (error: unknown) {
      const message = getUserFacingErrorMessage(error, "Couldn't save chat. Try again")
      newTab?.close()
      if (message.includes('identifier')) {
        setError('identifier', message)
      } else {
        setError('general', message)
      }
    } finally {
      setChatSubmitting(false)
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    await submitChat()
  }

  const handleDelete = async () => {
    if (!existingChat || !existingChat.id) return

    try {
      await deleteChatMutation.mutateAsync({
        chatId: existingChat.id,
        workflowId,
      })

      setImageUrl(null)
      hasInitializedFormRef.current = false
      setFormInitCounter((c) => c + 1)
      await onRefetchChat()

      onDeploymentComplete?.()
    } catch (error: unknown) {
      logger.error('Failed to delete chat:', error)
      throw error
    }
  }

  if (isLoadingChat) {
    return (
      <div className='flex py-8'>
        <LoadingStatus>Loading chat settings…</LoadingStatus>
      </div>
    )
  }

  return (
    <>
      <form
        id='chat-deploy-form'
        ref={formRef}
        onSubmit={handleSubmit}
        className='-mx-1 space-y-4 px-1'
      >
        <ChipModalError className='mt-0 px-0'>{errors.general}</ChipModalError>

        <div className='space-y-3'>
          <IdentifierInput
            value={formData.identifier}
            onChange={(value) => updateField('identifier', value)}
            originalIdentifier={existingChat?.identifier || undefined}
            disabled={chatSubmitting}
            onValidationChange={setIsIdentifierValid}
            isEditingExisting={!!existingChat}
          />

          <ChipModalField type='custom' flush required title='Title' error={errors.title}>
            {(aria) => (
              <ChipInput
                {...aria}
                value={formData.title}
                onChange={(e) => updateField('title', e.target.value)}
                required
                disabled={chatSubmitting}
              />
            )}
          </ChipModalField>

          <ChipModalField type='custom' flush required title='Output' error={errors.outputBlocks}>
            <OutputSelect
              workflowId={workflowId}
              selectedOutputs={formData.selectedOutputBlocks}
              onOutputSelect={(values) => updateField('selectedOutputBlocks', values)}
              placeholder='Select outputs'
              disabled={chatSubmitting}
              variant='chip'
              className='w-full'
              disablePortal
            />
          </ChipModalField>

          <div className='flex items-center justify-between gap-3'>
            <div className='min-w-0'>
              <Label className='block text-control font-medium'>Include thinking</Label>
            </div>
            <Switch
              checked={formData.includeThinking}
              disabled={chatSubmitting}
              onCheckedChange={(checked) => updateField('includeThinking', checked)}
              aria-label='Include thinking'
            />
          </div>

          <div className='flex items-center justify-between gap-3'>
            <div className='min-w-0'>
              <Label className='block text-control font-medium'>Include tool calls</Label>
            </div>
            <Switch
              checked={formData.includeToolCalls}
              disabled={chatSubmitting}
              onCheckedChange={(checked) => updateField('includeToolCalls', checked)}
              aria-label='Include tool calls'
            />
          </div>

          <AuthSelector
            key={`${existingChat?.id ?? 'new'}-${formInitCounter}`}
            chatId={existingChat?.id ?? null}
            authType={formData.authType}
            savedAuthType={existingChat?.authType as AuthType | undefined}
            password={formData.password}
            emails={formData.emails}
            onAuthTypeChange={(type) => updateField('authType', type)}
            onPasswordChange={(password) => updateField('password', password)}
            onEmailsChange={(emails) => updateField('emails', emails)}
            disabled={chatSubmitting}
            hasExistingPassword={existingPassword}
            error={errors.password || errors.emails}
          />
          <ChipModalField type='custom' flush title='Welcome message'>
            {(aria) => (
              <ChipTextarea
                {...aria}
                value={formData.welcomeMessage}
                onChange={(e) => updateField('welcomeMessage', e.target.value)}
                rows={3}
                disabled={chatSubmitting}
              />
            )}
          </ChipModalField>

          <button
            type='button'
            data-delete-trigger
            onClick={() => setShowDeleteConfirmation(true)}
            className='hidden'
          />
        </div>
      </form>

      <ChipConfirmModal
        open={showPasswordChangeConfirmation}
        onOpenChange={setShowPasswordChangeConfirmation}
        title='Change chat password'
        text='The chat is redeployed with the new password'
        confirm={{
          label: 'Change password',
          onClick: () => submitChat(true),
          variant: 'primary',
          pendingLabel: 'Updating…',
        }}
      />

      <ChipConfirmModal
        open={showDeleteConfirmation}
        onOpenChange={setShowDeleteConfirmation}
        title={`Delete ${existingChat?.title || 'chat'}`}
        text={`The chat at ${buildChatDeploymentUrl(existingChat?.identifier ?? '').replace(/^https?:\/\//, '')} stops working for everyone. This cannot be undone`}
        confirm={{
          label: 'Delete',
          onClick: handleDelete,
          pendingLabel: 'Deleting…',
        }}
      />
    </>
  )
}

interface IdentifierInputProps {
  value: string
  onChange: (value: string) => void
  originalIdentifier?: string
  disabled?: boolean
  onValidationChange?: (isValid: boolean) => void
  isEditingExisting?: boolean
}

const getDomainPrefix = (() => {
  const prefix = buildChatDeploymentUrl('').replace(/^https?:\/\//, '')
  return () => prefix
})()

function IdentifierInput({
  value,
  onChange,
  originalIdentifier,
  disabled = false,
  onValidationChange,
  isEditingExisting = false,
}: IdentifierInputProps) {
  const { isChecking, error, isValid } = useIdentifierValidation(
    value,
    originalIdentifier,
    isEditingExisting
  )

  useEffect(() => {
    onValidationChange?.(isValid)
  }, [isValid, onValidationChange])

  const handleChange = (newValue: string) => {
    const lowercaseValue = newValue.toLowerCase()
    onChange(lowercaseValue)
  }

  const isLive = isEditingExisting && Boolean(value) && value === originalIdentifier

  return (
    <ChipModalField type='custom' flush required title='URL' error={error}>
      {(aria) => (
        <ChipInput
          {...aria}
          placeholder='my-chat'
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          required
          disabled={disabled}
          error={Boolean(error)}
          startAdornment={
            <span className='shrink-0 whitespace-nowrap text-[var(--text-muted)]'>
              {getDomainPrefix()}
            </span>
          }
          endAdornment={
            isChecking ? (
              <Spinner />
            ) : isLive ? (
              <Button
                type='button'
                variant='quiet'
                size='icon-sm'
                onClick={() =>
                  window.open(buildChatDeploymentUrl(value), '_blank', 'noopener,noreferrer')
                }
                aria-label='Open chat'
              >
                <ArrowUpRight className='size-3.5' />
              </Button>
            ) : (
              isValid &&
              value &&
              value !== originalIdentifier && (
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <span className='flex shrink-0'>
                      <Check className='size-4 text-[var(--brand-blue)]' />
                    </span>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    <span>URL is available</span>
                  </Tooltip.Content>
                </Tooltip.Root>
              )
            )
          }
        />
      )}
    </ChipModalField>
  )
}

interface AuthSelectorProps {
  chatId: string | null
  authType: AuthType
  /** The persisted mode of an existing chat, kept selectable even if newly disallowed. */
  savedAuthType?: AuthType
  password: string
  emails: string[]
  onAuthTypeChange: (type: AuthType) => void
  onPasswordChange: (password: string) => void
  onEmailsChange: (emails: string[]) => void
  disabled?: boolean
  hasExistingPassword?: boolean
  error?: string
}

const AUTH_LABELS: Record<AuthType, string> = {
  public: 'Public',
  password: 'Password',
  email: 'Email',
  sso: 'SSO',
}

function AuthSelector({
  chatId,
  authType,
  savedAuthType,
  password,
  emails,
  onAuthTypeChange,
  onPasswordChange,
  onEmailsChange,
  disabled = false,
  hasExistingPassword = false,
  error,
}: AuthSelectorProps) {
  const revealPasswordMutation = useRevealChatPassword()
  const { features } = useDeploymentShape()

  /**
   * Editing or regenerating the password clears a failed reveal. The mutation
   * only drops its error on the next attempt, so it would otherwise keep
   * reporting a stale failure over a field the admin has already moved on from.
   */
  const handlePasswordChange = (value: string) => {
    if (revealPasswordMutation.isError) revealPasswordMutation.reset()
    onPasswordChange(value)
  }

  const { config: permissionConfig, isCapabilityAllowed } = usePermissionConfig()

  const ssoAvailable =
    features.sso ||
    savedAuthType === 'sso' ||
    (permissionConfig.allowedChatDeployAuthTypes?.includes('sso') ?? false)
  const baseAuthOptions: AuthType[] = ssoAvailable
    ? ['public', 'password', 'email', 'sso']
    : ['public', 'password', 'email']

  const authOptions = baseAuthOptions.filter(
    (type) => isCapabilityAllowed('deploy.chat.auth_mode', type) || type === savedAuthType
  )

  useEffect(() => {
    if (authOptions.length > 0 && !authOptions.includes(authType)) {
      onAuthTypeChange(authOptions[0])
    }
  }, [authOptions, authType, onAuthTypeChange])

  return (
    <div className='space-y-4'>
      <ChipModalField type='custom' flush title='Access control'>
        <ChipSwitch
          aria-label='Access control'
          value={authType}
          onChange={onAuthTypeChange}
          disabled={disabled}
          options={authOptions.map((type) => ({ value: type, label: AUTH_LABELS[type] }))}
        />
      </ChipModalField>

      {authType === 'password' && (
        <ChipModalField
          type='custom'
          flush
          required={!hasExistingPassword}
          title='Password'
          hint={hasExistingPassword ? 'Leave blank to keep the current password' : undefined}
          error={revealPasswordMutation.isError ? "Couldn't load current password" : undefined}
        >
          {(aria) => (
            <GeneratedPasswordInput
              {...aria}
              value={password}
              onChange={handlePasswordChange}
              disabled={disabled}
              required={!hasExistingPassword}
              fetchCurrentPassword={
                chatId && hasExistingPassword
                  ? () => revealPasswordMutation.mutateAsync({ chatId })
                  : undefined
              }
            />
          )}
        </ChipModalField>
      )}

      {(authType === 'email' || authType === 'sso') && (
        <ChipModalField
          type='custom'
          flush
          required
          title={authType === 'email' ? 'Allowed emails' : 'Allowed SSO emails'}
        >
          <ChipEmailsInput
            value={emails}
            onChange={onEmailsChange}
            validate={validateAllowlistEntry}
            allowDomains
            placeholder='name@company.com or company.com'
            placeholderWithTags='Add email or domain'
            disabled={disabled}
          />
        </ChipModalField>
      )}

      <FieldError className='mt-2'>{error}</FieldError>
    </div>
  )
}
