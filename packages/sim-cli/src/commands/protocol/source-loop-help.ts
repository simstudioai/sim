/**
 * The group help of `sim workflows source` and `sim workspaces source`: the edit loop and the
 * flags it needs, so a reader of the group needs no command's own `--help` to start.
 */
import { SOURCE_DRIFT_EXIT_CODE, SOURCE_LOCAL_CHANGES_EXIT_CODE } from '../../exit-codes'
import { SOURCE_AGENTS_FILE } from './source-dir'
import type { PrimerSurface } from './source-primer'

/** Where the commands of either group find their workspace. */
const WORKSPACE_LINE = `Workspace: a directory records it (.sim/base.json, or a starter's .sim/starter.json); other
commands take -w <id> or SIM_WORKSPACE (a variable holding "--workspace <id>" is one argument: keep
only the ID in it).`

/** Where an author reads a run's result after running the workflow the source defines. */
const RUN_LOGS_LINE = `Rerun or debug: \`sim workflows run <workflowId> --dry --trigger <name> --input '{…}'\`
(writes stubbed, listed under sideEffects; --allow <block> sends one block's, --draft sends all);
\`sim logs get <runId> --trace --no-include-workflow-state\` shows each block's resolved inputs and
errors (\`sim logs list --workflow <workflowId>\` lists runs).`

/** The status line both groups end with, for a directory at `dir`. */
function statusLine(group: string, dir: string): string {
  return `\`${group} status --dir ${dir}\`: what applying would do and whether the server changed
(exit 0 clean, ${SOURCE_LOCAL_CHANGES_EXIT_CODE} your edits only, ${SOURCE_DRIFT_EXIT_CODE} the server changed). Exit codes and editing rules: ${SOURCE_AGENTS_FILE}.`
}

/**
 * The top of `sim workflows source --help` on `surface`, above the usage line: what a workflow's
 * source leaves out, so a task that changes a table starts in the command that changes it.
 */
export function workflowSourceScopeHelp(surface: PrimerSurface): string {
  const tables =
    surface === 'chat'
      ? `change a table's columns before the get, whose
table types miss a later change: \`sim tables columns create <table> --column '{…}'\` or \`sim
tables columns update <table> --column-name <column> --updates '{…}'\`; its rows with \`sim tables
rows update <table> <row> --data '{…}'\``
      : `edit a table's columns and rows with
\`sim workspaces source get --dir <dir>\` (tables/<key>.ts), read rows with \`sim tables rows
list <table>\``
  return `A workflow's source holds that workflow alone: ${tables}. \`workflows source get\` names the tables a workflow uses (\`tables\`).
`
}

const GET_LINE = `  sim workflows source get <workflow> --dir ./wf && cat ./wf/${SOURCE_AGENTS_FILE}`

const WORKFLOW_LOOP =
  'sim workflows source check --dir ./wf && sim workflows source apply --dir ./wf --yes'

/** What an apply prints about the files it rewrote, so an agent need not reread them. */
const REWROTE = 'listing the lines it changed under rewrote'

const CHAIN_STOPS =
  'A non-zero exit stops the chain at the first failure; fix what it reported and run it again.'

/**
 * How `sim workflows source --help` starts a new workflow on each surface: a coding agent reads the
 * starter's guide in the same shell call, as it does after a get; the chat has the primer already.
 */
const NEW_WORKFLOW_LINES: Record<PrimerSurface, string> = {
  cli: `A new workflow: \`sim workflows source create --dir ./new --workspace <workspaceId> && cat
./new/${SOURCE_AGENTS_FILE}\` writes a starter and its guide; edit and check it, then
\`create --dir ./new --yes --run '{…}' --deploy\`.`,
  chat: `A new workflow: \`sim workflows source create --dir ./new --workspace <workspaceId>\` writes a
starter; edit and check it, then \`create --dir ./new --yes\`.`,
}

/**
 * The loop lines of `sim workflows source --help` on each surface: a coding agent chains the test
 * run and the deploy onto the apply, while the chat's shell refuses a synchronous run, so it tests
 * and deploys through `sim_cli`.
 */
const WORKFLOW_LOOP_LINES: Record<PrimerSurface, string> = {
  cli: `The loop, two shell calls (<workflow>: its id or exact name):
${GET_LINE}
  edit every file, then: ${WORKFLOW_LOOP} --run '{…}' --deploy
${CHAIN_STOPS} check
compiles and type-checks (TypeScript installs on first run; --no-types skips it); apply re-checks,
saves the draft and rewrites the files, ${REWROTE}; --run dry-runs
that input on the saved draft (writes stubbed, listed under run.sideEffects); --deploy deploys only
if that run completed (without it the draft stays undeployed).`,
  chat: `The loop, two calls in run_code's shell (<workflow>: its id or exact name):
${GET_LINE}
  edit every file, then: ${WORKFLOW_LOOP}
then test the saved draft with sim_cli (the shell refuses a synchronous run):
  workflows run <workflowId> --dry --trigger <name> --input '{…}' --dir ./wf
and once it completes, deploy that draft with sim_cli:
  workflows deploy <workflowId> --expected-draft-fingerprint <fingerprint in ./wf/.sim/base.json>
${CHAIN_STOPS} check
compiles and type-checks (--no-types skips it); apply re-checks, saves the draft and rewrites the
files, ${REWROTE}.`,
}

/**
 * \`sim workflows source --help\` on \`surface\`, after the command list. The get reads the primer
 * in the same shell call, so the agent edits without a turn spent opening it.
 */
export function workflowSourceLoopHelp(surface: PrimerSurface): string {
  return `
${WORKFLOW_LOOP_LINES[surface]} --allow-delete lets an edit remove a block or variable; apply --dry only
prints the plan; get --force replaces unapplied edits or another workflow's source.
A large workflow: chain \`&& sim workflows source find '<Block>' '<Block>' --dir ./wf\` onto the
get, naming every block the change touches: it prints only those (lines, function file, wiring,
readers), not the whole workflow.ts.
${NEW_WORKFLOW_LINES[surface]}
${WORKSPACE_LINE}
${RUN_LOGS_LINE}
${statusLine('sim workflows source', './wf')}`
}

/** `sim workspaces source --help`, after the command list. */
export const WORKSPACE_SOURCE_LOOP_HELP = `
The loop, two shell calls:
  sim workspaces source get --dir ./ws && cat ./ws/${SOURCE_AGENTS_FILE}
  edit every file (a new workflow: workflows/<key>/workflow.ts), then:
  sim workspaces source check --dir ./ws && sim workspaces source apply --dir ./ws --yes --run <key>='{…}'
${CHAIN_STOPS} check
compiles and type-checks (TypeScript installs on first run; --no-types skips it); apply re-checks
and writes the workspace, ${REWROTE}; --run <key>='{…}' (one per workflow, <key> its
workflows/<key>/ folder) dry-runs that input on the saved draft: code runs and GET fetches are
sent (point them at test resources); writes are stubbed and listed under runs[].sideEffects, whose
.unchecked lists sandboxed code that really ran, network requests included, and .omitted counts
entries left out. A workflow with several triggers takes one --run '<key>.<trigger>={…}' per
trigger (its const, block key or id). Use --run when the apply changes a workflow. A workflow
deploys on apply when deployments/<key>.ts declares it; with --run, deployments/ is applied only
after every run completed, and only when every draft it publishes was test-run.
--allow-delete lets an edit remove a resource, column, rows, document, or a workflow's block or
variable; apply --dry only prints the plan; get --force replaces edits no apply has saved.
Promote dev to prod: \`sim workspaces source apply --dir ./ws --to <workspaceId> --dry\`, then --yes.
${WORKSPACE_LINE}
${RUN_LOGS_LINE}
${statusLine('sim workspaces source', './ws')}`
