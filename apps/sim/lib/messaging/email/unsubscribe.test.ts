import { sha256Hex } from '@sim/security/hash'
import { databaseMock, resetEnvMock, setEnv } from '@sim/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

beforeAll(() => {
  setEnv({ BETTER_AUTH_SECRET: 'test-secret-key' })
})

afterAll(resetEnvMock)

const mockDb = databaseMock.db as Record<string, ReturnType<typeof vi.fn>>

import {
  generateUnsubscribeToken,
  isUnsubscribed,
  updateEmailPreferences,
  verifyUnsubscribeToken,
} from '@/lib/messaging/email/unsubscribe'

describe('unsubscribe utilities', () => {
  const testEmail = 'test@example.com'
  const testEmailType = 'marketing'

  describe('verifyUnsubscribeToken', () => {
    const DAY = 24 * 60 * 60 * 1000
    const INVALID = { valid: false, reason: 'invalid' }
    const sentAt = Date.parse('2027-01-10T12:00:00Z')
    /** Links mailed before issue times existed: `salt:hash` and `salt:hash:type`. */
    const legacyTwoPart = `abc123:${sha256Hex(`${testEmail}:abc123:test-secret-key`)}`
    const legacyThreePart = `abc123:${sha256Hex(`${testEmail}:abc123:updates:test-secret-key`)}:updates`

    it('accepts a link for its address and type throughout its 60 days', () => {
      const token = generateUnsubscribeToken(testEmail, 'updates', sentAt)
      for (const at of [sentAt, sentAt + 30 * DAY, sentAt + 60 * DAY - 1000]) {
        expect(verifyUnsubscribeToken(testEmail, token, at)).toEqual({
          valid: true,
          emailType: 'updates',
        })
      }
    })

    it('reports a link older than 60 days as expired', () => {
      const token = generateUnsubscribeToken(testEmail, testEmailType, sentAt)
      expect(verifyUnsubscribeToken(testEmail, token, sentAt + 60 * DAY + 1000)).toEqual({
        valid: false,
        reason: 'expired',
      })
    })

    it('rejects a link dated in the future', () => {
      const token = generateUnsubscribeToken(testEmail, testEmailType, sentAt + DAY)
      expect(verifyUnsubscribeToken(testEmail, token, sentAt)).toEqual(INVALID)
    })

    it('rejects a link whose issue time, type or nonce was changed', () => {
      const token = generateUnsubscribeToken(testEmail, testEmailType, sentAt)
      const [version, issuedAt, emailType, nonce, mac] = token.split(':')
      const later = String(Number(issuedAt) + (90 * DAY) / 1000)
      for (const tampered of [
        [version, later, emailType, nonce, mac],
        [version, issuedAt, 'transactional', nonce, mac],
        [version, issuedAt, emailType, `${nonce}0`, mac],
      ]) {
        expect(
          verifyUnsubscribeToken(testEmail, tampered.join(':'), sentAt + 90 * DAY)
        ).toMatchObject({ valid: false, reason: 'invalid' })
      }
    })

    it('rejects a link for another address', () => {
      const token = generateUnsubscribeToken(testEmail, testEmailType, sentAt)
      expect(verifyUnsubscribeToken('wrong@example.com', token, sentAt)).toEqual(INVALID)
    })

    it('never mints two equal links for the same address, type and second', () => {
      expect(generateUnsubscribeToken(testEmail, testEmailType, sentAt)).not.toBe(
        generateUnsubscribeToken(testEmail, testEmailType, sentAt)
      )
    })

    it('honors links mailed before issue times existed until March 1, 2027', () => {
      const beforeCutoff = Date.parse('2027-02-28T23:59:59Z')
      expect(verifyUnsubscribeToken(testEmail, legacyTwoPart, beforeCutoff)).toEqual({
        valid: true,
        emailType: 'marketing',
      })
      expect(verifyUnsubscribeToken(testEmail, legacyThreePart, beforeCutoff)).toEqual({
        valid: true,
        emailType: 'updates',
      })

      const afterCutoff = Date.parse('2027-03-01T00:00:00Z')
      for (const token of [legacyTwoPart, legacyThreePart]) {
        expect(verifyUnsubscribeToken(testEmail, token, afterCutoff)).toEqual({
          valid: false,
          reason: 'expired',
        })
      }
    })

    it('rejects a legacy link for another address', () => {
      expect(verifyUnsubscribeToken('wrong@example.com', legacyThreePart, sentAt)).toEqual(INVALID)
    })

    it('rejects malformed tokens', () => {
      for (const token of [
        '',
        'single-part',
        'too:many:parts:here:invalid:x',
        ':empty:parts:',
        'v2:notanumber:marketing:abc:def',
        'v2::marketing:abc:def',
      ]) {
        expect(verifyUnsubscribeToken(testEmail, token, sentAt)).toEqual({
          valid: false,
          reason: 'invalid',
        })
      }
    })
  })

  describe('updateEmailPreferences', () => {
    it('should merge with existing preferences', async () => {
      const userId = 'user-123'
      const existingPrefs = { unsubscribeAll: false, unsubscribeUpdates: true }

      mockDb.select.mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ id: userId }]),
          }),
        }),
      })

      mockDb.select.mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ emailPreferences: existingPrefs }]),
          }),
        }),
      })

      const mockInsertValues = vi.fn().mockReturnValue({
        onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
      })
      mockDb.insert.mockReturnValue({
        values: mockInsertValues,
      })

      await updateEmailPreferences(testEmail, { unsubscribeMarketing: true })

      expect(mockInsertValues).toHaveBeenCalledWith(
        expect.objectContaining({
          emailPreferences: {
            unsubscribeAll: false,
            unsubscribeUpdates: true,
            unsubscribeMarketing: true,
          },
        })
      )
    })
  })

  describe('isUnsubscribed', () => {
    it('should return true when unsubscribeAll is true', async () => {
      mockDb.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ emailPreferences: { unsubscribeAll: true } }]),
            }),
          }),
        }),
      })

      const result = await isUnsubscribed(testEmail, 'marketing')

      expect(result).toBe(true)
    })

    it('should return true when specific type is unsubscribed', async () => {
      mockDb.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi
                .fn()
                .mockResolvedValue([
                  { emailPreferences: { unsubscribeMarketing: true, unsubscribeUpdates: false } },
                ]),
            }),
          }),
        }),
      })

      const resultMarketing = await isUnsubscribed(testEmail, 'marketing')
      expect(resultMarketing).toBe(true)
    })

    it('should return false on database error', async () => {
      mockDb.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockRejectedValue(new Error('Database error')),
            }),
          }),
        }),
      })

      const result = await isUnsubscribed(testEmail, 'marketing')

      expect(result).toBe(false)
    })
  })
})
