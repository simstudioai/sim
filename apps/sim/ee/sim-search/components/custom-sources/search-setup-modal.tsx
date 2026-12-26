'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import {
  type CustomSearchCheck,
  customSearchSetupSchema,
  type CustomSearchState,
  type CustomSearchTrial,
} from '@/lib/api/contracts/custom-search-setup'
import { useSaveCustomSourceSearch } from '@/ee/sim-search/hooks/custom-sources'

/** What went wrong first in a trial, in the order the setup runs. */
function trialProblem(trial: CustomSearchTrial): string | null {
  for (const type of trial.recordTypes) {
    const checks: (CustomSearchCheck | undefined)[] = [...type.searches, type.list, type.read]
    const failed =
      checks.find((check) => check?.status === 'failed') ??
      (type.passes ? undefined : checks.find((check) => check?.status === 'unconfirmed'))
    if (failed) return `${type.name}: ${failed.message ?? 'nothing was found'}`
  }
  return null
}

interface SearchSetupModalProps {
  organizationId: string
  sourceId: string
  search: CustomSearchState
  onClose: () => void
}

function parseSetup(text: string) {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { problem: 'This is not valid JSON.' }
  }
  const parsed = customSearchSetupSchema.safeParse(value)
  if (parsed.success) return { setup: parsed.data }
  const [issue] = parsed.error.issues
  return { problem: [issue?.path.join('.'), issue?.message].filter(Boolean).join(': ') }
}

/** The setup itself, for an admin who would rather write it than ask for it in a chat. */
export function SearchSetupModal({
  organizationId,
  sourceId,
  search,
  onClose,
}: SearchSetupModalProps) {
  const save = useSaveCustomSourceSearch(organizationId, sourceId)
  const [initial] = useState(search)
  const [text, setText] = useState(() => {
    const setup = initial.setup ?? initial.preset
    return setup ? JSON.stringify(setup, null, 2) : ''
  })
  const [words, setWords] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const queries = words
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)

  const edited = () => {
    setProblem(null)
    save.reset()
  }
  const close = () => {
    if (!save.isPending) onClose()
  }
  const submit = () => {
    const { setup, problem: invalid } = parseSetup(text)
    if (!setup) return setProblem(invalid ?? null)
    save.mutate(
      { setup, queries, expectedRevision: initial.revision },
      {
        onSuccess: (result) => {
          if (result.saved) onClose()
          else setProblem(trialProblem(result.trial) ?? 'These searches found nothing.')
        },
      }
    )
  }

  return (
    <ChipModal
      open
      size='lg'
      dismissDisabled={save.isPending}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      srTitle='Edit search details'
    >
      <ChipModalHeader onClose={close}>Edit search details</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='textarea'
          title='Setup'
          mono
          minHeight={320}
          value={text}
          disabled={save.isPending}
          onChange={(value) => {
            edited()
            setText(value)
          }}
        />
        <ChipModalField
          type='input'
          title='Words to test with'
          hint='Up to 3, separated by commas. Together they must find every record type with your account.'
          value={words}
          disabled={save.isPending}
          onChange={(value) => {
            edited()
            setWords(value)
          }}
        />
        <ChipModalError>{problem ?? save.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        primaryAction={{
          label: save.isPending ? 'Testing' : 'Test and save',
          disabled: save.isPending || !text.trim() || queries.length === 0 || queries.length > 3,
          onClick: submit,
        }}
      />
    </ChipModal>
  )
}
