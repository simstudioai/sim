import { describe, expect, it } from 'vitest'
import { chatTurnSurface, isPersonWorkflowRun } from '@/lib/organizations/member-activity/record'

describe('which uses count as whose', () => {
  it.each([
    [true, 'manual', true],
    [true, 'api', true],
    [true, 'workflow', false],
    [true, 'schedule', false],
    [true, 'webhook', false],
    [false, 'manual', false],
    [false, 'api', false],
  ] as const)(
    'a run acting as its person=%s with trigger %s counts: %s',
    (asPerson, trigger, counts) => {
      expect(isPersonWorkflowRun(asPerson, trigger)).toBe(counts)
    }
  )

  it.each([
    [true, 'assistant', 'assistant'],
    [true, 'agent', 'agent'],
    [true, 'plan', 'agent'],
    [true, undefined, 'agent'],
    [false, 'assistant', 'agent'],
  ] as const)(
    'an organization chat=%s in mode %s counts as %s',
    (organizationChat, mode, surface) => {
      expect(chatTurnSurface(organizationChat, mode)).toBe(surface)
    }
  )
})
