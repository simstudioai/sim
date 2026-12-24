/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { partsOf, withoutSecrets } from '@/lib/mothership/sources/content'

describe('withoutSecrets', () => {
  it.each([
    ['DB_PASSWORD=hunter2', 'DB_PASSWORD=[REDACTED]'],
    ['export API_KEY="abc def"', 'export API_KEY=[REDACTED]'],
    ['MY_TOKEN = abc and more', 'MY_TOKEN = [REDACTED] and more'],
    /** A name that is no secret's must not hide the one after it on the same line. */
    ['FOO=KEY=secret', 'FOO=KEY=[REDACTED]'],
    ['FOO=bar KEY=x', 'FOO=bar KEY=[REDACTED]'],
    ['API_KEY: banana', 'API_KEY: [REDACTED]'],
    ['db_password=hunter2', 'db_password=[REDACTED]'],
    ['aws_secret_access_key = wJalrXUtnFEMI', 'aws_secret_access_key = [REDACTED]'],
    ['secret_key: abc123', 'secret_key: [REDACTED]'],
    ['"secret": "s3cr3t"', '"secret": [REDACTED]'],
    ['{"token": "abc"}', '{"token": [REDACTED]}'],
    ['password = "hunter 2"', 'password = [REDACTED]'],
    ['postgres://user:hunter2@db:5432/x', 'postgres://user:[REDACTED]@db:5432/x'],
    [
      'key:\n-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF0x\n-----END PGP PRIVATE KEY BLOCK-----\nend',
      'key:\n[REDACTED]\nend',
    ],
    /** An escaped quote is part of the value, so none of it is left after the redaction. */
    ['TOKEN="abc\\"def" next', 'TOKEN=[REDACTED] next'],
    ["db_password='it\\'s' next", 'db_password=[REDACTED] next'],
    ['{"token": "a\\"b"}', '{"token": [REDACTED]}'],
    ['curl -H "x: bearer abcdef0123456789abcdef"', 'curl -H "x: [REDACTED]"'],
    /** camelCase names, as in code or unquoted config. */
    ['dbPassword=hunter2', 'dbPassword=[REDACTED]'],
    ['secretKey: abc123', 'secretKey: [REDACTED]'],
    ["{ privateKey: 'xyz', next: 1 }", '{ privateKey: [REDACTED], next: 1 }'],
    ['const refreshToken = abc', 'const refreshToken = [REDACTED]'],
    ['-https://user:hunter2@db', '-https://user:[REDACTED]@db'],
    /** An authorization value, quoted or in JSON, whatever its scheme. */
    ['"Authorization": "Basic dXNlcjpwYXNz"', '"Authorization": [REDACTED]'],
    ['{"authorization":"Bearer abc"}', '{"authorization":[REDACTED]}'],
    [
      'curl -H "Authorization: Basic dXNlcjpwYXNz" x',
      'curl -H "Authorization: Basic [REDACTED]" x',
    ],
    ['token = s3cr3t-value', 'token = [REDACTED]'],
    ['**Token:** abc123', '**Token:** [REDACTED]'],
    /** A value is taken whole, its closing quote or bracket given back. */
    ['Authorization: Token token="abc123secret"', 'Authorization: Token [REDACTED]"'],
    ['password: Xy7]Lk9,Qm2', 'password: [REDACTED]'],
    ['{password: abc}', '{password: [REDACTED]}'],
    ['password: abc, next: 1', 'password: [REDACTED], next: 1'],
    ['Authorization: `Bearer abc123secret`', 'Authorization: [REDACTED]'],
    ['secret: hunter2', 'secret: [REDACTED]'],
    ['xapp-1-A0123456789-0123456789-abcdef', '[REDACTED]'],
    /** Temporary AWS keys, as well as long-term ones. */
    ['key ASIAABCDEFGHIJKLMNOP here', 'key [REDACTED] here'],
  ])('takes the value out of %s', (text, expected) => {
    expect(withoutSecrets(text)).toBe(expected)
  })

  it.each([
    'KEYS are here',
    'keyboard=1',
    'The KEY point is clarity.',
    'primary_keyboard=1',
    '{"key": "ENG-1"}',
    'https://example.com:8080/path',
    'Never log bearer tokens/credentials',
    'the bearer responsibilities',
    'primaryKey: id',
    'monkey: banana',
    'sortKey=name',
    'tokens: 5',
    'a secret recipe',
    'Token: expiry handling',
    'Output token: 1,024',
    'function f(token: string) {}',
    'The secret: always test first',
    'if (refreshToken === null) return',
    'tokens.map(accessToken => accessToken.length)',
    'if (API_KEY == null) return',
  ])('leaves %s as it is', (text) => {
    expect(withoutSecrets(text)).toBe(text)
  })

  /**
   * A long run of capitals that names a secret but has no value once took time in the square of its
   * length: seconds for this one, hours for a large file, and a timeout cannot stop it.
   */
  it.each([
    'KEY'.repeat(50_000),
    'key_'.repeat(40_000),
    '"a'.repeat(80_000),
    'x://a:'.repeat(30_000),
    'a.'.repeat(500_000),
    'aKey'.repeat(60_000),
  ])('takes time in proportion to the text, however it is made', (text) => {
    const startedAt = performance.now()
    expect(withoutSecrets(text)).toBe(text)
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })

  it('takes time in proportion to a long value of closing brackets', () => {
    for (const text of [
      `password: a${']'.repeat(200_000)}x`,
      `Authorization: ${'a]'.repeat(200_000)}`,
    ]) {
      const startedAt = performance.now()
      withoutSecrets(text)
      expect(performance.now() - startedAt).toBeLessThan(1_000)
    }
  })

  it('takes time in proportion to an unclosed quoted value of escapes', () => {
    const startedAt = performance.now()
    expect(withoutSecrets(`TOKEN="${'\\x'.repeat(80_000)}`)).toBe('TOKEN=[REDACTED]')
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })
})

describe('partsOf', () => {
  const token = `github_pat_${'A'.repeat(60)}`

  it('cuts a long document into parts at line ends, and says where it was cut short', () => {
    const line = `${'x'.repeat(999)}\n`
    const parts = partsOf(line.repeat(1_500))
    expect(parts.every((part) => part.length <= 100_000)).toBe(true)
    expect(parts.slice(0, -1).every((part) => part.endsWith('\n'))).toBe(true)
    expect(parts.join('').length).toBeLessThanOrEqual(1_000_000)
    expect(parts.at(-1)).toMatch(/\[The rest is too long to keep\]$/)
  })

  /**
   * Redaction left the cut text short of the limit, so the cut's last stretch is all that would
   * have been dropped: a key the cut ran through goes with it, and the document still says it was
   * cut short.
   */
  it('drops a key the cut ran through though redaction left the text short', () => {
    const before = `TOKEN=${'x'.repeat(200_000)}\n${'a'.repeat(809_973)} `
    const text = `${before}${token} and more ${'b'.repeat(100_000)}`
    const kept = partsOf(text).join('')
    expect(kept).not.toContain('github_pat_')
    expect(kept).toMatch(/\[The rest is too long to keep\]$/)
  })

  /** Read only up to the cut, the first characters of a key there would be kept as text. */
  it('finds a credential the cut runs through', () => {
    const text = `${'x'.repeat(999_950)} ${token} and more`
    expect(partsOf(text).join('')).not.toContain('github_pat_')
  })
})
