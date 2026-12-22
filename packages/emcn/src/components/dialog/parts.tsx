import type { ReactNode } from 'react'
import { Button } from '#emcn/components/button/button'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import styles from '#emcn/components/dialog/dialog.module.css'
import type { IconName } from '#emcn/components/icon/icon'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'

interface DialogHeaderProps {
  title: string
  /** A mark before the title, such as the logo of the integration the dialog sets up. */
  leading?: ReactNode
  description?: string
  titleId?: string
  descriptionId?: string
  onClose?: () => void
}

export function DialogHeader({
  title,
  leading,
  description,
  titleId,
  descriptionId,
  onClose,
}: DialogHeaderProps) {
  return (
    <header className={styles.modalHeader}>
      <div className={styles.heading}>
        {/* A long title fades at the end of its one line (L491); the description wraps, whole. */}
        <h2 id={titleId} className={styles.title}>
          {leading}
          <OverflowText text={title}>{title}</OverflowText>
        </h2>
        {description && (
          <p id={descriptionId} className={styles.description} aria-live='polite'>
            {description}
          </p>
        )}
      </div>
      <Button label='Close' iconLeft='I105' onClick={onClose} />
    </header>
  )
}

interface DialogBodyProps {
  label?: string
  inactive?: boolean
  onInput?: () => void
  children: ReactNode
}

export function DialogBody({ children, label, inactive, onInput }: DialogBodyProps) {
  return (
    <fieldset
      className={styles.modalBody}
      hidden={inactive}
      disabled={inactive}
      aria-label={label}
      onInput={onInput}
    >
      {children}
    </fieldset>
  )
}

/** Arrow up right: the action leaves the dialog for another page. */
const EXTERNAL_LINK_ICON: IconName = 'I030'

interface DialogFooterProps {
  /** Absent for a dialog whose rows act on their own, which only closes. */
  confirmLabel?: string
  onPrevious?: () => void
  cancelLabel?: string
  destructive?: boolean
  disabled?: boolean
  cancelDisabled?: boolean
  progress?: string
  /** The tertiary action at the footer's start (L249); never an outline button. */
  footerStartAction?: {
    label: string
    variant?: 'default' | 'destructive' | 'primary'
    icon?: IconName
    disabled?: boolean
    onClick?: () => void
    /**
     * A page outside the dialog, such as its docs: it opens in a new tab, with the arrow up right
     * after the label, so every dialog's way to its docs reads the same (decision of 2026-12-17).
     */
    href?: string
  }
}

export function DialogFooter({
  confirmLabel,
  onPrevious,
  cancelLabel = 'Cancel',
  destructive,
  disabled,
  cancelDisabled,
  progress,
  footerStartAction,
}: DialogFooterProps) {
  return (
    <footer className={styles.modalFooter}>
      {footerStartAction && (
        <div className={styles.footerStart}>
          <Button
            variant={footerStartAction.variant}
            iconLeft={footerStartAction.icon}
            iconRight={footerStartAction.href ? EXTERNAL_LINK_ICON : undefined}
            href={footerStartAction.href}
            target={footerStartAction.href ? '_blank' : undefined}
            disabled={cancelDisabled || footerStartAction.disabled}
            onClick={footerStartAction.onClick}
          >
            {footerStartAction.label}
          </Button>
        </div>
      )}
      {progress && (
        <span className={styles.progress} aria-live='polite'>
          {progress}
        </span>
      )}
      <div className={styles.footerEnd} data-modal-actions=''>
        <Button disabled={cancelDisabled} onClick={onPrevious}>
          {cancelLabel}
        </Button>
        {confirmLabel &&
          (destructive ? (
            <ButtonSlot.Provider value={{ solid: true }}>
              <Button variant='destructive' submit disabled={disabled}>
                {confirmLabel}
              </Button>
            </ButtonSlot.Provider>
          ) : (
            <Button variant='primary' submit disabled={disabled}>
              {confirmLabel}
            </Button>
          ))}
      </div>
    </footer>
  )
}
