import crypto from 'crypto'
import { jsonResponse } from '@sim/testing/helpers/http'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import {
  validateAgentMailServiceAccount,
  validateAlgoliaServiceAccount,
  validateAmplitudeServiceAccount,
  validateAshbyServiceAccount,
  validateAzureDevOpsServiceAccount,
  validateBambooHRServiceAccount,
  validateBrexServiceAccount,
  validateCbInsightsServiceAccount,
  validateConvexServiceAccount,
  validateDevinServiceAccount,
  validateDynatraceServiceAccount,
  validateElevenLabsServiceAccount,
  validateEmailBisonServiceAccount,
  validateFigmaServiceAccount,
  validateFlintServiceAccount,
  validateGongServiceAccount,
  validateGrafanaServiceAccount,
  validateInfisicalServiceAccount,
  validateInstantlyServiceAccount,
  validateJotformServiceAccount,
  validateJumpCloudServiceAccount,
  validateJupyterServiceAccount,
  validateKalshiServiceAccount,
  validateLogfireServiceAccount,
  validateMailgunServiceAccount,
  validateNewRelicServiceAccount,
  validateOktaServiceAccount,
  validatePlaneServiceAccount,
  validatePlanetScaleServiceAccount,
  validateQdrantServiceAccount,
  validateRailwayServiceAccount,
  validateResendServiceAccount,
  validateRoamServiceAccount,
  validateServiceNowServiceAccount,
  validateSplunkServiceAccount,
  validateSupabaseServiceAccount,
  validateThriveServiceAccount,
  validateTinybirdServiceAccount,
  validateTwilioServiceAccount,
  validateTypeformServiceAccount,
  validateUpstashServiceAccount,
  validateVercelServiceAccount,
  validateYouTubeServiceAccount,
} from '@/lib/credentials/token-service-accounts/validators/token-checks'

describe('Flint saved API key verification', () => {
  it("accepts a key Flint answers with its own 'Task not found' for an unknown task", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'Task not found' }, 404))
    )

    await expect(validateFlintServiceAccount({ apiToken: 'ak_valid' })).resolves.toMatchObject({
      displayName: 'Flint',
    })
  })

  it('does not treat a proxy 404 page as proof of the key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html>Not Found</html>', {
          status: 404,
          headers: { 'Content-Type': 'text/html' },
        })
      )
    )

    await expect(validateFlintServiceAccount({ apiToken: 'any' })).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })
})

describe('Figma saved access token verification', () => {
  it('rejects an invalid or expired token Figma answers with a JSON 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ status: 403, err: 'Invalid token' }, 403))
    )

    await expect(validateFigmaServiceAccount({ apiToken: 'figd_unknown' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it('accepts a token that only lacks the current_user:read scope', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ status: 403, err: 'Invalid scope(s): current_user:read' }, 403)
        )
    )

    await expect(validateFigmaServiceAccount({ apiToken: 'figd_scoped' })).resolves.toMatchObject({
      displayName: 'Figma',
    })
  })
})

describe('Brex saved token verification', () => {
  it('rejects an unknown token Brex answers with its scope-style 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ type: 'FORBIDDEN', message: 'Invalid or Revoked Token' }, 403)
        )
    )

    await expect(validateBrexServiceAccount({ apiToken: 'bxt_unknown' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it('does not accept a 403 whose body cannot be read to tell a bad token apart', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{"message": "Invalid or Revoked', {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    )

    await expect(validateBrexServiceAccount({ apiToken: 'bxt_unknown' })).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })

  it('accepts a valid token that only lacks the user scope', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ type: 'FORBIDDEN', message: 'Insufficient scope for this request' }, 403)
        )
    )

    await expect(validateBrexServiceAccount({ apiToken: 'bxt_scoped' })).resolves.toMatchObject({
      displayName: 'Brex',
    })
  })
})

describe('saved key verification for vendors with scoped keys', () => {
  it('accepts a valid Instantly key that lacks the campaigns scope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ message: 'Insufficient scope' }, 403))
    )

    await expect(validateInstantlyServiceAccount({ apiToken: 'leads-only' })).resolves.toBeTruthy()
  })

  it('accepts a valid YouTube key that is out of quota for today', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }, 403)
        )
    )

    await expect(validateYouTubeServiceAccount({ apiToken: 'AIza-valid' })).resolves.toBeTruthy()
  })

  it('rejects a YouTube key whose project has the API turned off', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: { code: 403, errors: [{ reason: 'accessNotConfigured' }] } }, 403)
        )
    )

    await expect(validateYouTubeServiceAccount({ apiToken: 'AIza-off' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })
})

describe('AgentMail saved API key verification', () => {
  it.each([
    ['lacks a permission the inbox listing needs', 'missing_permission'],
    ['is scoped to a pod or inbox, not the organization', 'forbidden'],
  ])('accepts a valid key that %s', async (_case, code) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ name: 'ForbiddenError', code, message: 'Forbidden' }, 403)
        )
    )

    await expect(validateAgentMailServiceAccount({ apiToken: 'am_scoped' })).resolves.toMatchObject(
      { displayName: 'AgentMail' }
    )
  })

  it.each([
    ['the gateway refuses with a bare Forbidden', { message: 'Forbidden' }, 403],
    ['the key is unknown', { code: 'unknown_api_key', message: 'Unauthorized' }, 401],
    ['the key has expired', { code: 'api_key_expired', message: 'Unauthorized' }, 401],
    ['the account is suspended', { code: 'account_suspended', message: 'Forbidden' }, 403],
    [
      'an API gateway denies the request',
      { Message: 'User is not authorized to access this resource with an explicit deny' },
      403,
    ],
  ])('rejects the key when %s', async (_case, body, status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(body, status)))

    await expect(validateAgentMailServiceAccount({ apiToken: 'am_bad' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it('reports an outage, not a bad key, for an uncoded gateway error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ message: 'Internal server error' }, 502))
    )

    await expect(validateAgentMailServiceAccount({ apiToken: 'am_any' })).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })
})

describe('New Relic saved User key verification', () => {
  it('reports a NerdGraph error answer without a user as an outage, not a bad key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: { actor: null },
          errors: [
            {
              message: 'Internal Server Error',
              extensions: { errorClass: 'INTERNAL_SERVER_ERROR' },
            },
          ],
        })
      )
    )

    await expect(
      validateNewRelicServiceAccount({ apiToken: 'NRAK-valid', domain: 'us' })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })

  it('rejects a key NerdGraph names as bad in its errors array', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: { actor: null },
          errors: [{ message: 'Invalid API key', extensions: { error_code: 'BAD_API_KEY' } }],
        })
      )
    )

    await expect(
      validateNewRelicServiceAccount({ apiToken: 'NRAK-bad', domain: 'us' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })

  it('still rejects a NerdGraph answer that resolves no user and reports no error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ data: { actor: { user: null } } }))
    )

    await expect(
      validateNewRelicServiceAccount({ apiToken: 'NRAK-unknown', domain: 'us' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })

  it.each([
    ['us', 'https://api.newrelic.com/graphql'],
    ['EU', 'https://api.eu.newrelic.com/graphql'],
    ['jp', 'https://api.jp.newrelic.com/graphql'],
  ])('checks a %s key at its data center (%s) and stores the region', async (domain, url) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: { actor: { user: { id: 1 } } } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await validateNewRelicServiceAccount({ apiToken: 'NRAK-valid', domain })

    expect(new Request(fetchMock.mock.calls[0][0], fetchMock.mock.calls[0][1]).url).toBe(url)
    expect(result.normalizedDomain).toBe(domain.toLowerCase())
  })
})

describe('Ashby saved API key verification', () => {
  it('accepts a valid key that lacks the read permission for this endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ success: false, errorInfo: { code: 'missing_endpoint_permission' } }, 403)
        )
    )

    await expect(validateAshbyServiceAccount({ apiToken: 'scoped' })).resolves.toMatchObject({
      displayName: 'Ashby',
    })
  })

  it('accepts a valid key whose missing permission Ashby names in its errors list', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { success: false, errors: [{ message: 'missing_endpoint_permission' }] },
            403
          )
        )
    )

    await expect(validateAshbyServiceAccount({ apiToken: 'scoped' })).resolves.toMatchObject({
      displayName: 'Ashby',
    })
  })

  it('rejects a deactivated key Ashby answers with a 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ success: false, errorInfo: { code: 'invalid_api_key' } }, 403)
        )
    )

    await expect(validateAshbyServiceAccount({ apiToken: 'revoked' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })
})

describe('Resend saved API key verification', () => {
  it('accepts a sending-only key Resend refuses for listing domains', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ name: 'restricted_api_key', message: 'restricted' }, 401))
    )

    await expect(validateResendServiceAccount({ apiToken: 're_send' })).resolves.toMatchObject({
      displayName: 'Resend',
    })
  })

  it('rejects an unknown key', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ name: 'validation_error', message: 'API key is invalid' }, 401)
        )
    )

    await expect(validateResendServiceAccount({ apiToken: 're_bad' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })
})

describe('Roam saved personal access token verification', () => {
  it('reads token.info with the token and names the credential after its workspace', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        user: { id: 'b893c426-6d54-4d9a-8e71-6bd53b26124e', name: 'Sam' },
        clientId: '8f3a1c2e-9b4d-4f6a-bc11-2d3e4f5a6b7c',
        scopes: ['meetings:read', 'chat:history'],
        roam: { id: '12QJUIKR29', name: 'Acme Corp' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(validateRoamServiceAccount({ apiToken: 'rmp-valid' })).resolves.toMatchObject({
      displayName: 'Roam (Acme Corp)',
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.ro.am/v1/token.info')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer rmp-valid')
  })
})

describe('Typeform saved token verification', () => {
  it('rejects an unknown token Typeform answers with a 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ code: 'AUTHENTICATION_FAILED' }, 403))
    )

    await expect(validateTypeformServiceAccount({ apiToken: 'bad' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })
})

describe('Vercel saved token verification', () => {
  it('rejects an unknown token Vercel flags as invalid in its 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ error: { code: 'forbidden', invalidToken: true } }, 403))
    )

    await expect(validateVercelServiceAccount({ apiToken: 'bad' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it('accepts a valid token without access to the user record', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: { code: 'forbidden' } }, 403))
    )

    await expect(validateVercelServiceAccount({ apiToken: 'scoped' })).resolves.toMatchObject({
      displayName: 'Vercel',
    })
  })
})

describe('ElevenLabs saved API key verification', () => {
  it('accepts a valid key without the user permission', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ detail: { status: 'missing_permissions', message: 'user_read' } }, 401)
        )
    )

    await expect(
      validateElevenLabsServiceAccount({ apiToken: 'sk_scoped' })
    ).resolves.toMatchObject({ displayName: 'ElevenLabs' })
  })

  it('rejects an unknown key', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { detail: { status: 'invalid_api_key', message: 'API key is invalid.' } },
            400
          )
        )
    )

    await expect(validateElevenLabsServiceAccount({ apiToken: 'sk_bad' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })
})

describe('BambooHR saved API key verification', () => {
  it('reads the company, which every key may, with the key as the Basic username', async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ domain: 'acme' }))
    vi.stubGlobal('fetch', fetch)

    const result = await validateBambooHRServiceAccount({
      apiToken: 'key',
      domain: 'https://Acme.bamboohr.com/home',
    })

    expect(result.normalizedDomain).toBe('acme')
    const [url, init] = fetch.mock.calls[0]
    expect(String(url)).toBe('https://acme.bamboohr.com/api/v1/company_information')
    expect(new Headers(init.headers).get('authorization')).toBe(
      `Basic ${Buffer.from('key:x').toString('base64')}`
    )
  })
})

describe('saved credentials whose connection names a host, region, or account', () => {
  it.each([
    ['Algolia', validateAlgoliaServiceAccount, { providerWorkspaceId: 'evil.example.com/' }],
    ['Azure DevOps', validateAzureDevOpsServiceAccount, { providerWorkspaceId: 'org/../other' }],
    ['BambooHR', validateBambooHRServiceAccount, { domain: 'evil.example.com' }],
    ['BambooHR', validateBambooHRServiceAccount, { domain: 'www' }],
    ['Devin', validateDevinServiceAccount, { providerWorkspaceId: 'org/sessions?x' }],
    ['Jotform', validateJotformServiceAccount, { domain: 'evil' }],
    [
      'JumpCloud',
      validateJumpCloudServiceAccount,
      { domain: 'us', providerWorkspaceId: 'org\r\nx-api-key: other' },
    ],
    ['Mailgun', validateMailgunServiceAccount, { domain: 'mars' }],
    ['New Relic', validateNewRelicServiceAccount, { domain: 'mars' }],
    ['Okta', validateOktaServiceAccount, { domain: 'evil.example.com' }],
    ['Supabase', validateSupabaseServiceAccount, { domain: 'ref.evil.example.com' }],
    [
      'Thrive',
      validateThriveServiceAccount,
      { domain: 'evil.example.com', providerWorkspaceId: 't1' },
    ],
    ['Twilio', validateTwilioServiceAccount, { providerWorkspaceId: 'AC123/../Messages' }],
    ['PlanetScale', validatePlanetScaleServiceAccount, { providerWorkspaceId: 'id:extra' }],
    ['Gong', validateGongServiceAccount, { providerWorkspaceId: 'key:extra' }],
    ['Amplitude', validateAmplitudeServiceAccount, { providerWorkspaceId: 'key', domain: 'mars' }],
    [
      'Amplitude',
      validateAmplitudeServiceAccount,
      { providerWorkspaceId: 'key:extra', domain: 'us' },
    ],
    [
      'ServiceNow',
      validateServiceNowServiceAccount,
      { domain: 'http://acme.service-now.com', providerWorkspaceId: 'admin' },
    ],
    [
      'ServiceNow',
      validateServiceNowServiceAccount,
      { domain: 'https://user:pass@acme.service-now.com', providerWorkspaceId: 'admin' },
    ],
    [
      'ServiceNow',
      validateServiceNowServiceAccount,
      { domain: 'acme.service-now.com', providerWorkspaceId: 'ad:min' },
    ],
    ['PlanetScale', validatePlanetScaleServiceAccount, { providerWorkspaceId: 'id with space' }],
  ])(
    '%s refuses a typed value that could steer the request, before sending the key',
    async (_, validate, typed) => {
      // Both transports would answer, so only the refusal itself can keep the key unsent.
      const fetch = vi.fn().mockResolvedValue(jsonResponse({}, 401))
      vi.stubGlobal('fetch', fetch)
      inputValidationMockFns.mockValidateUrlWithDNS.mockReset().mockResolvedValue({
        isValid: true,
        resolvedIP: '203.0.113.7',
        originalHostname: 'instance.example.com',
      })
      inputValidationMockFns.mockSecureFetchWithPinnedIP
        .mockReset()
        .mockResolvedValue(jsonResponse({}, 401))

      await expect(validate({ apiToken: 'secret', ...typed })).rejects.toMatchObject({
        code: 'invalid_credentials',
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    }
  )

  it('rejects an Azure DevOps key that a public organization answers as an anonymous visitor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          authenticatedUser: {
            id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            descriptor: 'System:PublicAccess;aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          },
        })
      )
    )

    await expect(
      validateAzureDevOpsServiceAccount({ apiToken: 'bad', providerWorkspaceId: 'public-org' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })
})

describe('saved credentials for a host the user chose', () => {
  const HOST_CHOSEN_VALIDATORS = [
    ['Convex', validateConvexServiceAccount],
    ['Dynatrace', validateDynatraceServiceAccount],
    ['Email Bison', validateEmailBisonServiceAccount],
    ['Grafana', validateGrafanaServiceAccount],
    ['Infisical', validateInfisicalServiceAccount],
    ['Jupyter', validateJupyterServiceAccount],
    ['Logfire', validateLogfireServiceAccount],
    ['Plane', validatePlaneServiceAccount],
    ['Splunk', validateSplunkServiceAccount],
    ['Tinybird', validateTinybirdServiceAccount],
    ['Upstash', validateUpstashServiceAccount],
  ] as const

  it.each(HOST_CHOSEN_VALIDATORS)(
    '%s refuses credentials smuggled into the URL before sending the key anywhere',
    async (_, validate) => {
      inputValidationMockFns.mockSecureFetchWithPinnedIP.mockReset()

      await expect(
        validate({ apiToken: 'secret', domain: 'https://user:pass@instance.example.com' })
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
      expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    }
  )

  it.each(HOST_CHOSEN_VALIDATORS)(
    '%s refuses a non-http scheme instead of reading it as a host',
    async (_, validate) => {
      inputValidationMockFns.mockSecureFetchWithPinnedIP.mockReset()

      await expect(
        validate({ apiToken: 'secret', domain: 'ftp://instance.example.com' })
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
      expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    }
  )
})

describe('saved credentials whose vendor answers a restricted token in its error', () => {
  const secureFetch = inputValidationMockFns.mockSecureFetchWithPinnedIP

  it.each([
    [
      'rejects an unknown Tinybird token',
      validateTinybirdServiceAccount,
      jsonResponse({ error: 'invalid authentication token. Token tok not found' }, 403),
      'invalid_credentials',
    ],
    [
      'accepts a Tinybird token without read access',
      validateTinybirdServiceAccount,
      jsonResponse({ error: 'Not enough permissions to read from datasources' }, 403),
      null,
    ],
    [
      'accepts an Upstash token whose ACL refuses PING',
      validateUpstashServiceAccount,
      jsonResponse({ error: 'NOPERM this user has no permissions to run the ping command' }, 400),
      null,
    ],
    [
      'rejects an unknown Upstash token',
      validateUpstashServiceAccount,
      jsonResponse({ error: 'WRONGPASS invalid or missing auth token' }, 401),
      'invalid_credentials',
    ],
  ])('%s', async (_, validate, reply, code) => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset().mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.7',
      originalHostname: 'instance.example.com',
    })
    secureFetch.mockReset().mockResolvedValue(reply)

    const result = validate({ apiToken: 'tok', domain: 'https://instance.example.com' })

    if (code) await expect(result).rejects.toMatchObject({ code })
    else await expect(result).resolves.toMatchObject({ principal: null })
  })
})

describe('PlanetScale saved service token verification', () => {
  it('rejects a JSON 403, which PlanetScale does not document as a valid token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ code: 'forbidden', message: 'Forbidden' }, 403))
    )

    await expect(
      validatePlanetScaleServiceAccount({ apiToken: 'any', providerWorkspaceId: 'tok-id' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })

  it('does not take a proxy 403 page as proof of the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html>Forbidden</html>', {
          status: 403,
          headers: { 'Content-Type': 'text/html' },
        })
      )
    )

    await expect(
      validatePlanetScaleServiceAccount({ apiToken: 'any', providerWorkspaceId: 'tok-id' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })

  it('refuses a token the tools could not send, before any request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(
      validatePlanetScaleServiceAccount({ apiToken: 'tok:extra', providerWorkspaceId: 'tok-id' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('Gong saved access key verification', () => {
  it('refuses a secret the tools could not encode, before any request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateGongServiceAccount({ apiToken: 'sécret-€', providerWorkspaceId: 'KEY123' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('Amplitude saved project key verification', () => {
  it('lists events on the EU host with the Basic API key and secret key the tools send', async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ data: [] }))
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateAmplitudeServiceAccount({
        apiToken: 'secret-key',
        providerWorkspaceId: ' api-key ',
        domain: 'EU',
      })
    ).resolves.toMatchObject({ normalizedDomain: 'eu', displayName: 'Amplitude (eu)' })
    expect(fetch).toHaveBeenCalledWith(
      'https://analytics.eu.amplitude.com/api/2/events/list',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: expect.objectContaining({ Authorization: `Basic ${btoa('api-key:secret-key')}` }),
      })
    )
  })

  it.each(['us', 'eu'])(
    'reports an unresolvable %s host as Amplitude being unavailable, not a typo',
    async (domain) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('getaddrinfo ENOTFOUND amplitude.com'), { code: 'ENOTFOUND' })
          )
      )

      await expect(
        validateAmplitudeServiceAccount({
          apiToken: 'secret-key',
          providerWorkspaceId: 'api-key',
          domain,
        })
      ).rejects.toMatchObject({ code: 'provider_unavailable' })
    }
  )

  it('refuses a secret key the tools could not encode, before any request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateAmplitudeServiceAccount({
        apiToken: 'sécret',
        providerWorkspaceId: 'api-key',
        domain: 'us',
      })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('Kalshi saved API key verification', () => {
  const ed25519 = () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
    return { pem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicKey }
  }

  it('reads the balance with a request signed by the pasted Ed25519 key, as the tools sign', async () => {
    const { pem, publicKey } = ed25519()
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ balance: 0, portfolio_value: 0 }))
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateKalshiServiceAccount({ apiToken: pem, providerWorkspaceId: ' key-id ' })
    ).resolves.toMatchObject({ normalizedWorkspaceId: 'key-id' })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.elections.kalshi.com/trade-api/v2/portfolio/balance')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    const headers = init.headers as Record<string, string>
    expect(headers['KALSHI-ACCESS-KEY']).toBe('key-id')
    const signed = `${headers['KALSHI-ACCESS-TIMESTAMP']}GET/trade-api/v2/portfolio/balance`
    expect(
      crypto.verify(
        null,
        Buffer.from(signed),
        publicKey,
        Buffer.from(headers['KALSHI-ACCESS-SIGNATURE'], 'base64')
      )
    ).toBe(true)
  })

  it.each([
    ['a value that is not a private key', 'not a key', 'key-id'],
    ['a key ID that would break the header', ed25519().pem, 'key id'],
  ])('refuses %s before any request', async (_, apiToken, providerWorkspaceId) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateKalshiServiceAccount({ apiToken, providerWorkspaceId })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('Splunk saved authentication token verification', () => {
  const secureFetch = inputValidationMockFns.mockSecureFetchWithPinnedIP

  function reply(response: Response) {
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset().mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.7',
      originalHostname: 'splunk.example.com',
    })
    secureFetch.mockReset().mockResolvedValue(response)
  }

  it('does not take a 200 without a user context, such as a proxy page, as proof', async () => {
    reply(jsonResponse({ ok: true }))

    await expect(
      validateSplunkServiceAccount({ apiToken: 'any', domain: 'https://splunk.example.com:8089' })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })

  it('refuses a username HTTP Basic cannot carry without sending it', async () => {
    reply(jsonResponse({ entry: [{ content: { username: 'svc-sim' } }] }))

    await expect(
      validateSplunkServiceAccount({
        apiToken: 'password',
        providerWorkspaceId: 'svc:sim',
        domain: 'https://splunk.example.com:8089',
      })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(secureFetch).not.toHaveBeenCalled()
  })
})

describe('CB Insights saved API client verification', () => {
  it('does not take a success without a token as proof', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({})))

    await expect(
      validateCbInsightsServiceAccount({ apiToken: 'secret', providerWorkspaceId: 'client' })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })
})

describe('ServiceNow saved username and password verification', () => {
  const secureFetch = inputValidationMockFns.mockSecureFetchWithPinnedIP

  function reply(response: Response) {
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset().mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.7',
      originalHostname: 'acme.service-now.com',
    })
    secureFetch.mockReset().mockResolvedValue(response)
  }

  it.each([
    [
      'rejects a password ServiceNow answers with 401',
      jsonResponse({ error: {} }, 401),
      'invalid_credentials',
    ],
    [
      'accepts a user whose ACLs refuse the user table',
      jsonResponse({ error: { message: 'User Not Authorized' }, status: 'failure' }, 403),
      null,
    ],
    [
      'does not take a hibernating instance page as proof',
      new Response('<html>Instance Hibernating</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
      'provider_unavailable',
    ],
  ] as const)('%s', async (_, response, code) => {
    reply(response)

    const result = validateServiceNowServiceAccount({
      apiToken: 'pass',
      providerWorkspaceId: 'admin',
      domain: 'https://acme.service-now.com',
    })

    if (code) await expect(result).rejects.toMatchObject({ code })
    else await expect(result).resolves.toMatchObject({ principal: null })
  })
})

describe('Twilio saved credential verification', () => {
  const ACCOUNT_SID = `AC${'a'.repeat(32)}`
  const API_KEY_SID = `SK${'b'.repeat(32)}`

  it.each([`SKshort:secret`, `${API_KEY_SID}:`, `${ACCOUNT_SID}:secret`, 'token:with:colons'])(
    'refuses %s, which is neither an auth token nor an API key, before any request',
    async (apiToken) => {
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)

      await expect(
        validateTwilioServiceAccount({ apiToken, providerWorkspaceId: ACCOUNT_SID })
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
      expect(fetch).not.toHaveBeenCalled()
    }
  )
})

describe('Railway saved token verification', () => {
  function sentQuery(fetch: ReturnType<typeof vi.fn>) {
    const [, init] = fetch.mock.calls[0]
    return JSON.parse(init.body) as { query: string; variables?: Record<string, string> }
  }

  it('reads the project behind a project token with the Project-Access-Token header', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ data: { projectToken: { projectId: 'p1', environmentId: 'e1' } } })
      )
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateRailwayServiceAccount({ apiToken: 'proj', domain: 'project' })
    ).resolves.toMatchObject({ normalizedDomain: 'project' })
    const [, init] = fetch.mock.calls[0]
    expect(init.headers).toMatchObject({ 'Project-Access-Token': 'proj' })
    expect(init.headers).not.toHaveProperty('Authorization')
    expect(sentQuery(fetch).query).toContain('projectToken')
  })

  it('reads the named workspace for a workspace token, passing its ID as a variable', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse({ data: { workspace: { id: 'ws-1', name: 'Acme' } } }))
    vi.stubGlobal('fetch', fetch)

    await validateRailwayServiceAccount({
      apiToken: 'team',
      domain: 'workspace',
      providerWorkspaceId: 'ws-1',
    })
    const sent = sentQuery(fetch)
    expect(sent.query).toContain('workspace(workspaceId: $workspaceId)')
    expect(sent.variables).toEqual({ workspaceId: 'ws-1' })
  })

  it.each([
    ['a workspace token without its workspace ID', { domain: 'workspace' }],
    ['a workspace ID that is not an ID', { domain: 'workspace', providerWorkspaceId: 'a b"c' }],
    ['an unknown token type', { domain: 'personal' }],
  ])('refuses %s before calling Railway', async (_case, fields) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(
      validateRailwayServiceAccount({ apiToken: 'token', ...fields })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a token Railway answers with a GraphQL authorization error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ data: { me: null }, errors: [{ message: 'Not Authorized' }] })
        )
    )

    await expect(
      validateRailwayServiceAccount({ apiToken: 'bad', domain: 'account' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })
})

describe('Qdrant saved API key verification', () => {
  const secureFetch = inputValidationMockFns.mockSecureFetchWithPinnedIP

  function reply(response: Response) {
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset().mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.9',
      originalHostname: 'qdrant.example.com',
    })
    secureFetch.mockReset().mockResolvedValue(response)
  }

  it('does not take a 200 without a collection list, such as a proxy page, as proof', async () => {
    reply(jsonResponse({ ok: true }))

    await expect(
      validateQdrantServiceAccount({ apiToken: 'any', domain: 'https://qdrant.example.com' })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
  })

  it('refuses a URL carrying credentials or a query before any request', async () => {
    reply(jsonResponse({ result: { collections: [] } }))

    await expect(
      validateQdrantServiceAccount({
        apiToken: 'key',
        domain: 'https://user:pw@qdrant.example.com',
      })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
    expect(secureFetch).not.toHaveBeenCalled()
  })
})
