import { describe, expect, it } from 'vitest'
import { auditedDestination } from '@/ee/data-drains/application/destination-audit'

describe('auditedDestination', () => {
  it('keeps a token in a webhook URL out of the entry', () => {
    expect(
      auditedDestination('webhook', {
        url: 'https://user:pass@hooks.example.com/services/path-token?key=query-token',
      })
    ).toEqual({ url: 'https://hooks.example.com' })
  })

  it('leaves out settings it does not name', () => {
    expect(
      auditedDestination('s3', { bucket: 'logs', region: 'us-east-1', secretAccessKey: 'secret' })
    ).toEqual({ bucket: 'logs', region: 'us-east-1', prefix: null, endpoint: null })
  })
})
