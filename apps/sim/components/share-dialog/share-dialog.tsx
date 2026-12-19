'use client'

import { Children, type ComponentProps, type ReactNode } from 'react'
import {
  Avatar,
  ChipButtonGroup,
  ChipButtonGroupItem,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  type ChipModalFooterAction,
  ChipModalHeader,
  OverflowText,
} from '@sim/emcn'
import { Send } from '@sim/emcn/icons'

/** What is being shared; names the dialog ("Share file"). */
export type ShareDialogKind = 'file' | 'meeting' | 'secret' | 'integration' | 'skill'

type ChipModalFooterProps = ComponentProps<typeof ChipModalFooter>

interface ShareDialogProps {
  open: boolean
  /** Called on Cancel, the header close button, Escape and outside-click. */
  onClose: () => void
  kind: ShareDialogKind
  /** The shared item's name, announced as the dialog's title. */
  name: string
  /** Blocks Escape and outside-click while a share is in flight. */
  pending?: boolean
  /** Submit or load failure shown below the sections. */
  error?: ReactNode
  primaryAction: ChipModalFooterAction
  secondaryActions?: ChipModalFooterProps['secondaryActions']
  defaultAction?: ChipModalFooterProps['defaultAction']
  children: ReactNode
}

/**
 * The one Share dialog. It owns the layout and copy; each caller keeps its own
 * data, mutations, validation and limits, and composes {@link ShareDialogAddPeople},
 * {@link ShareDialogPeople} and {@link ShareDialogAccess} as children.
 */
export function ShareDialog({
  open,
  onClose,
  kind,
  name,
  pending = false,
  error,
  primaryAction,
  secondaryActions,
  defaultAction,
  children,
}: ShareDialogProps) {
  return (
    <ChipModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      size='sm'
      srTitle={`Share ${name}`}
      dismissDisabled={pending}
    >
      <ChipModalHeader icon={Send} onClose={onClose}>
        Share {kind}
      </ChipModalHeader>
      <ChipModalBody>
        {children}
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={primaryAction}
        secondaryActions={secondaryActions}
        defaultAction={defaultAction}
      />
    </ChipModal>
  )
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** The "Add people" field; the caller picks its control (a people picker or an emails field). */
export function ShareDialogAddPeople(
  props: DistributiveOmit<ComponentProps<typeof ChipModalField>, 'title'>
) {
  return <ChipModalField {...props} title='Add people' />
}

interface ShareDialogPeopleProps {
  loading?: boolean
  /** {@link ShareDialogPerson} rows. With none and not loading, the section is hidden. */
  children?: ReactNode
}

/** The "People with access" list. */
export function ShareDialogPeople({ loading = false, children }: ShareDialogPeopleProps) {
  if (!loading && Children.toArray(children).length === 0) return null
  return (
    <ChipModalField type='custom' title='People with access'>
      {loading ? (
        <p className='text-[var(--text-muted)] text-sm'>Loading…</p>
      ) : (
        <ul className='flex flex-col gap-2'>{children}</ul>
      )}
    </ChipModalField>
  )
}

interface ShareDialogPersonProps {
  name: string
  email: string
  image?: string | null
  /** Row controls, such as Remove. */
  actions?: ReactNode
  /** Content under the row, such as a notice about this person's share. */
  children?: ReactNode
}

/** One person in {@link ShareDialogPeople}. */
export function ShareDialogPerson({
  name,
  email,
  image,
  actions,
  children,
}: ShareDialogPersonProps) {
  return (
    <li className='flex flex-col gap-1'>
      <div className='flex items-center gap-2.5'>
        <Avatar size='sm' name={name} src={image} aria-hidden />
        <div className='flex min-w-0 flex-1 flex-col'>
          <OverflowText label={name} className='text-[var(--text-body)] text-sm' />
          <OverflowText label={email} className='text-[var(--text-muted)] text-caption' />
        </div>
        {actions}
      </div>
      {children}
    </li>
  )
}

interface ShareDialogAccessOption<T extends string> {
  value: T
  label: string
}

interface ShareDialogAccessProps<T extends string> {
  value: T
  options: readonly ShareDialogAccessOption<T>[]
  onValueChange: (value: T) => void
  hint?: ReactNode
  disabled?: boolean
}

/** The "General access" picker: who can open the item's link. */
export function ShareDialogAccess<T extends string>({
  value,
  options,
  onValueChange,
  hint,
  disabled,
}: ShareDialogAccessProps<T>) {
  return (
    <ChipModalField type='custom' title='General access' hint={hint}>
      {(aria) => (
        <ChipButtonGroup
          {...aria}
          value={value}
          onValueChange={(next) => {
            const option = options.find((each) => each.value === next)
            if (option) onValueChange(option.value)
          }}
          aria-label='General access'
          disabled={disabled}
        >
          {options.map((option) => (
            <ChipButtonGroupItem key={option.value} value={option.value}>
              {option.label}
            </ChipButtonGroupItem>
          ))}
        </ChipButtonGroup>
      )}
    </ChipModalField>
  )
}
