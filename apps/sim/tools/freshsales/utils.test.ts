import { describe, expect, it } from 'vitest'
import { freshsalesId, freshsalesUrl } from '@/tools/freshsales/utils'

describe('freshsalesUrl', () => {
  it.each([
    'acme.myfreshworks.com.evil.example',
    'evil.example/.myfreshworks.com',
    'evil.example#.myfreshworks.com',
    'user@acme.myfreshworks.com',
    'acme.myfreshworks.com:8443',
    'acme.myfreshworks.com/evil',
    'acme.myfreshworks.com/crm/sales/../../evil',
    'nested.acme.myfreshworks.com',
    'http://acme.myfreshworks.com',
    'acme.freshsales.io',
    'myfreshworks.com',
    '',
  ])('refuses to send the API key to %s', (domain) => {
    expect(() => freshsalesUrl(domain, '/contacts/filters')).toThrow('bundle alias')
  })

  it.each([
    [' https://Acme.myfreshworks.com/crm/sales/ ', 'acme.myfreshworks.com'],
    ['acme.freshworks.com/crm/sales', 'acme.freshworks.com'],
    ['acme.myfreshworks.com', 'acme.myfreshworks.com'],
  ])('accepts the bundle alias %s', (domain, host) => {
    expect(freshsalesUrl(domain, '/contacts/filters')).toBe(
      `https://${host}/crm/sales/api/contacts/filters`
    )
  })
})

describe('freshsalesId', () => {
  it.each(['..', '12/../13', '12?x=1', '0', '', '1e3', null])('refuses %s in a path', (value) => {
    expect(() => freshsalesId(value, 'contactId')).toThrow('contactId')
  })
})
