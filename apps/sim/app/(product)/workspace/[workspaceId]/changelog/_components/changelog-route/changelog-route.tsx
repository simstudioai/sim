'use client'

import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { workspacePath } from '@/lib/navigation/paths'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import type { ChangelogData } from '@/app/(product)/_lib/shared/workspace-records'
import { ChangelogFeed } from '@/app/(product)/workspace/[workspaceId]/changelog/_components/changelog-feed/changelog-feed'

interface ChangelogRouteProps {
  data: ChangelogData
}

/** The example history. Example time is fixed, so its age holds; live data refreshes itself. */
export function ChangelogRoute({ data }: ChangelogRouteProps) {
  const hrefFor = usePlatformHref()
  return (
    <NuqsAdapter>
      <ChangelogFeed
        data={data}
        empty={{
          title: 'No changes yet',
          description: 'Approved issues appear here once their changes are applied.',
          action: {
            label: 'View issues',
            href: hrefFor(workspacePath(data.workspace.id, 'issues')),
          },
        }}
      />
    </NuqsAdapter>
  )
}
