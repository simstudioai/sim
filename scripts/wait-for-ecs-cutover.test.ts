import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../.github/scripts/wait-for-ecs-cutover.sh', import.meta.url))
const DIGEST = `sha256:${'a'.repeat(64)}`
const OTHER_DIGEST = `sha256:${'b'.repeat(64)}`
const SINCE_EPOCH = 1000

interface Execution {
  id: string
  digest: string
  start: number
  status: string
}

/** What the pipeline and CodeDeploy report during one poll. */
interface World {
  executions: Execution[]
  /** The execution whose CodeDeploy action is live in the Deploy stage, and its deployment. */
  deploying?: { execution: string; deployment: string }
  deployments?: Record<string, { status: string; allowTraffic: string }>
}

/**
 * Answers the script's `aws` calls from the poll's world, already shaped by the script's
 * `--query`. Unknown calls exit 98 so a new call the stand-in does not model fails loudly.
 */
const AWS_STUB = `
import json, os, sys
poll, args = int(sys.argv[1]), sys.argv[2:]
while args and args[0].startswith("--cli-"):
    args = args[2:]
service, op, rest = args[0], args[1], args[2:]
opts = dict(zip(rest[::2], rest[1::2]))
worlds = json.loads(os.environ["WORLDS"])
world = worlds[min(poll, len(worlds) - 1)]
executions = {e["id"]: e for e in world["executions"]}
deploying = world.get("deploying")
deployments = world.get("deployments", {})
if op == "list-pipeline-executions":
    print(json.dumps([{"pipelineExecutionId": e["id"], "startTime": e["start"],
                       "sourceRevisions": [{"actionName": "ECR_Source", "revisionId": e["digest"]}]}
                      for e in world["executions"]]))
elif op == "get-pipeline-execution":
    print(executions[opts["--pipeline-execution-id"]]["status"])
elif op == "get-pipeline-state":
    print(json.dumps(deploying and {
        "latestExecution": {"pipelineExecutionId": deploying["execution"]},
        "actionStates": [{"actionName": "Deploy", "latestExecution": {
            "actionExecutionId": "action-" + deploying["execution"],
            "externalExecutionId": deploying["deployment"]}}]}))
elif op == "list-action-executions":
    execution = opts["--filter"].split("=", 1)[1]
    live = deploying and deploying["execution"] == execution
    print(json.dumps([{"actionName": "Deploy", "actionExecutionId": "action-" + execution,
                       "startTime": 1, "status": "InProgress",
                       "input": {"actionTypeId": {"provider": "CodeDeployToECS"}}}] if live else []))
elif op == "get-deployment":
    print(deployments[opts["--deployment-id"]]["status"])
elif op == "list-deployment-targets":
    print("app-target")
elif op == "get-deployment-target":
    print(deployments[opts["--deployment-id"]]["allowTraffic"])
else:
    sys.exit(98)
`

/**
 * Runs the real script with `aws` answered by the stand-in from the current poll's world (the
 * last repeats) and `sleep` advancing the poll instead of waiting.
 */
function runCutover(worlds: World[]) {
  return spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       poll=0
       aws() { python3 -c "$AWS_STUB" "$poll" "$@"; }
       sleep() { poll=$((poll + 1)); }
       source "$1" app-pipeline "$DIGEST" "$SINCE_EPOCH"`,
      'wait-for-ecs-cutover-fixture',
      script,
    ],
    {
      timeout: 10_000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        AWS_STUB,
        WORLDS: JSON.stringify(worlds),
        DIGEST,
        SINCE_EPOCH: String(SINCE_EPOCH),
        POLL_INTERVAL: '1',
        OVERALL_TIMEOUT: '60',
      },
    }
  )
}

const execution = (id: string, status: string, digest = DIGEST): Execution => ({
  id,
  digest,
  start: SINCE_EPOCH + Number(id.slice(1)),
  status,
})
const deploying = (id: string, allowTraffic: string): Partial<World> => ({
  deploying: { execution: id, deployment: `d-${id}` },
  deployments: { [`d-${id}`]: { status: 'InProgress', allowTraffic } },
})

describe('wait-for-ecs-cutover.sh', () => {
  it('returns once its execution cuts traffic over on every target', () => {
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')] },
      { executions: [execution('E1', 'InProgress')], ...deploying('E1', 'Pending') },
      { executions: [execution('E1', 'InProgress')], ...deploying('E1', 'Succeeded') },
    ])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Traffic cutover complete')
  })

  it('follows a superseding execution of the same digest through its cutover', () => {
    const superseded = [execution('E1', 'Superseded'), execution('E2', 'InProgress')]
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')] },
      { executions: superseded },
      { executions: superseded, ...deploying('E2', 'Pending') },
      { executions: superseded, ...deploying('E2', 'Succeeded') },
    ])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('superseded by E2')
    expect(result.stdout).toContain('Traffic cutover complete')
  })

  it('succeeds when a same-digest execution starts after its cutover', () => {
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')], ...deploying('E1', 'Pending') },
      {
        executions: [execution('E1', 'Succeeded'), execution('E2', 'InProgress')],
        ...deploying('E1', 'Succeeded'),
      },
    ])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Traffic cutover complete')
  })

  it('fails when a different digest supersedes its execution', () => {
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')] },
      {
        executions: [execution('E1', 'Superseded'), execution('E2', 'InProgress', OTHER_DIGEST)],
      },
    ])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('does not match this app digest')
  })

  it('fails when a different digest starts after its cutover', () => {
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')], ...deploying('E1', 'Pending') },
      {
        executions: [execution('E1', 'Succeeded'), execution('E2', 'InProgress', OTHER_DIGEST)],
        ...deploying('E1', 'Succeeded'),
      },
    ])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('carries a different app digest')
    expect(result.stdout).not.toContain('Traffic cutover complete')
  })

  it('fails when a different digest started between its execution and a newer same-digest one', () => {
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')], ...deploying('E1', 'Pending') },
      {
        executions: [
          execution('E1', 'Succeeded'),
          execution('E2', 'InProgress', OTHER_DIGEST),
          execution('E3', 'InProgress'),
        ],
        ...deploying('E1', 'Succeeded'),
      },
    ])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('carries a different app digest')
    expect(result.stdout).not.toContain('Traffic cutover complete')
  })

  it('fails when a different digest ran between its superseded execution and the one it followed', () => {
    const executions = [
      execution('E1', 'Superseded'),
      execution('E2', 'Superseded', OTHER_DIGEST),
      execution('E3', 'InProgress'),
    ]
    const result = runCutover([
      { executions: [execution('E1', 'InProgress')] },
      { executions },
      { executions, ...deploying('E3', 'Succeeded') },
    ])
    expect(result.stdout).toContain('superseded by E3')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('carries a different app digest')
    expect(result.stdout).not.toContain('Traffic cutover complete')
  })

  it('fails when its superseded execution is still the newest', () => {
    const result = runCutover([{ executions: [execution('E1', 'Superseded')] }])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('ended in Superseded')
  })

  it('fails on a pipeline status it does not know', () => {
    const result = runCutover([{ executions: [execution('E1', 'Unrecognized')] }])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('unexpected pipeline status: Unrecognized')
  })

  it.each(['Failed', 'Stopped', 'Stopping', 'Cancelled'])(
    'fails when its execution ends %s',
    (status) => {
      const result = runCutover([{ executions: [execution('E1', status)] }])
      expect(result.status).toBe(1)
      expect(result.stdout).toContain(`ended in ${status}`)
    }
  )
})
