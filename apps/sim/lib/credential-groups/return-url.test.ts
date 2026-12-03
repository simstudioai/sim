import { describe, expect, it } from 'vitest'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'

describe('parseCredentialGroupReturnUrl', () => {
  it.each([
    'https://slack.com/app_redirect?app=A123&team=T123',
    'https://slack.com/app_redirect?channel=C123&team=T123',
    'https://acme.slack.com/archives/C123/p1700000000000100',
    'https://acme.enterprise.slack.com/',
    'https://app.slack.com/client/T123/D456#thread',
    'slack://app?team=T123&id=A123',
    'slack://open?team=T123',
    'slack://channel?team=T123&id=C123',
  ])('accepts the Slack destination %s', (raw) => {
    expect(parseCredentialGroupReturnUrl(raw)?.href).toBe(raw)
  })

  it.each([
    ['another host', 'https://example.com/app_redirect?app=A1'],
    ['a lookalike suffix', 'https://slack.com.evil.com/app_redirect'],
    ['a lookalike prefix', 'https://evilslack.com/'],
    ['a lookalike subdomain suffix', 'https://acme.slack.com.evil.com/'],
    ['userinfo before the host', 'https://slack.com@evil.com/'],
    ['userinfo naming Slack', 'https://user@acme.slack.com/'],
    ['userinfo with a password', 'https://a:b@acme.slack.com/'],
    ['an explicit port', 'https://slack.com:8443/app_redirect'],
    ['the default port spelled out', 'https://acme.slack.com:443/'],
    ['plain http', 'http://slack.com/app_redirect?app=A1'],
    ['a javascript URL', 'javascript:alert(1)//slack.com'],
    ['a data URL', 'data:text/html,<script>alert(1)</script>'],
    ['a protocol-relative URL', '//slack.com/app_redirect'],
    ['a relative path', '/app_redirect'],
    ['an uppercase scheme', 'HTTPS://slack.com/app_redirect'],
    ['a leading space', ' https://slack.com/app_redirect'],
    ['a trailing newline', 'https://slack.com/app_redirect\n'],
    ['an embedded tab', 'https://sla\tck.com/app_redirect'],
    ['a NUL byte', 'https://slack.com/app_redirect\u0000'],
    ['a backslash authority', 'https://evil.com\\@slack.com/'],
    ['backslashes for slashes', 'https:\\\\slack.com/app_redirect'],
    ['a percent-encoded dot in the host', 'https://slack%2ecom/app_redirect'],
    ['a percent-encoded host suffix', 'https://evil.com%2f.slack.com/'],
    ['a non-ASCII homoglyph host', 'https://slаck.com/app_redirect'],
    ['a punycode host', 'https://xn--slck-7cd.com/app_redirect'],
    ['a trailing-dot host', 'https://slack.com./app_redirect'],
    ['an empty subdomain label', 'https://.slack.com/'],
    ['another slack.com path', 'https://slack.com/oauth/v2/authorize?client_id=1'],
    ['an app_redirect prefix path', 'https://slack.com/app_redirect/../signin'],
    ['an IP host', 'https://127.0.0.1/'],
    ['an unlisted slack scheme action', 'slack://user?team=T123&id=U123'],
    ['a slack scheme with a path', 'slack://app/../../etc?team=T1'],
    ['a slack scheme with userinfo', 'slack://evil@app?team=T1'],
    ['a slack scheme with a port', 'slack://app:1?team=T1'],
    ['a slack scheme lookalike action', 'slack://application?team=T1'],
    ['a slack-like scheme', 'slacks://app?team=T1'],
    ['an overlong URL', `https://slack.com/app_redirect?app=${'A'.repeat(2048)}`],
    ['an empty string', ''],
  ])('rejects %s', (_label, raw) => {
    expect(parseCredentialGroupReturnUrl(raw)).toBeNull()
  })
})
