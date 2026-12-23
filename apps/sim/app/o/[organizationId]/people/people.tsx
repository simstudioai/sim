'use client'

import { Suspense, useState } from 'react'
import { ChipTabs } from '@sim/emcn'
import { RefreshCw, Users } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useQueryStates } from 'nuqs'
import { LoadingStatus } from '@/components/ui'
import { IMPORT_PEOPLE_ACTION } from '@/app/o/[organizationId]/people/columns'
import { PeopleDirectory } from '@/app/o/[organizationId]/people/people-directory'
import { PeopleImportModal } from '@/app/o/[organizationId]/people/people-import-modal'
import { peopleParsers, peopleUrlKeys } from '@/app/o/[organizationId]/people/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

const PeopleChart = dynamic(() =>
  import('@/app/o/[organizationId]/people/people-chart').then((module) => module.PeopleChart)
)
const DirectorySyncModal = dynamic(() =>
  import('@/app/o/[organizationId]/people/directory-sync-modal').then(
    (module) => module.DirectorySyncModal
  )
)
const VIEWS = [
  { value: 'chart', label: 'Org chart' },
  { value: 'directory', label: 'Directory' },
] as const

interface PeopleProps {
  organizationId: string
}

export function People({ organizationId }: PeopleProps) {
  const { viewer } = useOrganizationContext()
  const [{ view, search, department, departmentKey, panel }, setView] = useQueryStates(
    peopleParsers,
    peopleUrlKeys
  )
  const [importOpen, setImportOpen] = useState(false)
  const openSync = () => void setView({ panel: 'sync' }, { history: 'push' })
  const currentView = view ?? (search || department || departmentKey ? 'directory' : 'chart')

  const viewSwitch = (
    <ChipTabs
      aria-label='People view'
      value={currentView}
      options={VIEWS}
      onChange={(next) => void setView({ view: next }, { history: 'push' })}
    />
  )

  return (
    <Resource>
      <Resource.Header
        icon={Users}
        title='People'
        tabs={viewSwitch}
        actions={
          viewer.isAdmin
            ? [
                {
                  id: 'sync',
                  label: 'Sync directory',
                  icon: RefreshCw,
                  onSelect: openSync,
                },
                {
                  ...IMPORT_PEOPLE_ACTION,
                  id: 'import',
                  onSelect: () => setImportOpen(true),
                },
              ]
            : []
        }
      />
      {/* Without its own boundary, the chart's lazy chunk holds the page's boundary, header
          included, unhydrated, and React drops clicks on its actions until the chunk loads. */}
      {currentView === 'chart' ? (
        <Suspense fallback={<LoadingStatus>Loading org chart…</LoadingStatus>}>
          <PeopleChart organizationId={organizationId} />
        </Suspense>
      ) : (
        <PeopleDirectory organizationId={organizationId} />
      )}
      {importOpen && !panel && viewer.isAdmin && (
        <PeopleImportModal organizationId={organizationId} onClose={() => setImportOpen(false)} />
      )}
      {panel === 'sync' && viewer.isAdmin && (
        <Suspense fallback={null}>
          <DirectorySyncModal
            key={organizationId}
            organizationId={organizationId}
            onClose={() => void setView({ panel: null })}
          />
        </Suspense>
      )}
    </Resource>
  )
}
