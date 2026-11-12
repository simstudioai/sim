'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { Modal } from '@sim/emcn/modal'
import { SettingsRow, SettingsSection } from '@sim/emcn/settings-section'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { useKnowledgeGraphs } from '@/app/(product)/_lib/shared/knowledge-graphs'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

export default function KnowledgeGraphsSection({ organization }: SettingsSectionProps) {
  const graphs = useKnowledgeGraphs(organization.organization.id)
  const [creating, setCreating] = useState(false)
  return (
    <>
      <SettingsPageHeader />
      <SettingsSection title='Your graphs'>
        {graphs.status === 'error' ? (
          <FailureNotice
            message={graphs.error ?? 'Failed to load knowledge graphs'}
            onRetry={graphs.retry}
          />
        ) : graphs.status === 'pending' ? null : (
          graphs.graphs.map((graph) => (
            <SettingsRow
              key={graph.key}
              leading={<Icon name='I004' />}
              label={graph.name}
              description={graph.description}
            >
              {graph.active ? (
                <StatusTag label='Active' intent='success' />
              ) : (
                <Button
                  size='compact'
                  disabled={graphs.selecting || creating}
                  onClick={() => graphs.makeActive(graph.id)}
                >
                  Make active
                </Button>
              )}
            </SettingsRow>
          ))
        )}
        <SettingsRow
          label='New knowledge graph'
          description='New chats use the active graph; existing chats keep theirs'
        >
          <Button
            size='compact'
            icon='I074'
            disabled={graphs.status !== 'success' || graphs.selecting}
            onClick={() => setCreating(true)}
          >
            New graph
          </Button>
        </SettingsRow>
      </SettingsSection>
      <Modal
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
      </Modal>
    </>
  )
}
