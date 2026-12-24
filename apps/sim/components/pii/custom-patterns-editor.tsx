'use client'

import { Button, Chip, ChipInput } from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import type { CustomPiiPattern } from '@/lib/guardrails/pii-entities'
import { validateRegexPattern } from '@/lib/guardrails/validate-regex'

/** Matches the `.max(20)` bound on `customPatterns` in the boundary contract. */
const MAX_PATTERNS = 20

interface CustomPatternsEditorProps {
  patterns: CustomPiiPattern[]
  onChange: (patterns: CustomPiiPattern[]) => void
}

/**
 * Editor for user-supplied custom regex patterns. Each row is a name label, the
 * regex (validated inline for syntax only), and the verbatim replacement token
 * that matches are redacted to. Shared by the Data Retention settings and any
 * other PII-policy surface.
 *
 * Syntax is the only check because these patterns execute in Presidio, not in
 * this process — see `validateRegexPattern` for why a backtracking screen here
 * was removed rather than kept.
 */
export function CustomPatternsEditor({ patterns, onChange }: CustomPatternsEditorProps) {
  function updateRow(index: number, patch: Partial<CustomPiiPattern>) {
    onChange(patterns.map((pattern, i) => (i === index ? { ...pattern, ...patch } : pattern)))
  }

  function removeRow(index: number) {
    onChange(patterns.filter((_, i) => i !== index))
  }

  function addRow() {
    if (patterns.length >= MAX_PATTERNS) return
    onChange([...patterns, { name: '', regex: '', replacement: '' }])
  }

  return (
    <div className='flex flex-col gap-2'>
      {patterns.map((pattern, index) => {
        const validation = pattern.regex.length > 0 ? validateRegexPattern(pattern.regex) : null
        const error = validation && !validation.valid ? validation.error : undefined
        return (
          <div key={index} className='flex flex-col gap-1'>
            <div className='flex items-start gap-2'>
              <ChipInput
                aria-label='Name'
                placeholder='Employee ID'
                value={pattern.name}
                onChange={(e) => updateRow(index, { name: e.target.value })}
                className='w-[26%]'
              />
              <ChipInput
                aria-label='Pattern'
                placeholder='EMP-\d{6}'
                value={pattern.regex}
                onChange={(e) => updateRow(index, { regex: e.target.value })}
                inputClassName='font-mono'
                error={Boolean(error)}
                className='flex-1'
              />
              <ChipInput
                aria-label='Replacement'
                placeholder='EMPLOYEE_ID'
                value={pattern.replacement}
                onChange={(e) => updateRow(index, { replacement: e.target.value })}
                className='w-[26%]'
              />
              <Button
                type='button'
                variant='quiet'
                size='icon'
                aria-label='Remove pattern'
                onClick={() => removeRow(index)}
                destructiveHover
              >
                <Trash className='size-4' />
              </Button>
            </div>
            {error && (
              <span role='alert' className='text-caption text-[var(--text-error)]'>
                {error}
              </span>
            )}
          </div>
        )
      })}
      <Chip leftIcon={Plus} onClick={addRow} disabled={patterns.length >= MAX_PATTERNS}>
        Add pattern
      </Chip>
    </div>
  )
}
