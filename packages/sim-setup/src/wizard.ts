import { spawnSync } from 'node:child_process'
import { showBanner } from './banner'
import { loadCheckContext, runChecks } from './checks'
import { SETUP_CONTEXT } from './context'
import { type Detection, runDetection } from './detect'
import { archiveEnvFile, ROOT } from './env-files'
import { runComposeMode } from './modes/compose'
import { runDevMode } from './modes/dev'
import { runK8sMode } from './modes/k8s'
import { ensurePortsFree } from './ports'
import * as p from './prompter'
import { glyph, theme } from './theme'
import { signupUrl } from './urls'

type WizardMode = 'compose' | 'dev' | 'k8s'

export interface WizardFlags {
  quick: boolean
  mode?: WizardMode
  /** Public origin for a Compose install, already validated by argument parsing. */
  url?: string
}

async function handleExistingConfig(detection: Detection): Promise<'continue' | 'doctor'> {
  // Root counts: a compose install writes only `.env`, so excluding it made a
  // configured machine look unconfigured and silently re-run from scratch.
  const present = Object.entries(detection.envFiles)
    .filter(([, exists]) => exists)
    .map(([target]) => (target === 'root' ? '.env' : `${target}/.env`))
  if (present.length === 0) return 'continue'
  const choice = await p.select({
    message: `Found existing config (${present.join(', ')}) — what should we do?`,
    options: [
      { value: 'keep', label: 'Keep it', hint: 'run doctor against the current setup and exit' },
      {
        value: 'review',
        label: 'Review and update',
        hint: 'walk the wizard with current values prefilled',
      },
      { value: 'reset', label: 'Reset', hint: 'archive current .env files and start fresh' },
    ],
    initialValue: 'keep',
  })
  if (choice === 'keep') return 'doctor'
  if (choice === 'reset') {
    for (const target of ['sim', 'realtime', 'db', 'root'] as const) {
      const backup = archiveEnvFile(target)
      if (backup) p.log.step(`Archived ${backup}`)
    }
  }
  return 'continue'
}

/**
 * docker-compose.prod.yml caps the app container at 8G. Docker reports a VM set
 * to 8 GB as about 7.7 GiB, so the threshold sits just under it.
 */
const LOW_DOCKER_MEM_GB = 7.5
const LOW_DISK_GB = 15

async function selectMode(detection: Detection, flags: WizardFlags): Promise<WizardMode> {
  if (SETUP_CONTEXT.kind === 'standalone') {
    if (flags.mode && flags.mode !== 'compose') {
      throw new Error(
        `${flags.mode} mode requires a Sim source checkout; run from a cloned Sim repository or choose --mode compose.`
      )
    }
    return 'compose'
  }
  if (flags.mode) return flags.mode
  // A public URL only means something for Compose, so it answers the question.
  if (flags.url) return 'compose'
  const { dockerMemGb } = detection.specs
  const vm = dockerMemGb !== null ? ` · VM ${dockerMemGb}GB` : ''
  const composeState = detection.dockerRunning ? `Docker ready${vm}` : 'Docker is NOT running'
  const k8sState = detection.kubeContext
    ? `context: ${detection.kubeContext}${vm}`
    : detection.binaries.kind
      ? `kind available${vm}`
      : 'needs kind or Docker Desktop k8s'
  return p.select({
    message: 'How do you want to run Sim?',
    options: [
      {
        value: 'compose',
        label: 'Docker Compose',
        hint: `Run bundled Sim, fastest way to start · ${composeState}`,
      },
      {
        value: 'dev',
        label: 'Local dev (bun run dev:full)',
        hint: 'Work on Sim itself · app :3000 + realtime :3002',
      },
      {
        value: 'k8s',
        label: 'Kubernetes (helm)',
        hint: `Test a production-style k8s deploy · ${k8sState}`,
      },
    ],
    // Always Compose: it is the fastest path and the one most people want. A
    // stopped Docker is not a reason to steer them to a source checkout — the
    // compose path offers to start Docker Desktop itself.
    initialValue: 'compose',
  })
}

/** Spec warnings before committing to a mode — informed choice, no silent degradation. */
function warnLowSpecs(detection: Detection, mode: WizardMode): void {
  const { dockerMemGb, freeDiskGb } = detection.specs
  if (
    (mode === 'compose' || mode === 'k8s') &&
    dockerMemGb !== null &&
    dockerMemGb < LOW_DOCKER_MEM_GB
  ) {
    p.log.warn(
      `Docker's VM has only ${dockerMemGb}GB of memory${mode === 'k8s' ? ' — pods will likely sit Pending or OOM' : ' — containers may OOM'}. Raise it to at least 8GB in Docker Desktop → Settings → Resources.`
    )
  }
  if ((mode === 'compose' || mode === 'k8s') && freeDiskGb !== null && freeDiskGb < LOW_DISK_GB) {
    p.log.warn(`Only ${freeDiskGb}GB of free disk — image pulls need 5-10GB.`)
  }
}

async function finalVerify(): Promise<void> {
  const findings = await runChecks(loadCheckContext(true), ['live'])
  for (const finding of findings) {
    console.log(` ${glyph[finding.status]} ${finding.message}`)
  }
}

export async function runWizard(flags: WizardFlags): Promise<void> {
  p.requireTerminal('The setup wizard', [
    `run ${theme.command('npx sim-setup')} in a terminal; over SSH, connect with ssh -t`,
    'to script an install, write .env yourself and follow https://docs.sim.ai/platform/self-hosting/docker',
  ])
  // Detection is ~600ms of subprocess work and the banner is ~600ms of animation
  // with nothing to do — overlap them so the spinner below usually resolves at once.
  const detecting = runDetection()
  await showBanner()

  const spin = p.spinner()
  spin.start('Looking at what you already have…')
  const detection = await detecting
  spin.stop(
    `Detected: docker ${detection.dockerRunning ? '✓' : '✗'} · postgres ${detection.postgresPortOpen ? '✓' : '✗'} · ` +
      `${detection.shellLlmKeys.length} shell LLM key${detection.shellLlmKeys.length === 1 ? '' : 's'}` +
      (detection.kubeContext ? ` · kube: ${detection.kubeContext}` : '')
  )

  if ((await handleExistingConfig(detection)) === 'doctor') {
    const { runDoctor } = await import('./doctor')
    process.exitCode = await runDoctor({ fix: false, json: false })
    return
  }

  const quick =
    flags.quick ||
    (await p.select({
      message: 'Setup style?',
      options: [
        { value: 'quick', label: 'Quick', hint: 'sensible defaults, minimal questions' },
        {
          value: 'custom',
          label: 'Custom',
          hint: 'every option: where Redis lives, trigger.dev, image variants',
        },
      ],
      initialValue: 'quick',
    })) === 'quick'

  const mode = await selectMode(detection, flags)
  warnLowSpecs(detection, mode)
  let startDevNow = false
  let devScript = 'dev:full'
  let openUrl = signupUrl()
  if (mode === 'compose') openUrl = signupUrl(await runComposeMode(detection, quick, flags.url))
  else if (mode === 'dev') {
    const dev = await runDevMode(detection, quick)
    startDevNow = dev.startNow
    devScript = dev.script
  } else await runK8sMode(detection)

  if (mode !== 'k8s' && !startDevNow) await finalVerify()

  p.note(
    [
      mode === 'k8s' ? `port-forward, then open ${openUrl}` : `open ${openUrl}`,
      'manage it:  npx sim-setup start · stop · update · status · logs',
      'check your setup:  npx sim-setup doctor',
      mode === 'dev' && !startDevNow ? `start Sim:  bun run ${devScript}` : null,
    ]
      .filter(Boolean)
      .join('\n'),
    'Next steps'
  )
  p.outro(theme.accent('Sim is ready.'))

  if (mode === 'compose' && process.platform === 'darwin') {
    spawnSync('open', [openUrl], { stdio: 'ignore' })
  }
  if (startDevNow) {
    // dev:full binds 3000 (app) and 3002 (realtime) — resolve any conflict
    // (e.g. another worktree's dev server) before starting, instead of spawning
    // a server that fails to bind. If the user leaves the ports, skip the start.
    if (await ensurePortsFree([3000, 3002])) {
      const child = spawnSync('bun', ['run', devScript], { cwd: ROOT, stdio: 'inherit' })
      process.exitCode = child.status ?? 0
    } else {
      p.log.warn(
        `Ports still in use — Sim wasn't started. Free them, then run ${theme.command(`bun run ${devScript}`)}.`
      )
    }
  }
}
