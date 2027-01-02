import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

describe('log-message-tag', () => {
  const MODULE = 'apps/sim/lib/feature/service.ts'
  const withLogger = (...body: string[]) =>
    [
      "import { createLogger } from '@sim/logger'",
      "const logger = createLogger('Feature')",
      ...body,
    ].join('\n')

  it('flags a message that opens with an interpolated tag, also after static tags', () => {
    const source = withLogger(
      `logger.info(\`[\${requestId}] Started\`)`,
      `logger.warn(\`[\${documentId}] Retrying\`, { attempt })`,
      `logger.error(\`[Cascade] [\${dispatchId}] Failed\`)`,
      `logger.debug(\`[\${label}/phase] Complete\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5, 6])
  })

  it('flags a request id interpolated anywhere, through any receiver named like a logger', () => {
    const source = withLogger(
      `logger.error(\`Polling failed (\${requestId}):\`, error)`,
      `this.logger.info(\`Done for \${ctx.requestId}\`)`,
      `routeLogger.warn(\`Slow \${options?.requestId ?? "unknown"}\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5])
  })

  it('follows the message through concatenation, a ternary, a local const and a prefix const', () => {
    const source = withLogger(
      "logger.info('[' + requestId + '] Started')",
      `logger.info(done ? \`[\${id}] Done\` : \`Pending\`)`,
      `const message = \`[\${requestId}] Could not refresh\``,
      'logger.warn(message)',
      `const logPrefix = requestId ? \`[\${requestId}] \` : ''`,
      `logger.error(\`\${logPrefix}Failed to save\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 6, 8])
  })

  it('checks the message a helper logs for its caller', () => {
    const source = withLogger(
      `logFailureOnce(logger, \`[\${requestId}] Execution failed\`, error)`,
      `logFn.call(logger, \`Run ended (\${requestId})\`, error)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4])
  })

  it('sees optional calls, computed levels, derived loggers and log-named receivers', () => {
    const source = withLogger(
      `logger?.warn(\`[\${requestId}] Skipped\`)`,
      `logger[level](\`[\${requestId}] Done\`)`,
      `logger.withMetadata({ a }).info(\`[\${requestId}] Bound\`)`,
      `childLog.error(\`[\${requestId}] Child\`)`,
      `log2.info(\`Retry for \${reqId}\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5, 6, 7])
  })

  it('follows a let prefix but resolves each name in its own function', () => {
    const source = withLogger(
      'function first() {',
      `  let prefix = \`[\${requestId}] \``,
      `  logger.info(\`\${prefix}Saved\`)`,
      '}',
      'function second(message) {',
      '  logger.info(message)',
      '}',
      'function third() {',
      "  const prefix = 'Sync: '",
      `  logger.info(\`\${prefix}done\`)`,
      '}'
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([5])
  })

  it('stops following a let binding that is reassigned before it is logged', () => {
    const source = withLogger(
      `let message = \`[\${requestId}] Failed\``,
      "message = 'Started'",
      'logger.info(message)'
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('does not treat other uses of request ids or loggers as a tagged message', () => {
    const source = withLogger(
      `logger.info(\`Kept \${rows.filter((row) => row.requestId).length} rows\`)`,
      `logger.info(\`Approved access request \${accessRequestId}\`)`,
      `withSpan(logger, \`poll:\${requestId}\`, run)`
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('allows static messages, static tags, ids in metadata and bracketed lists mid-message', () => {
    const source = withLogger(
      "logger.info('Started', { requestId })",
      "logger.info('[Cascade] dispatch started', { requestId, dispatchId })",
      `logger.info(\`Updated columns [\${columnIds.join(", ")}] in \${tableId}\`)`,
      `logger.warn(\`Retrying \${attempt} of \${max}\`, { requestId })`
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('ignores receivers that are not loggers, modules without @sim/logger, and tests', () => {
    expect(
      hits(MODULE, withLogger(`cache.info(\`[\${requestId}] hit\`)`), 'log-message-tag')
    ).toEqual([])
    const electronLog = `import log from 'electron-log'\nlog.info(\`[\${requestId}] Started\`)`
    expect(hits('apps/desktop/src/main/window.ts', electronLog, 'log-message-tag')).toEqual([])
    const tagged = withLogger(`logger.info(\`[\${requestId}] Started\`)`)
    expect(hits('apps/sim/lib/feature/service.test.ts', tagged, 'log-message-tag')).toEqual([])
  })

  it('covers every app and package, while the apps/sim rules stay scoped to apps/sim', () => {
    const tagged = withLogger("import { a } from './a'", `logger.info(\`[\${requestId}] Started\`)`)
    expect(hits('packages/audit/src/log.ts', tagged, 'log-message-tag')).toHaveLength(1)
    expect(hits('apps/realtime/src/handlers/rooms.ts', tagged, 'log-message-tag')).toHaveLength(1)
    expect(hits('packages/audit/src/log.ts', tagged, 'relative-import')).toEqual([])
  })
})

describe('log-message-static', () => {
  const MODULE = 'apps/sim/lib/feature/service.ts'
  const withLogger = (...body: string[]) =>
    [
      "import { createLogger } from '@sim/logger'",
      "const logger = createLogger('Feature')",
      ...body,
    ].join('\n')

  it('flags a message that interpolates a value, by template, concatenation or a ternary arm', () => {
    const source = withLogger(
      `logger.info(\`Synced \${count} rows\`)`,
      "logger.error('Sync failed: ' + reason)",
      `logger.warn(done ? 'Done' : \`Pending \${id}\`)`,
      `logFailureOnce(logger, \`Lost \${name}\`, error)`
    )
    expect(lines(MODULE, source, 'log-message-static')).toEqual([3, 4, 5, 6])
    expect(hits('packages/audit/src/log.ts', source, 'log-message-static')).toHaveLength(4)
  })

  it('leaves static messages, other apps, tests and calls log-message-tag reports alone', () => {
    const fine = withLogger(
      "logger.info('Synced rows', { count })",
      "logger.info('Synced ' + 'rows')",
      'logger.info(`Synced rows`)',
      'cache.info(`hit ${key}`)'
    )
    expect(hits(MODULE, fine, 'log-message-static')).toEqual([])
    const interpolated = withLogger(`logger.info(\`Synced \${count} rows\`)`)
    expect(hits('apps/realtime/src/handlers/rooms.ts', interpolated, 'log-message-static')).toEqual(
      []
    )
    expect(
      hits('apps/sim/lib/feature/service.test.ts', interpolated, 'log-message-static')
    ).toEqual([])
    const tagged = withLogger(`logger.info(\`[\${requestId}] Synced \${count}\`)`)
    expect(hits(MODULE, tagged, 'log-message-tag')).toHaveLength(1)
    expect(hits(MODULE, tagged, 'log-message-static')).toEqual([])
  })
})

describe('log-visitor-text', () => {
  const MODULE = 'apps/sim/app/(interfaces)/chat/[identifier]/chat.tsx'
  const withLogger = (...body: string[]) =>
    [
      "import { createLogger } from '@sim/logger'",
      "const logger = createLogger('ChatClient')",
      ...body,
    ].join('\n')

  it("flags metadata that carries a visitor's text, by name, suffix, string key or spread", () => {
    const source = withLogger(
      "logger.info('Sending message', { messageToSend, conversationId })",
      "logger.info('Payload', { ...payload, files: 2 })",
      "logger.debug('Chunk', { chunk: value.slice(0, 20) })",
      "logger.warn('Reply', { 'content': reply })",
      "logger?.info('Asked', { prompt, query, input, text })"
    )
    expect(hits(MODULE, source, 'log-visitor-text')).toEqual([
      'messageToSend',
      '...',
      'chunk',
      'content',
      'prompt',
      'query',
      'input',
      'text',
    ])
  })

  it('flags metadata that is not an object literal, since it can carry the text unseen', () => {
    const source = withLogger(
      "logger.info('Sending message', payload)",
      "logger.debug('Reply', data.message)",
      "logger.warn('Parsed', JSON.parse(line))"
    )
    expect(hits(MODULE, source, 'log-visitor-text')).toEqual([
      'payload',
      'MemberExpression',
      'CallExpression',
    ])
  })

  it('flags a caught error passed whole in the browser, since a parse error quotes its input', () => {
    const source = `'use client'\n${withLogger(
      "logger.error('Send failed', error)",
      "logger.error('Parse failed', parseError)",
      "logger.error('Read failed', { fileId, err })",
      "logger.error('Download failed', { cause: error.message })",
      "logger.error('Stream failed', { reason: getErrorMessage(streamError) })"
    )}`
    expect(hits(MODULE, source, 'log-visitor-text')).toEqual([
      'error',
      'parseError',
      'err',
      'cause',
      'reason',
    ])
    const server = withLogger(
      "logger.error('Lookup failed', error)",
      "logger.error('Lookup failed', { identifier, error: getErrorMessage(error) })"
    )
    expect(hits(MODULE, server, 'log-visitor-text')).toEqual([])
  })

  it('leaves measures, ids, error names, other folders and tests alone', () => {
    const fine = withLogger(
      "logger.info('Sending message', { messageId, contentLength, textCount, inputType })",
      "logger.error('Send failed', { errorName: toError(error).name })",
      "logger.error('Parse failed', { errorName: parseError.name, status: response.status })",
      "logger.warn('Refused', { status: response.status })"
    )
    expect(hits(MODULE, fine, 'log-visitor-text')).toEqual([])
    const leaky = withLogger("logger.info('Sending message', { message })")
    expect(hits('apps/sim/app/workspace/chat.tsx', leaky, 'log-visitor-text')).toEqual([])
    expect(
      hits('apps/sim/app/(interfaces)/chat/[identifier]/chat.test.tsx', leaky, 'log-visitor-text')
    ).toEqual([])
    expect(hits(MODULE, leaky, 'log-visitor-text')).toEqual(['message'])
  })
})

describe('lru-cache-ceiling', () => {
  const MODULE = 'packages/feature/src/cache.ts'

  it('flags a cache whose options set no ceiling of their own', () => {
    const source = [
      'const a = new LRUCache({ ttl: 1000 })',
      'const b = new LRUCache<string, number>({ ...shared, ttl: 1000 })',
      'const c = new LRUCache(options)',
      'const d = new lru.LRUCache({ ttlAutopurge: true, ttl: 1000 })',
    ].join('\n')
    expect(lines(MODULE, source, 'lru-cache-ceiling')).toEqual([1, 2, 3, 4])
  })

  it('allows max or maxSize as a literal key, however the options are cast', () => {
    const source = [
      'const a = new LRUCache({ max: 500, ttl: 1000 })',
      'const b = new LRUCache({ ...shared, maxSize: 1024, sizeCalculation: (v) => v.length })',
      "const c = new LRUCache({ 'max': 10 } as Options)",
    ].join('\n')
    expect(hits(MODULE, source, 'lru-cache-ceiling')).toEqual([])
    expect(
      hits('packages/feature/src/cache.test.ts', 'new LRUCache({})', 'lru-cache-ceiling')
    ).toEqual([])
  })
})
