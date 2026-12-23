'use client'

import type { ReactNode } from 'react'
import { ActivityRow, ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { PAGE_HEADER_BAR } from '@/components/page-header-bar'

interface DetailsSubject {
  /** The subject's name, also the page's heading for assistive tech. */
  title: string
  /** Shown in place of the title while it is renamed in place. */
  titleContent?: ReactNode
  leading?: ReactNode
  /** The muted data line under the title: date, length, owner. */
  detail?: ReactNode
  /** Quiet buttons on the subject's right: its ⋯ first, the main command last. */
  actions?: ReactNode
}

interface DetailsHeaderProps {
  /** The list the page opened from. */
  backHref: string
  /** Absent while the subject loads, so Back and the tabs paint first. */
  subject?: DetailsSubject
  /** The page's view switch, under the subject. */
  tabs?: ReactNode
}

/**
 * A details page's head: Back, then its subject as a read-only `ActivityRow` with its commands on
 * the right, then its tabs.
 */
export function DetailsHeader({ backHref, subject, tabs }: DetailsHeaderProps) {
  return (
    <div className='flex shrink-0 flex-col pb-2'>
      <div className={PAGE_HEADER_BAR}>
        <ChipLink href={backHref} leftIcon={ArrowLeft}>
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
            actions={subject.actions}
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
