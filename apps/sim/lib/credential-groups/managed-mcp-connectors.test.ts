import { describe, expect, it } from 'vitest'
import {
  hexMcpUrlFromAddress,
  requireManagedMcpConnectorUrl,
} from '@/lib/credential-groups/managed-mcp-connectors'

describe('managed MCP connectors', () => {
  it('refuses a caller-supplied URL for fixed connectors', () => {
    expect(() => requireManagedMcpConnectorUrl('coda', 'https://example.com/mcp')).toThrow()
    expect(() => requireManagedMcpConnectorUrl('fireflies', 'https://example.com/mcp')).toThrow(
      'Fireflies uses the fixed MCP URL'
    )
  })

  it.each([
    'https://workspace.cloud.databricks.com/api/2.0/mcp/functions/catalog/schema',
    'https://workspace.azuredatabricks.net/api/2.0/mcp/vector-search/catalog/schema/index',
    'https://workspace.cloud.databricks.us/api/2.0/mcp/functions/catalog/schema',
    'https://example.databricksapps.com/mcp',
  ])('accepts an official Databricks MCP URL: %s', (url) => {
    expect(requireManagedMcpConnectorUrl('databricks', url)).toBe(url)
  })

  it.each([
    'http://workspace.cloud.databricks.com/api/2.0/mcp/functions/catalog/schema',
    'https://workspace.cloud.databricks.com/not-mcp',
    'https://databricks.example.com/api/2.0/mcp/functions/catalog/schema',
    'https://workspace.cloud.databricks.com/api/2.0/mcp/functions/catalog/schema?token=secret',
  ])('rejects a noncanonical Databricks MCP URL: %s', (url) => {
    expect(() => requireManagedMcpConnectorUrl('databricks', url)).toThrow()
  })

  it.each([
    ['https://fixture-be.glean.com/mcp/default', 'https://fixture-be.glean.com/mcp/default'],
    ['https://fixture-be.glean.com/mcp/sim-import/', 'https://fixture-be.glean.com/mcp/sim-import'],
    [
      'https://FIXTURE-be.Glean.com/mcp/managed/tool_set',
      'https://fixture-be.glean.com/mcp/managed/tool_set',
    ],
  ])('accepts a Glean tenant MCP URL: %s', (url, canonical) => {
    expect(requireManagedMcpConnectorUrl('glean', url)).toBe(canonical)
  })

  it.each([
    undefined,
    'http://fixture-be.glean.com/mcp/default',
    'https://fixture-be.glean.com.example.test/mcp/default',
    'https://glean.com.example.test/mcp/default',
    'https://example.test/mcp/default?host=fixture-be.glean.com',
    'https://.glean.com/mcp/default',
    'https://user:secret@fixture-be.glean.com/mcp/default',
    'https://fixture-be.glean.com:8443/mcp/default',
    'https://fixture-be.glean.com/mcp/default?token=secret',
    'https://fixture-be.glean.com/mcp/default#fragment',
    'https://fixture-be.glean.com/mcp',
    'https://fixture-be.glean.com/rest/api/v1/search',
    'https://fixture-be.glean.com/mcp/default/../../oauth/token',
    'https://fixture-be.glean.com/mcp/a/b/c/d',
    'https://fixture-be.glean.com/mcp/has%20space',
  ])('rejects a Glean MCP URL that is not a tenant MCP endpoint: %s', (url) => {
    expect(() => requireManagedMcpConnectorUrl('glean', url)).toThrow()
  })

  it.each([
    ['eu.hex.tech', 'https://eu.hex.tech/mcp'],
    ['Acme.hex.tech', 'https://acme.hex.tech/mcp'],
    ['https://acme.hex.tech/workspace/', 'https://acme.hex.tech/mcp'],
    ['acme.hex.tech/workspace', 'https://acme.hex.tech/mcp'],
  ])('reads the Hex workspace host from %s', (address, url) => {
    expect(hexMcpUrlFromAddress(address)).toBe(url)
    expect(requireManagedMcpConnectorUrl('hex', url)).toBe(url)
  })

  it.each([
    'hex.tech',
    'a.b.hex.tech',
    'docs.hex.tech',
    'acme.hex.tech.example.com',
    'https://acme.hex.tech@evil.example/',
    '',
  ])('refuses a Hex address outside a single hex.tech workspace host: %s', (address) => {
    expect(() => hexMcpUrlFromAddress(address)).toThrow('hex.tech workspace address')
  })

  it('refuses a stored Hex URL that is not the canonical MCP endpoint', () => {
    expect(() => requireManagedMcpConnectorUrl('hex', 'https://acme.hex.tech/other')).toThrow()
    expect(() => requireManagedMcpConnectorUrl('hex', 'https://example.com/mcp')).toThrow()
  })
})
