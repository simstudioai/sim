import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'

/**
 * Full-stack proof of the Kubernetes sandbox provider: the real Sim app, installed in the cluster
 * by the Helm chart, runs Function blocks in sandbox pods. Everything goes through supported HTTP
 * APIs: email sign-up, workspace creation, a personal API key, the v2 workflow create, state, and
 * execute endpoints, and the session-sandbox cron sweep. kubectl only observes the sandbox pods.
 *
 * The workflow fans out from its start block to three Function blocks: Python importing pandas,
 * JavaScript with an `import`, and Python writing a file to the output directory. The run must
 * complete with each block's result, at least one sandbox pod must have run it under the expected
 * RuntimeClass, and no sandbox pod may remain once the sweep has run.
 *
 * Function blocks run as one-shot code, which on Kubernetes (as on E2B) runs as the sandbox user,
 * uid 1000; only one-shot shell, dependency installs, and Pi run as root. The chart installs its
 * sandbox admission policy, so every sandbox pod here also passes it. The chart leaves
 * `TRIGGER_DEV_ENABLED` unset, so the app runs executions itself: with it set, the sandbox
 * capability reports the Kubernetes provider invalid (Trigger.dev workers cannot reach sandbox
 * pods), and the provider itself refuses to run in a worker.
 *
 * Usage (from apps/sim, with the app port-forwarded to a loopback origin and kubectl pointed at
 * the cluster). The origin must be one the app trusts (its app URL, `http://localhost:3000` when
 * `NEXT_PUBLIC_APP_URL` is unset), or sign-up answers 403 INVALID_ORIGIN:
 *   SANDBOX_K8S_APP_E2E_BASE_URL=http://localhost:3000 \
 *   SANDBOX_K8S_APP_E2E_CRON_SECRET=<the app's CRON_SECRET> \
 *   SANDBOX_K8S_APP_E2E_REPORT_PATH=/tmp/sandbox-k8s-app-report.json \
 *     bun run scripts/test-sandbox-kubernetes-app-e2e.ts
 *
 * `SANDBOX_K8S_NAMESPACE` (sim-sandboxes) and `SANDBOX_K8S_RUNTIME_CLASS` (gvisor) name what the
 * pods are checked against.
 */
const logger = createLogger('SandboxKubernetesAppE2E')
const execFileAsync = promisify(execFile)
const MANAGED_SELECTOR = 'app.kubernetes.io/managed-by=sim'
const REQUEST_TIMEOUT_MS = 60_000
/** A cold sandbox pull and three blocks fit well inside this; the app's own budget is larger. */
const EXECUTE_TIMEOUT_MS = 8 * 60_000
const POD_WATCH_INTERVAL_MS = 1_000
const POD_DRAIN_TIMEOUT_MS = 3 * 60_000
const EXPECTED_CSV = 'city,temp\nOslo,3\nLima,18\n'

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('SANDBOX_K8S_APP_E2E_BASE_URL'))
const cronSecret = requiredEnvironment('SANDBOX_K8S_APP_E2E_CRON_SECRET')
const reportPath = requiredEnvironment('SANDBOX_K8S_APP_E2E_REPORT_PATH')
const namespace = process.env.SANDBOX_K8S_NAMESPACE || 'sim-sandboxes'
const runtimeClass = process.env.SANDBOX_K8S_RUNTIME_CLASS || 'gvisor'
assert(new Set(['localhost', '127.0.0.1', '[::1]']).has(baseUrl.hostname), 'Use a loopback app')
assert.equal(baseUrl.protocol, 'http:', 'Use a port-forwarded HTTP app')
assert.equal(baseUrl.pathname, '/', 'App URL must be an origin')

const startedAt = new Date().toISOString()
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const requests: { method: string; path: string; status: number | null; durationMs: number }[] = []
const observedPods = new Map<string, { runtimeClassName: unknown; phases: string[] }>()
const facts: Record<string, unknown> = {}
const secrets: string[] = [cronSecret]

function redact(message: string): string {
  let redacted = message
  for (const secret of secrets) redacted = redacted.replaceAll(secret, '[redacted]')
  return truncate(redacted, 2000)
}

async function check(name: string, run: () => Promise<void>): Promise<void> {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info('Check passed', { name })
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: redact(getErrorMessage(error)),
    })
    throw error
  }
}

interface HttpResult {
  status: number
  headers: Headers
  body: Record<string, unknown>
}

async function request(
  method: string,
  path: string,
  options: {
    body?: unknown
    cookie?: string
    apiKey?: string
    authorization?: string
    timeoutMs?: number
  } = {}
): Promise<HttpResult> {
  const started = performance.now()
  const headers: Record<string, string> = { Origin: baseUrl.origin }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.cookie) headers.Cookie = options.cookie
  if (options.apiKey) headers['x-api-key'] = options.apiKey
  if (options.authorization) headers.Authorization = options.authorization
  let status: number | null = null
  try {
    // boundary-raw-fetch: standalone E2E drives the deployed app over HTTP via a port-forward.
    const response = await fetch(new URL(path, baseUrl), {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    })
    status = response.status
    const text = await response.text()
    let body: Record<string, unknown> = {}
    if (text) {
      try {
        body = toRecord(JSON.parse(text))
      } catch {
        body = { text: truncate(text, 2000) }
      }
    }
    return { status, headers: response.headers, body }
  } finally {
    requests.push({
      method,
      path: new URL(path, baseUrl).pathname,
      status,
      durationMs: Math.round(performance.now() - started),
    })
  }
}

function expectStatus(result: HttpResult, expected: number, what: string): Record<string, unknown> {
  assert.equal(
    result.status,
    expected,
    `${what} returned ${result.status}: ${redact(JSON.stringify(result.body))}`
  )
  return result.body
}

function requiredString(value: unknown, what: string): string {
  assert(typeof value === 'string' && value, `${what} is missing`)
  return value
}

async function sandboxPods(): Promise<Record<string, unknown>[]> {
  const { stdout } = await execFileAsync(
    'kubectl',
    ['get', 'pods', '-n', namespace, '-l', MANAGED_SELECTOR, '-o', 'json'],
    { maxBuffer: 16 * 1024 * 1024 }
  )
  return toArray(toRecord(JSON.parse(stdout)).items).filter(isRecordLike)
}

/** Records every sandbox pod seen while `run` is in flight. */
async function watchPodsDuring<T>(run: () => Promise<T>): Promise<T> {
  let watching = true
  const watcher = (async () => {
    while (watching) {
      for (const pod of await sandboxPods()) {
        const name = String(toRecord(pod.metadata).name)
        const phase = String(toRecord(pod.status).phase)
        const seen = observedPods.get(name) ?? {
          runtimeClassName: toRecord(pod.spec).runtimeClassName,
          phases: [],
        }
        if (seen.phases.at(-1) !== phase) seen.phases.push(phase)
        observedPods.set(name, seen)
      }
      await sleep(POD_WATCH_INTERVAL_MS)
    }
  })()
  try {
    return await run()
  } finally {
    watching = false
    await watcher
  }
}

function functionBlock(id: string, name: string, language: string, code: string, y: number) {
  return {
    id,
    type: 'function',
    name,
    position: { x: 400, y },
    subBlocks: {
      language: { id: 'language', type: 'dropdown', value: language },
      code: { id: 'code', type: 'code', value: code },
    },
    outputs: {},
    enabled: true,
  }
}

const PYTHON_PANDAS = [
  'import os, platform',
  'import pandas as pd',
  'frame = pd.DataFrame({"n": [1, 2, 3]})',
  'return {"sum": int(frame["n"].sum()), "pandas": pd.__version__, "uid": os.getuid(), "kernel": platform.release()}',
].join('\n')

const JAVASCRIPT_IMPORT = [
  "import { createHash } from 'node:crypto'",
  "return { digest: createHash('sha256').update('sim').digest('hex'), uid: process.getuid() }",
].join('\n')

const PYTHON_FILE = [
  'import pandas as pd',
  'pd.DataFrame({"city": ["Oslo", "Lima"], "temp": [3, 18]}).to_csv("/tmp/sim/outputs/report.csv", index=False)',
  'return "written"',
].join('\n')

async function main(): Promise<void> {
  let cookie = ''
  let apiKey = ''
  let workspaceId = ''
  let workflowId = ''
  let execution: Record<string, unknown> = {}

  await check('app is healthy', async () => {
    expectStatus(await request('GET', '/api/health'), 200, 'Health check')
    const leftover = await sandboxPods()
    assert.equal(leftover.length, 0, 'Sandbox pods exist before the run')
  })

  await check('sign up through email', async () => {
    const password = `${generateId()}Aa9!`
    secrets.push(password)
    const signup = await request('POST', '/api/auth/sign-up/email', {
      body: {
        email: `sandbox-e2e-${generateShortId(10).toLowerCase()}@example.test`,
        password,
        name: 'Sandbox E2E',
      },
    })
    expectStatus(signup, 200, 'Sign-up')
    cookie = signup.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    assert(cookie, 'Sign-up set no session cookie')
    secrets.push(cookie)
  })

  await check('create a workspace and a personal API key', async () => {
    const workspace = expectStatus(
      await request('POST', '/api/workspaces', {
        cookie,
        body: { name: 'Sandbox E2E', skipDefaultWorkflow: true },
      }),
      200,
      'Workspace create'
    )
    workspaceId = requiredString(toRecord(workspace.workspace).id, 'workspace.id')
    const created = expectStatus(
      await request('POST', '/api/users/me/api-keys', {
        cookie,
        body: { name: 'Sandbox E2E', access: 'write' },
      }),
      200,
      'API key create'
    )
    apiKey = requiredString(toRecord(created.key).key, 'key.key')
    secrets.push(apiKey)
  })

  await check('build the workflow through the v2 API', async () => {
    const created = toRecord(
      expectStatus(
        await request('POST', '/api/v2/workflows', {
          apiKey,
          body: { workspaceId, name: 'Kubernetes sandbox E2E' },
        }),
        201,
        'Workflow create'
      ).data
    )
    workflowId = requiredString(created.id, 'workflow id')
    const startId = requiredString(toRecord(toArray(created.blocks)[0]).id, 'seeded start block')
    const graph = toRecord(
      expectStatus(
        await request('GET', `/api/v2/workflows/${workflowId}/state`, { apiKey }),
        200,
        'State read'
      ).data
    )
    // Fresh UUIDs per run: block ids are unique across the database, so fixed ids fail a
    // re-run, and the execute response's `blockOutputs` projects only UUID block ids.
    const ids = { pandas: generateId(), jsimport: generateId(), fileout: generateId() }
    const blocks = {
      ...toRecord(graph.blocks),
      [ids.pandas]: functionBlock(ids.pandas, 'PythonPandas', 'python', PYTHON_PANDAS, 0),
      [ids.jsimport]: functionBlock(ids.jsimport, 'JsImport', 'javascript', JAVASCRIPT_IMPORT, 200),
      [ids.fileout]: functionBlock(ids.fileout, 'FileOut', 'python', PYTHON_FILE, 400),
    }
    const edges = Object.values(ids).map((target) => ({
      id: generateId(),
      source: startId,
      target,
      sourceHandle: 'source',
      targetHandle: 'target',
    }))
    expectStatus(
      await request('PUT', `/api/v2/workflows/${workflowId}/state`, {
        apiKey,
        body: { blocks, edges },
      }),
      200,
      'State replace'
    )
  })

  await check('execute the draft through the public API', async () => {
    execution = toRecord(
      expectStatus(
        await watchPodsDuring(() =>
          request('POST', `/api/v2/workflows/${workflowId}/execute`, {
            apiKey,
            timeoutMs: EXECUTE_TIMEOUT_MS,
            body: {
              run: { source: 'draft' },
              selectedOutputs: ['pythonpandas.result', 'jsimport.result', 'fileout.files'],
              includeFileBase64: true,
            },
          })
        ),
        200,
        'Execute'
      ).data
    )
    facts.status = execution.status
    facts.error = execution.error
    assert.equal(execution.status, 'completed', `Run ended ${String(execution.status)}`)
  })

  const outputs = toRecord(execution.blockOutputs)

  await check('Python imports pandas in the sandbox as uid 1000', async () => {
    const result = toRecord(outputs['pythonpandas.result'])
    facts.python = result
    assert.equal(result.sum, 6)
    assert.equal(typeof result.pandas, 'string')
    assert.equal(result.uid, 1000)
  })

  await check('JavaScript with an import runs in the sandbox', async () => {
    const result = toRecord(outputs['jsimport.result'])
    facts.javascript = result
    assert.equal(result.digest, createHash('sha256').update('sim').digest('hex'))
    assert.equal(result.uid, 1000)
  })

  await check('a file written to the output directory comes back', async () => {
    const files = toArray(outputs['fileout.files']).map(toRecord)
    facts.files = files.map(({ name, size, type }) => ({ name, size, type }))
    assert.equal(files.length, 1, 'Expected exactly one output file')
    assert.equal(files[0].name, 'report.csv')
    assert.equal(files[0].size, Buffer.byteLength(EXPECTED_CSV))
    const { base64 } = files[0]
    assert.ok(typeof base64 === 'string', 'Expected the file contents as base64')
    assert.equal(Buffer.from(base64, 'base64').toString('utf8'), EXPECTED_CSV)
  })

  await check('the run used sandbox pods under the isolation runtime', async () => {
    facts.observedPods = Object.fromEntries(observedPods)
    assert(observedPods.size > 0, 'No sandbox pod was observed during the run')
    for (const [name, pod] of observedPods) {
      assert.equal(pod.runtimeClassName, runtimeClass, `Pod ${name} runs outside ${runtimeClass}`)
    }
  })

  await check('no sandbox pods remain after the sweep', async () => {
    expectStatus(
      await request('GET', '/api/cron/cleanup-session-sandboxes', {
        authorization: `Bearer ${cronSecret}`,
      }),
      200,
      'Session sandbox sweep'
    )
    const deadline = Date.now() + POD_DRAIN_TIMEOUT_MS
    let remaining = await sandboxPods()
    while (remaining.length > 0 && Date.now() < deadline) {
      await sleep(2_000)
      remaining = await sandboxPods()
    }
    assert.deepEqual(
      remaining.map((pod) => String(toRecord(pod.metadata).name)),
      [],
      'Sandbox pods remain'
    )
  })
}

main()
  .catch((error: unknown) => {
    logger.error('Kubernetes sandbox app E2E failed', { error: redact(getErrorMessage(error)) })
    process.exitCode = 1
  })
  .finally(async () => {
    await writeFile(
      reportPath,
      `${JSON.stringify(
        {
          startedAt,
          finishedAt: new Date().toISOString(),
          status: process.exitCode ? 'failed' : 'passed',
          namespace,
          runtimeClass,
          checks,
          requests,
          facts,
        },
        null,
        2
      )}\n`
    )
  })
