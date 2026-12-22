'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { FailureNotice } from '@sim/emcn/status'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { useKnowledgeGraphs } from '@/app/(product)/_lib/data/knowledge-graphs'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

export default function KnowledgeGraphsSection({ organization }: SettingsSectionProps) {
  const graphs = useKnowledgeGraphs(organization.organization.id)
  const [creating, setCreating] = useState(false)
  return (
    <>
      <SettingsPageHeader
        actions={
          <Button
            iconLeft='I074'
            disabled={graphs.status !== 'success' || graphs.selecting}
            onClick={() => setCreating(true)}
          >
            Create graph
          </Button>
        }
      />
      {graphs.status === 'error' && (
        <FailureNotice
          message={graphs.error ?? 'Failed to load knowledge graphs'}
          onRetry={graphs.retry}
        />
      )}
      {graphs.status === 'success' && (
        <SettingsList title='Your graphs' empty='No graphs yet'>
          {graphs.graphs.map((graph) => (
            <ActivityRow
              key={graph.key}
              density='comfortable'
              readOnly
              leading={<Icon name='I004' />}
              title={graph.name}
              detail={graph.description}
              textMetadata={graph.active ? 'Active' : undefined}
              actions={
                graph.active ? undefined : (
                  <Button
                    iconLeft='I072'
                    disabled={graphs.selecting || creating}
                    onClick={() => graphs.makeActive(graph.id)}
                  >
                    Make active
                  </Button>
                )
              }
            />
          ))}
        </SettingsList>
      )}
      <Dialog
        open={creating}
        onOpenChange={setCreating}
        variant='form'
        title='New knowledge graph'
        confirmLabel='Create and activate'
        onConfirm={(values) => {
          const name = values.get('name')
          return graphs.create(typeof name === 'string' ? name.trim() : '')
        }}
      >
        <TextField
          label='Name'
          name='name'
          placeholder='e.g. Fresh exploration'
          maxLength={graphs.nameMaxLength}
          required
          pattern={'.*\\S.*'}
        />
      </Dialog>
    </>
  )
}
