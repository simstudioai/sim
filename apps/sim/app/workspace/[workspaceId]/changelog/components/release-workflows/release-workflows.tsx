'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalHeader,
  cn,
  OverflowText,
  textLinkClass,
  titleLinkClass,
} from '@sim/emcn'
import Link from 'next/link'
import type { ChangelogReleaseWorkflow } from '@/lib/api/contracts/changelog'
import { countLabel } from '@/lib/core/utils/count-label'

interface ReleaseWorkflowsProps {
  workspaceId: string
  workflows: ChangelogReleaseWorkflow[]
}

/** "N workflows deployed" (or "changed" when some shipped no deployment), opening each workflow's version. */
export function ReleaseWorkflows({ workspaceId, workflows }: ReleaseWorkflowsProps) {
  const [open, setOpen] = useState(false)
  if (workflows.length === 0) return null
  const allDeployed = workflows.every((workflow) => workflow.deploymentVersion !== null)
  const label = `${countLabel(workflows.length, 'workflow')} ${allDeployed ? 'deployed' : 'changed'}`

  return (
    <>
      <button
        type='button'
        onClick={() => setOpen(true)}
        className={cn('w-fit text-left text-sm', textLinkClass)}
      >
        {label}
      </button>
      <ChipModal open={open} onOpenChange={setOpen} srTitle={label} size='sm'>
        <ChipModalHeader onClose={() => setOpen(false)}>{label}</ChipModalHeader>
        <ChipModalBody>
          <ul className='flex flex-col px-2'>
            {workflows.map((workflow) => (
              <li
                key={workflow.id}
                className='flex items-center gap-3 border-b border-[var(--border)] py-2.5 last:border-b-0'
              >
                <Link
                  href={`/workspace/${workspaceId}/w/${workflow.id}`}
                  className={cn('flex min-w-0 flex-1', titleLinkClass)}
                >
                  <OverflowText
                    label={workflow.name}
                    className='text-sm text-[var(--text-primary)]'
                  />
                </Link>
                <span className='shrink-0 text-sm text-[var(--text-muted)]'>
                  {workflow.deploymentVersion === null
                    ? 'Not deployed'
                    : `Version ${workflow.deploymentVersion}`}
                </span>
              </li>
            ))}
          </ul>
        </ChipModalBody>
      </ChipModal>
    </>
  )
}
