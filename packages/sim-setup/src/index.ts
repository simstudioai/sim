#!/usr/bin/env node
import { getErrorMessage } from '@sim/utils/errors'
import { parseSetupArguments, SETUP_FEATURE_USAGE, SetupArgumentError } from './arguments'
import { SetupError } from './errors'
import { exitWith, restoreTerminal } from './terminal'
import { theme } from './theme'
import { SETUP_VERSION } from './version'

const USAGE = `Usage:
  sim-setup [--quick] [--dir <path>] [--mode compose|dev|k8s] [--url <public url>]
  sim-setup config                         show configured capabilities and integrations
  sim-setup add <feature>                  configure ${SETUP_FEATURE_USAGE}
  sim-setup desktop [--url <url>] [--no-open]  find this deployment's desktop app installer
  sim-setup doctor [--fix] [--json]        check your setup
  sim-setup start | stop | restart [--yes] start, stop, or apply .env changes
  sim-setup update [--yes]                 upgrade to the SIM_VERSION in .env (pins the newest if unset)
  sim-setup status                         show what's installed and healthy
  sim-setup logs                           follow logs
  sim-setup down [--yes]                   remove containers (data kept)
  sim-setup reset [--yes]                  archive .env + wipe managed data

--dir <path> works with every command and names the installation directory.
--url sets the public origin a Compose install is served at (default http://localhost:3000).
--yes confirms up front; without a terminal, update, down and reset need it, and start
and restart need it only when the app container still holds uploads.
Note: dev and k8s modes require a Sim source checkout.`

/** Only the wizard resumes from where it failed; other commands just run again. */
let resumable = false

async function main(): Promise<void> {
  const invocation = parseSetupArguments(process.argv.slice(2))
  if (invocation.kind === 'version') {
    console.log(SETUP_VERSION)
    return
  }
  if (invocation.kind === 'help') {
    console.log(USAGE)
    return
  }
  process.on('SIGINT', () => exitWith(130))

  if (invocation.kind === 'config') {
    const { runSetupStatus } = await import('./setup-status')
    process.exitCode = await runSetupStatus()
    return
  }

  if (invocation.kind === 'add') {
    const { runFeatureSetup } = await import('./feature-setup')
    await runFeatureSetup(invocation.feature, invocation.args)
    return
  }

  if (invocation.kind === 'desktop') {
    const { runDesktop } = await import('./desktop')
    process.exitCode = await runDesktop({ url: invocation.url, noOpen: invocation.noOpen })
    return
  }

  if (invocation.kind === 'doctor') {
    const { runDoctor } = await import('./doctor')
    process.exitCode = await runDoctor({ fix: invocation.fix, json: invocation.json })
    return
  }

  if (invocation.kind === 'lifecycle') {
    const { runLifecycle } = await import('./lifecycle')
    process.exitCode = await runLifecycle(invocation.command, { yes: invocation.yes })
    return
  }

  if (invocation.kind === 'wizard') {
    const { runWizard } = await import('./wizard')
    resumable = Boolean(process.stdin.isTTY)
    await runWizard({ quick: invocation.quick, mode: invocation.mode, url: invocation.url })
    return
  }
}

function renderFailure(error: unknown): void {
  const hints = error instanceof SetupError ? error.hints : []
  console.error()
  console.error(`${theme.error('✗ Setup failed')}\n`)
  console.error(`  ${getErrorMessage(error).split('\n').join('\n  ')}`)
  if (hints.length > 0) {
    console.error(`\n  ${theme.heading('Try:')}`)
    for (const hint of hints) {
      console.error(`   ${theme.muted('•')} ${hint}`)
    }
  }
  if (resumable) {
    console.error(
      `\n  ${theme.muted('Your progress is saved — re-run')} ${theme.command('npx sim-setup')} ${theme.muted('to pick up where you left off.')}`
    )
  }
}

main()
  .catch((error) => {
    if (error instanceof SetupArgumentError) {
      console.error(`Error: ${error.message}\n`)
      console.error(USAGE)
    } else {
      renderFailure(error)
    }
    process.exitCode = 1
  })
  .finally(restoreTerminal)
