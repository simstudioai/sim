import { isTerminalControlKey } from '@sim/terminal-protocol'
import { isPlainRecord, omit, toRecord } from '@sim/utils/object'
import {
  BrowserInsertText,
  BrowserNavigate,
  BrowserOpenTab,
  BrowserOpenUrl,
  BrowserType,
  RunCode,
  RunFunction,
  Terminal,
} from '@/lib/mothership/generated/tool-catalog-v1'

/**
 * The only arguments an approval title may read: ids that Sim resolves to real
 * names, switches that pick the verb, and the parsed CLI request. Any other
 * argument could be the model's own words.
 */
const TITLE_KEYS: ReadonlySet<string> = new Set([
  'workflowId',
  'blockId',
  'startBlockId',
  'stopAfterBlockId',
  'operation',
  'action',
  'checked',
  'enabled',
  'approved',
  'request',
])

/**
 * Characters that reorder text, hide it, or draw as blank space. Plain spaces,
 * tabs and line breaks stay, and so do the marks that shape words and emoji.
 */
const DECEPTIVE_CHARACTER =
  /(?![\n\t ]|\u200c|\u200d|\ufe0f)[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu

/** Enough lines that look blank to push what follows them out of view. */
const BLANK_LINES = /\n(?:(?:[^\S\n]|\u200c|\u200d|\ufe0f)*\n){3,}/g

interface ApprovalArgument {
  label: string
  path: readonly string[]
}

const COMMAND: ApprovalArgument = { label: 'Command', path: ['args', 'command'] }
const CODE: ApprovalArgument = { label: 'Code', path: ['code'] }
const URL_ARGUMENT: ApprovalArgument = { label: 'URL', path: ['url'] }
const TEXT: ApprovalArgument = { label: 'Text', path: ['text'] }
const CLI_COMMAND: ApprovalArgument = { label: 'Command', path: ['request', 'invocation', 'argv'] }

const LEADING_ARGUMENTS: ReadonlyMap<string, ApprovalArgument> = new Map([
  [RunCode.id, CODE],
  [RunFunction.id, CODE],
  [BrowserNavigate.id, URL_ARGUMENT],
  [BrowserOpenUrl.id, URL_ARGUMENT],
  [BrowserOpenTab.id, URL_ARGUMENT],
  [BrowserType.id, TEXT],
  [BrowserInsertText.id, TEXT],
])

interface ToolApprovalField {
  label: string
  value: string
}

/** The arguments a title may be built from while its call waits for a decision. */
export function toolApprovalTitleArgs(
  params: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  return params && Object.fromEntries(Object.entries(params).filter(([key]) => TITLE_KEYS.has(key)))
}

/** Spells out characters that would make text read differently from what it is. */
export function revealHiddenText(text: string): string {
  return text
    .replace(DECEPTIVE_CHARACTER, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`)
    .replace(BLANK_LINES, (lines) => `\n[${lines.split('\n').length - 2} blank lines]\n`)
}

/**
 * What the desktop terminal sends for `input`: valid keys when there are any,
 * otherwise text. A list mixing keys with other text leads with nothing, because
 * the terminal drops that text.
 */
function terminalInput(args: unknown): ApprovalArgument | undefined {
  const { keys, key } = toRecord(args)
  if (Array.isArray(keys) && keys.length > 0) {
    if (keys.every(isTerminalControlKey)) return { label: 'Keys', path: ['args', 'keys'] }
    if (keys.some(isTerminalControlKey)) return undefined
  } else if (isTerminalControlKey(key)) {
    return { label: 'Key', path: ['args', 'key'] }
  }
  return { label: 'Text', path: ['args', 'text'] }
}

/**
 * The argument that decides what a call does. It must be one the tool acts on:
 * an argument the tool ignores could be a decoy.
 */
function leadingArgument(
  toolName: string,
  params: Record<string, unknown>
): ApprovalArgument | undefined {
  if (toolName === Terminal.id) {
    if (params.operation === 'run') return COMMAND
    return params.operation === 'input' ? terminalInput(params.args) : undefined
  }
  if (toolName === 'sim_cli' || toolName.startsWith('cli_')) return CLI_COMMAND
  return LEADING_ARGUMENTS.get(toolName)
}

/** Splits the value at `path` from everything else, dropping parents it leaves empty. */
function takeAtPath(
  source: Record<string, unknown>,
  [key, ...path]: readonly string[]
): { value: unknown; rest: Record<string, unknown> } {
  const child = source[key]
  const others = omit(source, [key])
  if (path.length === 0) return { value: child, rest: others }
  if (!isPlainRecord(child)) return { value: undefined, rest: source }
  const { value, rest } = takeAtPath(child, path)
  return { value, rest: Object.keys(rest).length > 0 ? { ...others, [key]: rest } : others }
}

/** One argument per line, shortest first, so a long one cannot push another out of view. */
function describeArguments(params: Record<string, unknown>): string {
  return Object.entries(params)
    .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value, null, 2)}`)
    .sort((a, b) => a.length - b.length)
    .join('\n')
}

/**
 * Everything a person approves when they allow a call: the command, code or
 * target first (or the tool itself when it has none), then every other argument.
 */
export function toolApprovalFields(
  toolName: string,
  params: Record<string, unknown> = {}
): ToolApprovalField[] {
  const lead = leadingArgument(toolName, params)
  const { value, rest } = lead ? takeAtPath(params, lead.path) : { value: undefined, rest: params }
  const hasLead = lead !== undefined && value !== undefined
  const first = hasLead
    ? { label: lead.label, value: typeof value === 'string' ? value : JSON.stringify(value) }
    : { label: 'Tool', value: toolName }
  const fields = [first]
  if (Object.keys(rest).length > 0) {
    fields.push({
      label: hasLead ? 'Other arguments' : 'Arguments',
      value: describeArguments(rest),
    })
  }
  return fields.map((field) => ({ ...field, value: revealHiddenText(field.value) }))
}
