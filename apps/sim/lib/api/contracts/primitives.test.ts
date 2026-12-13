import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  customPatternSchema,
  isCanonicalBase64,
  optionalNumberQuerySchema,
  piiStagePolicySchema,
  piiStagesSchema,
  privateSecretProvenanceBundleSchema,
  resolvedSecretTraceProvenanceSchema,
  withMissingFieldMessage,
  workspaceFileNameSchema,
} from '@/lib/api/contracts/primitives'

describe('workspaceFileNameSchema', () => {
  it.each([undefined, '', '   ', '.', '..', 'folder/report.pdf', 'folder\\report.pdf'])(
    'rejects invalid file name %j',
    (name) => {
      expect(workspaceFileNameSchema.safeParse(name).success).toBe(false)
    }
  )
})

describe('isCanonicalBase64', () => {
  it.each(['', 'TQ==', 'TWE=', 'TWFu', 'AAEC/w=='])('accepts canonical base64 %j', (value) => {
    expect(isCanonicalBase64(value)).toBe(true)
  })

  it.each(['TQ', 'TQ=', 'TQ===', 'T=Q=', 'TQ==\n', 'TR==', 'TWF='])(
    'rejects malformed or non-canonical base64 %j',
    (value) => {
      expect(isCanonicalBase64(value)).toBe(false)
    }
  )
})

describe('customPatternSchema', () => {
  it('rejects a syntactically invalid regex at the boundary (not just in the editor)', () => {
    const parsed = customPatternSchema.safeParse({ name: 'bad', regex: '(', replacement: '' })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0].path).toEqual(['regex'])
    }
  })

  it('no longer screens for catastrophic backtracking, which never worked here', () => {
    // This used to reject `(a+)+$` via `safe-regex2`. The screen was removed:
    // it caught that shape but passed `a*a*b`, which is just as catastrophic,
    // so it only ever deterred the obvious spelling of a misconfiguration a
    // user can inflict on their own workspace. It also rejected valid patterns
    // (lookbehind, optional groups) that Presidio accepts.
    //
    // These patterns run in Presidio, not in this process, so they cannot
    // stall this event loop; Presidio's own timeout is the bound. In-process
    // matching uses `compileLinearRegex`, which cannot backtrack at all.
    for (const regex of ['(a+)+$', 'a*a*b', '(?<=id: )\\w+']) {
      expect(
        customPatternSchema.safeParse({ name: 'p', regex, replacement: '' }).success,
        `pattern ${regex} should be accepted`
      ).toBe(true)
    }
  })
})

describe('piiStagePolicySchema', () => {
  it('allows an enabled stage with only custom patterns (no entity types)', () => {
    const parsed = piiStagePolicySchema.safeParse({
      enabled: true,
      entityTypes: [],
      customPatterns: [{ name: 'Ticket', regex: 'TCK-\\d+', replacement: '<TICKET>' }],
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects an enabled stage with no entity types and no custom patterns', () => {
    const parsed = piiStagePolicySchema.safeParse({ enabled: true, entityTypes: [] })
    expect(parsed.success).toBe(false)
  })
})

describe('piiStagesSchema', () => {
  it('keeps custom patterns on blockOutputs while stripping NER, staying enabled', () => {
    const parsed = piiStagesSchema.parse({
      input: { enabled: false, entityTypes: [] },
      blockOutputs: {
        enabled: true,
        entityTypes: ['PERSON', 'EMAIL_ADDRESS'],
        customPatterns: [{ name: 'Ticket', regex: 'TCK-\\d+', replacement: '<TICKET>' }],
      },
      logs: { enabled: false, entityTypes: [] },
    })
    expect(parsed.blockOutputs.entityTypes).toEqual(['EMAIL_ADDRESS'])
    expect(parsed.blockOutputs.customPatterns).toEqual([
      { name: 'Ticket', regex: 'TCK-\\d+', replacement: '<TICKET>' },
    ])
    expect(parsed.blockOutputs.enabled).toBe(true)
  })

  it('keeps blockOutputs enabled when only custom patterns survive the NER strip', () => {
    const parsed = piiStagesSchema.parse({
      input: { enabled: false, entityTypes: [] },
      blockOutputs: {
        enabled: true,
        entityTypes: ['PERSON'],
        customPatterns: [{ name: 'Ticket', regex: 'TCK-\\d+', replacement: '<TICKET>' }],
      },
      logs: { enabled: false, entityTypes: [] },
    })
    expect(parsed.blockOutputs.entityTypes).toEqual([])
    expect(parsed.blockOutputs.enabled).toBe(true)
  })
})

describe('resolvedSecretTraceProvenanceSchema', () => {
  it('rejects entries on an incomplete envelope', () => {
    expect(
      resolvedSecretTraceProvenanceSchema.safeParse({
        version: 1,
        complete: false,
        entries: [{ name: 'TOKEN', encryptedValue: 'encrypted-token' }],
      }).success
    ).toBe(false)
  })

  it('rejects an aggregate envelope larger than the provenance budget', () => {
    const encryptedValue = 'a'.repeat(4_300_000)
    expect(
      resolvedSecretTraceProvenanceSchema.safeParse({
        version: 1,
        complete: true,
        entries: [{ encryptedValue }, { encryptedValue }],
      }).success
    ).toBe(false)
  })
})

describe('privateSecretProvenanceBundleSchema', () => {
  const selection = {
    key: '[0,"column-1"]',
    provenance: {
      version: 1 as const,
      complete: true,
      entries: [{ name: 'TOKEN', encryptedValue: 'encrypted-token' }],
    },
  }

  it('rejects selections on an incomplete bundle', () => {
    expect(
      privateSecretProvenanceBundleSchema.safeParse({
        version: 1,
        complete: false,
        selections: [selection],
      }).success
    ).toBe(false)
  })

  it('rejects duplicate selection keys', () => {
    expect(
      privateSecretProvenanceBundleSchema.safeParse({
        version: 1,
        complete: true,
        selections: [selection, selection],
      }).success
    ).toBe(false)
  })
})

describe('withMissingFieldMessage', () => {
  const base = z.string().min(1, 'Description is required').max(8, 'Description is too long')
  const retrofitted = withMissingFieldMessage(base, 'Description is required')

  it('preserves the checks the source schema carried', () => {
    expect(retrofitted.safeParse('').error?.issues[0]?.message).toBe('Description is required')
    expect(retrofitted.safeParse('a'.repeat(9)).error?.issues[0]?.message).toBe(
      'Description is too long'
    )
    expect(retrofitted.safeParse('ok').success).toBe(true)
  })
})

describe('optionalNumberQuerySchema', () => {
  it('keeps a real numeric bound, including an explicit zero', () => {
    expect(optionalNumberQuerySchema.parse('0')).toBe(0)
    expect(optionalNumberQuerySchema.parse('2.5')).toBe(2.5)
    expect(optionalNumberQuerySchema.parse(7)).toBe(7)
  })

  it('drops an omitted or present-but-empty value', () => {
    expect(optionalNumberQuerySchema.parse(undefined)).toBeUndefined()
    expect(optionalNumberQuerySchema.parse('')).toBeUndefined()
    expect(optionalNumberQuerySchema.parse('   ')).toBeUndefined()
  })

  /**
   * `z.coerce.number()` reads `null` as `0`, which would turn a client that
   * spells an unset bound as `null` into a caller asking a cost question.
   */
  it('drops null rather than coercing it to a zero bound', () => {
    expect(optionalNumberQuerySchema.parse(null)).toBeUndefined()
  })
})
