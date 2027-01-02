import { describe, expect, it } from 'vitest'
import { freshdeskUrl, parseFreshdeskId } from '@/tools/freshdesk/utils'

describe('freshdeskUrl', () => {
  it.each([
    'acme.freshdesk.com.evil.example',
    'evil.example/.freshdesk.com',
    'evil.example#.freshdesk.com',
    'user@acme.freshdesk.com',
    'acme.freshdesk.com:8443',
    'acme.freshdesk.com/evil',
    'nested.acme.freshdesk.com',
    'http://acme.freshdesk.com',
    'support.acme.example',
    'freshdesk.com',
    '',
  ])('refuses to send the API key to %s', (domain) => {
    expect(() => freshdeskUrl(domain, '/tickets')).toThrow('Freshdesk domain')
  })

  it('accepts a pasted account address', () => {
    expect(freshdeskUrl(' https://Acme-Help.freshdesk.com/ ', '/tickets')).toBe(
      'https://acme-help.freshdesk.com/api/v2/tickets'
    )
  })
})

describe('parseFreshdeskId', () => {
  it.each([
    ['#12', '12'],
    [12, '12'],
  ])('reads %s as the number the API takes', (value, id) => {
    expect(parseFreshdeskId(value)).toBe(id)
  })

  it.each(['..', '12/../13', '12?x=1', 'INC-12', '0', '', {}, null])(
    'refuses %s in a path',
    (value) => {
      expect(parseFreshdeskId(value)).toBeNull()
    }
  )
})
