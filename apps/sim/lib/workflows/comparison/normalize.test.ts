/**
 * Tests for workflow normalization utilities
 */
import { describe, expect, it } from 'vitest'
import {
  filterSubBlockIds,
  normalizedStringify,
  normalizeTriggerConfigValues,
  normalizeValue,
  sortEdges,
} from './normalize'

describe('Workflow Normalization Utilities', () => {
  describe('normalizeValue', () => {
    it.concurrent('should handle arrays by normalizing each element', () => {
      const input = [
        { b: 2, a: 1 },
        { d: 4, c: 3 },
      ]
      const result = normalizeValue(input)

      expect(result).toEqual([
        { a: 1, b: 2 },
        { c: 3, d: 4 },
      ])
    })

    it.concurrent('should recursively normalize nested objects', () => {
      const input = {
        outer: {
          z: 1,
          a: {
            y: 2,
            b: 3,
          },
        },
        first: 'value',
      }
      const result = normalizeValue(input) as {
        first: string
        outer: { z: number; a: { y: number; b: number } }
      }

      expect(Object.keys(result)).toEqual(['first', 'outer'])
      expect(Object.keys(result.outer)).toEqual(['a', 'z'])
      expect(Object.keys(result.outer.a)).toEqual(['b', 'y'])
    })
  })

  describe('normalizedStringify', () => {
    it.concurrent('preserves own __proto__ data at every nesting depth in canonical JSON', () => {
      const input = JSON.parse(
        '{"__proto__":null,"items":[{"ordinary":2,"__proto__":{"answer":1}}]}'
      )
      expect(normalizedStringify(input)).toBe(
        '{"__proto__":null,"items":[{"__proto__":{"answer":1},"ordinary":2}]}'
      )
      expect(normalizedStringify(input)).not.toBe(normalizedStringify({ items: [{ ordinary: 2 }] }))
    })
  })

  describe('sortEdges', () => {
    it.concurrent('should not mutate the original array', () => {
      const edges = [
        { source: 'c', target: 'd' },
        { source: 'a', target: 'b' },
      ]
      const originalFirst = edges[0]
      sortEdges(edges)

      expect(edges[0]).toBe(originalFirst)
    })
  })

  describe('filterSubBlockIds', () => {
    it.concurrent('should exclude exact SYSTEM_SUBBLOCK_IDS', () => {
      const ids = ['signingSecret', 'samplePayload', 'triggerInstructions', 'botToken']
      const result = filterSubBlockIds(ids)
      expect(result).toEqual(['botToken', 'signingSecret'])
    })

    it.concurrent('should exclude namespaced SYSTEM_SUBBLOCK_IDS (prefix matching)', () => {
      const ids = [
        'signingSecret',
        'samplePayload_slack_webhook',
        'triggerInstructions_slack_webhook',
        'webhookUrlDisplay_slack_webhook',
        'botToken',
      ]
      const result = filterSubBlockIds(ids)
      expect(result).toEqual(['botToken', 'signingSecret'])
    })

    it.concurrent('should exclude exact TRIGGER_RUNTIME_SUBBLOCK_IDS', () => {
      const ids = ['webhookId', 'triggerPath', 'triggerConfig', 'triggerId', 'signingSecret']
      const result = filterSubBlockIds(ids)
      expect(result).toEqual(['signingSecret'])
    })

    it.concurrent('should not exclude IDs that merely contain a system ID substring', () => {
      const ids = ['mySamplePayload', 'notSamplePayload']
      const result = filterSubBlockIds(ids)
      expect(result).toEqual(['mySamplePayload', 'notSamplePayload'])
    })

    it.concurrent('should exclude synthetic tool-input subBlock IDs', () => {
      const ids = [
        'toolConfig',
        'toolConfig-tool-0-query',
        'toolConfig-tool-0-url',
        'toolConfig-tool-1-status',
        'systemPrompt',
      ]
      const result = filterSubBlockIds(ids)
      expect(result).toEqual(['systemPrompt', 'toolConfig'])
    })
  })

  describe('normalizeTriggerConfigValues', () => {
    it.concurrent(
      'should return subBlocks unchanged when triggerConfig value is not an object',
      () => {
        const subBlocks = {
          triggerConfig: { id: 'triggerConfig', type: 'short-input', value: 'string-value' },
          signingSecret: { id: 'signingSecret', type: 'short-input', value: null },
        }
        const result = normalizeTriggerConfigValues(subBlocks)
        expect(result).toEqual(subBlocks)
      }
    )

    it.concurrent('should populate null individual fields from triggerConfig', () => {
      const subBlocks = {
        triggerConfig: {
          id: 'triggerConfig',
          type: 'short-input',
          value: { signingSecret: 'secret123', botToken: 'token456' },
        },
        signingSecret: { id: 'signingSecret', type: 'short-input', value: null },
        botToken: { id: 'botToken', type: 'short-input', value: null },
      }
      const result = normalizeTriggerConfigValues(subBlocks)
      expect((result.signingSecret as Record<string, unknown>).value).toBe('secret123')
      expect((result.botToken as Record<string, unknown>).value).toBe('token456')
    })

    it.concurrent('should NOT overwrite existing non-empty individual field values', () => {
      const subBlocks = {
        triggerConfig: {
          id: 'triggerConfig',
          type: 'short-input',
          value: { signingSecret: 'old-secret' },
        },
        signingSecret: { id: 'signingSecret', type: 'short-input', value: 'user-edited-secret' },
      }
      const result = normalizeTriggerConfigValues(subBlocks)
      expect((result.signingSecret as Record<string, unknown>).value).toBe('user-edited-secret')
    })
  })
})
