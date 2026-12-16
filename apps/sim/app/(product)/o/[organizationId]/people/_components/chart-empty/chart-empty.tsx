import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'

interface NoReportingLinesProps {
  /** The viewer's own provisioning settings, when they may open them. */
  provisioningHref?: string
}

/** An organization with no reporting line yet: an admin is pointed at provisioning. */
export function NoReportingLines({ provisioningHref }: NoReportingLinesProps) {
  return provisioningHref ? (
    <EmptyState
      title='No reporting lines yet'
      description='Connect your identity provider to bring in managers, titles and departments'
      action={
        <Button variant='outline' href={provisioningHref}>
          Set up provisioning
        </Button>
      }
    />
  ) : (
    <EmptyState
      title='No reporting lines yet'
      description='An organization admin can connect your directory to add managers and teams'
    />
  )
}

interface OutsideChartProps {
  /** Their name, or none when it is the viewer's own place. */
  name?: string
  profileHref: string
  /** Centers the chart on the first top-level team, when there is one. */
  onExplore?: () => void
}

/** Someone with no manager and no reports, in an organization that has reporting lines. */
export function OutsideChart({ name, profileHref, onExplore }: OutsideChartProps) {
  return (
    <EmptyState
      title={name ? `${name} has no reporting lines yet` : 'You have no reporting lines yet'}
      description='Explore a team to see how your organization fits together'
      action={
        <>
          <Button href={profileHref}>View profile</Button>
          {onExplore && (
            <Button variant='outline' onClick={onExplore}>
              Explore a team
            </Button>
          )}
        </>
      }
    />
  )
}

interface PersonUnavailableProps {
  /** Returns to the viewer's own place, when the missing person was someone else. */
  onMyPosition?: () => void
}

/** The person the link names is not in the chart: they left, or the link is out of date. */
export function PersonUnavailable({ onMyPosition }: PersonUnavailableProps) {
  return (
    <EmptyState
      title='This person isn’t in the org chart'
      description='They may have left the organization, or the link may be out of date'
      action={
        onMyPosition && (
          <Button variant='outline' onClick={onMyPosition}>
            My position
          </Button>
        )
      }
    />
  )
}
