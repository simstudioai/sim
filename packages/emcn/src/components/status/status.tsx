'use client'

import { createContext, type ReactNode, useContext, useEffect, useEffectEvent } from 'react'
import { Button } from '#emcn/components/button/button'
import { Icon, type IconName } from '#emcn/components/icon/icon'
import styles from '#emcn/components/status/status.module.css'

type StatusIntent = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

interface StatusTagProps {
  label: string
  intent?: StatusIntent
  /** Announce changes to this tag, for a status that updates while it is on screen. */
  live?: boolean
  /** A mark before the label, such as the provider this tag names. */
  leading?: ReactNode
}

export function StatusTag({ label, intent = 'neutral', live, leading }: StatusTagProps) {
  return (
    <span
      className={styles.tag}
      data-intent={intent}
      data-type='T052'
      role={live ? 'status' : undefined}
    >
      {leading}
      {label}
    </span>
  )
}

interface StatusTextProps {
  label: string
  intent?: StatusIntent
  /** Leads the label in its ink. In one column, every state has one or none does. */
  icon?: IconName
}

/**
 * A state inside a table cell, list row or grid, as text in its semantic ink with no badge, as
 * Paper's run rows show a run's status, after its `icon` where it has one. A settled state reads in
 * secondary ink, and the text takes its surrounding type role.
 */
export function StatusText({ label, intent = 'neutral', icon }: StatusTextProps) {
  return (
    <span className={styles.text} data-intent={intent} data-icon={icon && ''}>
      {icon && <Icon name={icon} />}
      {label}
    </span>
  )
}

/** Work in progress beside its own label, so the motion needs no announcement of its own. */
export function Spinner() {
  return <span className={styles.spinner} aria-hidden='true' />
}

interface InlineNoticeProps {
  message: string
  title?: string
  intent?: StatusIntent
  action?: ReactNode
}

/** A persistent message in the page flow. A `danger` notice is announced as an alert. */
export function InlineNotice({ message, title, intent = 'neutral', action }: InlineNoticeProps) {
  return (
    <div
      className={styles.notice}
      data-intent={intent}
      role={intent === 'danger' ? 'alert' : 'status'}
    >
      <div className={styles.copy}>
        {title && <span data-type='T043'>{title}</span>}
        <span data-type='T043'>{message}</span>
      </div>
      {action && <div className={styles.action}>{action}</div>}
    </div>
  )
}

/** A failed read as the host's notifications carry it. */
export interface FailureReport {
  /** The failure's identity: views raising the same title and message share one notice. */
  key: string
  title: string
  description?: string
  intent: Extract<StatusIntent, 'danger' | 'warning'>
  /** Present when the failure offers Retry. */
  retry?: () => void
}

/** Where failed reads go in place of the page: the host's notifications. */
export interface FailureSink {
  /** Shows a failure until the returned function withdraws it, when its view recovers or unmounts. */
  raise: (failure: FailureReport) => () => void
}

const FailureNotifications = createContext<FailureSink | null>(null)

interface FailureNotificationsProviderProps {
  /** `null` keeps each FailureNotice below in place, as a dialog does: it blocks the rest of the window. */
  sink: FailureSink | null
  children: ReactNode
}

/** Sends every FailureNotice below it to the host's notifications. */
export function FailureNotificationsProvider({
  sink,
  children,
}: FailureNotificationsProviderProps) {
  return <FailureNotifications.Provider value={sink}>{children}</FailureNotifications.Provider>
}

interface FailureNoticeProps {
  message: string
  title?: string
  retrying?: boolean
  onRetry?: () => void
  /** `warning` for a read that partly answered, so what is on screen is still worth reading. */
  intent?: Extract<StatusIntent, 'danger' | 'warning'>
}

/**
 * A read that failed, with its way back. It stays distinct from an empty list or an absent setting.
 * Under a host's notifications it raises a notice that carries Retry and paints nothing in the page,
 * which keeps its empty chrome; with no notifications above it, as inside a dialog, it stays in place.
 */
export function FailureNotice({
  message,
  title,
  retrying,
  onRetry,
  intent = 'danger',
}: FailureNoticeProps) {
  const sink = useContext(FailureNotifications)
  const retry = useEffectEvent(() => onRetry?.())
  const retryable = onRetry !== undefined
  useEffect(() => {
    if (!sink) return
    return sink.raise({
      key: `${title ?? ''}\n${message}`,
      title: title ?? message,
      description: title ? message : undefined,
      intent,
      retry: retryable ? () => retry() : undefined,
    })
  }, [sink, title, message, intent, retryable])
  if (sink) return null
  return (
    <InlineNotice
      intent={intent}
      title={title}
      message={message}
      action={
        onRetry && (
          <Button size='sm' iconLeft='I055' disabled={retrying} onClick={onRetry}>
            {retrying ? 'Retrying…' : 'Retry'}
          </Button>
        )
      }
    />
  )
}
