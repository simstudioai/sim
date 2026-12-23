'use client'

import type { ReactNode } from 'react'
import { ActivityRow, Avatar, OverflowText } from '@sim/emcn'
import Link from 'next/link'
import {
  type RowAction,
  RowPrimaryAction,
  SettingsRowActions,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'

const ROLE_SLOT_CLASS = 'flex w-24 shrink-0 items-center justify-end'

/**
 * The actions lane: the ⋯ slot, held on a row without a ⋯ too, so roles line up down the list. A
 * row with a role puts its primary button before the role, so a list mixing invites (Resend invite)
 * and members keeps one role column.
 */
const ACTIONS_LANE_CLASS = 'flex min-w-6 shrink-0 items-center justify-end gap-2'

interface MemberRowProps {
  /** The person's name; falls back to the email. */
  name?: string | null
  email: string
  image?: string | null
  /** Status badges, such as Deactivated or a connection status. */
  badges?: ReactNode
  /**
   * The muted status, such as `Joined Mar 3` or `Invite pending`, after the email on the second
   * line, so the role and actions keep the row to one line in the 700px column.
   */
  status?: ReactNode
  /**
   * The role control or read-only role, in a fixed 96px slot after the status so roles line up
   * down the list. Pass `null` to hold the slot empty on a row without one.
   */
  role?: ReactNode
  /** Replaces the email under the name, such as a person's connected accounts. */
  detail?: ReactNode
  /**
   * The `primary` one shows as a bordered button (before the role, when there is one) and the rest
   * go in a ⋯ (see `SettingsRowActions`).
   * Passing the prop, even empty, reserves the actions lane, so give every row of a list that has
   * actions on some rows an array, and leave it out when the viewer can act on none.
   */
  actions?: RowAction[]
  /** Opens the person's page; the row is then one link and its actions live there. */
  href?: string
  /**
   * Holds an empty actions lane after the role on an `href` row, so its role lines up with rows
   * of the same list that carry a ⋯ (pending invites).
   */
  reserveActionsLane?: boolean
  /** Opens the person in place (a subview); `actions` then go in the row's one trailing ⋯. */
  onOpen?: () => void
  /**
   * The person's page on a row that keeps its own controls (a role dropdown, a ⋯): the name links
   * there instead of the whole row.
   */
  nameHref?: string
}

/**
 * The one person row for every people list in settings (teammates, organization members,
 * workspace people, connection requests, grant members, admin users): a 24px avatar, name over
 * email and status, status badges, the row's primary button, the role in a fixed 96px slot, then
 * a ⋯ in a fixed lane. With `href` the whole row opens the person instead.
 */
export function MemberRow({
  name,
  email,
  image,
  badges,
  status,
  role,
  detail,
  actions,
  href,
  reserveActionsLane,
  onOpen,
  nameHref,
}: MemberRowProps) {
  const displayName = name || email
  const primary =
    role === undefined
      ? undefined
      : actions?.find((action) => action.primary && !action.destructive)
  const laneActions = primary ? actions?.filter((action) => action !== primary) : actions
  const metadata =
    badges || role !== undefined ? (
      <>
        {badges}
        {primary && <RowPrimaryAction action={primary} subject={email} />}
        {role !== undefined && <span className={ROLE_SLOT_CLASS}>{role}</span>}
        {href && reserveActionsLane && <span className={ACTIONS_LANE_CLASS} aria-hidden />}
      </>
    ) : undefined
  const subtitle = detail ?? (displayName === email ? undefined : email)
  const shared = {
    leading: <Avatar size='sm' name={displayName} src={image ?? null} aria-hidden />,
    title: nameHref ? (
      <Link
        href={nameHref}
        prefetch={false}
        className='block min-w-0 hover:underline focus-visible:underline'
      >
        <OverflowText label={displayName} focusTarget='nearest-interactive' />
      </Link>
    ) : (
      displayName
    ),
    detail:
      status == null ? (
        subtitle
      ) : subtitle == null ? (
        status
      ) : (
        <span className='flex min-w-0 items-center gap-1'>
          <span className='max-w-full min-w-0 shrink-0 truncate'>{subtitle}</span>
          <span className='min-w-0 truncate'>
            {'\u00b7 '}
            {status}
          </span>
        </span>
      ),
    textMetadata: metadata,
  }

  if (href) return <ActivityRow {...shared} render={<Link href={href} prefetch={false} />} />
  if (onOpen)
    return (
      <ActivityRow
        {...shared}
        onOpen={onOpen}
        actions={
          laneActions && laneActions.length > 0 ? (
            <SettingsRowActions actions={laneActions} subject={email} />
          ) : undefined
        }
      />
    )

  return (
    <ActivityRow
      {...shared}
      readOnly
      actions={
        laneActions && (
          <span className={ACTIONS_LANE_CLASS}>
            {laneActions.length > 0 && <SettingsRowActions actions={laneActions} subject={email} />}
          </span>
        )
      }
    />
  )
}
