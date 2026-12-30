'use client'

import type { MouseEvent, ReactNode, Ref } from 'react'
import { ActivityRow, ChipLink, cn } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { PAGE_HEADER_BAR } from '@/components/page-header-bar'
import { type SettingsAction, SettingsActionChips } from '@/components/settings/settings-header'

interface DetailsSubject {
  /** The subject's name, also the page's heading for assistive tech. */
  title: string
  /** Shown in place of the title while it is renamed in place. */
  titleContent?: ReactNode
  leading?: ReactNode
  /** The muted data line under the title: date, length, owner, description. */
  detail?: ReactNode
  /**
   * What a command list cannot express, first on the row: the subject's `⋯` (`RowActionsMenu`),
   * a link elsewhere (`ChipLink`), or a picker (`ChipDropdown`).
   */
  controls?: ReactNode
  /**
   * The subject's commands as quiet chips, in the one header order (`orderHeaderActions`): the
   * main command (Save) after the others, a destructive one (Delete, Disconnect) last.
   */
  actions?: SettingsAction[]
}

interface DetailsHeaderProps {
  /** The list the page opened from. */
  backHref: string
  /** Runs before Back navigates; `event.preventDefault()` keeps the page (an unsaved-changes guard). */
  onBack?: (event: MouseEvent<HTMLAnchorElement>) => void
  /** Absent while the subject loads, so Back and the tabs paint first. */
  subject?: DetailsSubject
  /** The page's view switch, under the subject. */
  tabs?: ReactNode
}

/**
 * A details page's head: Back, then its subject as a read-only `ActivityRow` with its commands on
 * the right, then its tabs. Every details page (a meeting, a person, a skill, an integration, a
 * connected account) wears it.
 */
export function DetailsHeader({ backHref, onBack, subject, tabs }: DetailsHeaderProps) {
  const hasActions = subject && (subject.controls != null || (subject.actions?.length ?? 0) > 0)
  return (
    <div className='flex shrink-0 flex-col pb-2'>
      {/* The content's edges, with the chip pulled out by its padding so its icon lands on them. */}
      <div className={cn(PAGE_HEADER_BAR, 'md:px-page-inline')}>
        <ChipLink href={backHref} onClick={onBack} leftIcon={ArrowLeft} edge='start'>
          Back
        </ChipLink>
      </div>
      {subject && (
        <div className='mt-2 px-4 md:px-page-inline'>
          <h1 className='sr-only'>{subject.title}</h1>
          <ActivityRow
            flush
            readOnly
            leading={subject.leading}
            title={subject.titleContent ?? subject.title}
            detail={subject.detail}
            actions={
              hasActions ? (
                // Chips carry their own inset; pulling the cluster out lands their ink on the content edge.
                <span className='flex flex-wrap items-center justify-end gap-2 md:-mr-2'>
                  {subject.controls}
                  {subject.actions && <SettingsActionChips actions={subject.actions} />}
                </span>
              ) : undefined
            }
          />
        </div>
      )}
      {tabs && (
        <div className='mt-4 flex h-11 min-w-0 items-center gap-1 overflow-x-auto px-4 md:px-page-inline'>
          {tabs}
        </div>
      )}
    </div>
  )
}

interface DetailsPageProps extends DetailsHeaderProps {
  /** The scroll body, for a page that restores its scroll position. */
  scrollRef?: Ref<HTMLDivElement>
  children?: ReactNode
}

/**
 * A details page whose body is one scrolling column of sections, under {@link DetailsHeader}. The
 * column starts on the subject's edge. A page with side panels (a meeting) composes
 * `DetailsHeader` into its own frame instead.
 */
export function DetailsPage({ scrollRef, children, ...header }: DetailsPageProps) {
  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <DetailsHeader {...header} />
      <div
        ref={scrollRef}
        className='flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:px-page-inline'
      >
        {/* Fills the view, so a whole-view `LoadingStatus` centres in it as on every other page. */}
        <div className='flex w-full max-w-page flex-1 flex-col gap-8 pt-4 pb-page-block'>
          {children}
        </div>
      </div>
    </div>
  )
}
