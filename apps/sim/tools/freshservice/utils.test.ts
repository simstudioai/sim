import { describe, expect, it } from 'vitest'
import { freshserviceUrl, parseFreshserviceId } from '@/tools/freshservice/utils'

describe('freshserviceUrl', () => {
  it.each([
    'acme.freshservice.com.evil.example',
    'evil.example/.freshservice.com',
    'evil.example#.freshservice.com',
    'user@acme.freshservice.com',
    'acme.freshservice.com:8443',
    'acme.freshservice.com/evil',
    'nested.acme.freshservice.com',
    'http://acme.freshservice.com',
    'helpdesk.acme.example',
    'freshservice.com',
    '',
  ])('refuses to send the API key to %s', (domain) => {
    expect(() => freshserviceUrl(domain, '/tickets')).toThrow('Freshservice domain')
  })

  it('accepts a pasted account address', () => {
    expect(freshserviceUrl(' https://Acme-IT.freshservice.com/ ', '/tickets')).toBe(
      'https://acme-it.freshservice.com/api/v2/tickets'
    )
  })
})

describe('parseFreshserviceId', () => {
  it.each([
    ['INC-12', '12'],
    ['#SR-3', '3'],
    [12, '12'],
  ])('reads %s as the number the API takes', (value, id) => {
    expect(parseFreshserviceId(value)).toBe(id)
  })

  it.each(['..', '12/../13', '12?x=1', 'INC-', '0', '', {}, null])(
    'refuses %s in a path',
    (value) => {
      expect(parseFreshserviceId(value)).toBeNull()
    }
  )
})
