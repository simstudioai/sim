import type { ReactElement } from 'react'
import { Icon, type IconName } from '#emcn/components/icon/icon'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { Spinner } from '#emcn/components/status/status'

/** What a menu or a picker shows until its rows arrive: one spinner in a row's height, unworded. */
export function PopupLoading() {
  return (
    <div className={popup.loading} role='status'>
      <Spinner />
      <span data-visually-hidden>Loading</span>
    </div>
  )
}

interface PopupFailureProps {
  message: string
  /** The Retry row, as the popup's own kind of item. */
  retry?: ReactElement
}

/** What it shows when they do not arrive: why, set as a section's header, over a Retry row. */
export function PopupFailure({ message, retry }: PopupFailureProps) {
  return (
    <>
      <div className={popup.heading} role='alert'>
        {message}
      </div>
      {retry}
    </>
  )
}

interface PopupCommandProps {
  icon: IconName
  label: string
  disabled?: boolean
  onSelect?: () => void
}

/** A command among a picker's options, such as Retry or Select all: a row that is never a choice. */
export function PopupCommand({ icon, label, disabled, onSelect }: PopupCommandProps) {
  return (
    <button
      type='button'
      className={popup.item}
      data-type='T043'
      disabled={disabled}
      onClick={onSelect}
    >
      <Icon name={icon} />
      {label}
    </button>
  )
}
