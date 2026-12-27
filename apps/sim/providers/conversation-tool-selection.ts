import { isPlainRecord, isRecordLike, toArray } from '@sim/utils/object'
import type { ConversationProtocol } from '@/lib/memory/conversation-types'
import { FILES_ONLY_MESSAGE } from '@/providers/attachments'
import {
  getConversationMessageSource,
  isConversationHistoryNotice,
} from '@/providers/conversation-metadata'
import { isCurrentDateLine } from '@/providers/current-date'
import {
  getToolSelectionMetadataLength,
  selectRelevantToolIds,
  selectRelevantToolkitIds,
  TOOL_SELECTION_LIMITS,
  type ToolSelectionCandidate,
} from '@/providers/tool-selection'
import type { Message, ProviderRequest } from '@/providers/types'

const MAX_PROMPT_CHARS = 3200
const MAX_INTENT_CHARS = 2800
const MAX_RESULT_CHARS = 1000
const MAX_PARALLEL_RESULTS = 4
const MAX_STRUCTURED_RESULT_NODES = 128
const MAX_STRUCTURED_RESULT_DEPTH = 8
const MAX_SYSTEM_QUERY_CHARS = 1000
const MAX_SYSTEM_REFERENCE_CHARS = 8192
const REFERENCE_PATTERN = /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/gu

function excerpt(text: string, limit: number): string {
  if (text.length <= limit) return text.trim()
  const half = Math.floor((limit - 1) / 2)
  return `${text.slice(0, half)}\n${text.slice(-half)}`.trim()
}

function withoutDateLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !isCurrentDateLine(line.trim()))
    .join('\n')
    .trim()
}

function parts(item: Record<string, unknown>, protocol: ConversationProtocol): unknown[] {
  return toArray(protocol === 'gemini' ? item.parts : item.content)
}

function visibleText(
  item: Record<string, unknown>,
  protocol: ConversationProtocol,
  limit: number,
  truncate = true
): string | undefined {
  if (typeof item.content === 'string') {
    if (truncate) return excerpt(item.content, limit)
    return item.content.length <= limit ? item.content : undefined
  }
  let text = ''
  for (const part of parts(item, protocol)) {
    if (!truncate && typeof part === 'string') return undefined
    if (
      !isRecordLike(part) ||
      typeof part.text !== 'string' ||
      !part.text ||
      part.thought === true ||
      (part.type !== undefined &&
        part.type !== 'text' &&
        part.type !== 'input_text' &&
        part.type !== 'output_text')
    ) {
      continue
    }
    const separator = text ? ' ' : ''
    const remaining = limit - text.length - separator.length
    if (!truncate && part.text.length > remaining) return undefined
    if (remaining < (truncate ? 3 : 1)) break
    const next = truncate ? excerpt(part.text, remaining) : part.text
    if (next) text += separator + next
  }
  return text
}

function appendSystemText(system: string, text: string): string | undefined {
  if (!text) return system
  const separator = system ? '\n' : ''
  if (system.length + separator.length + text.length > MAX_SYSTEM_REFERENCE_CHARS) return undefined
  return system + separator + text
}

function nativeSystemText(
  payload: Record<string, unknown>,
  protocol: ConversationProtocol
): string | undefined {
  let system: unknown
  if (protocol === 'gemini') {
    if (isRecordLike(payload.config)) system = payload.config.systemInstruction
  } else if (protocol === 'anthropic' || protocol === 'bedrock') {
    system = payload.system
  } else if (protocol === 'responses') {
    system = payload.instructions
  }
  if (system == null) return ''
  if (typeof system === 'string') {
    return system.length <= MAX_SYSTEM_REFERENCE_CHARS ? system : undefined
  }
  if (protocol === 'gemini') {
    if (isRecordLike(system) && Array.isArray(system.parts)) {
      return visibleText(system, protocol, MAX_SYSTEM_REFERENCE_CHARS, false)
    }
    if (Array.isArray(system)) {
      return visibleText({ parts: system }, protocol, MAX_SYSTEM_REFERENCE_CHARS, false)
    }
  } else if (Array.isArray(system)) {
    return visibleText({ content: system }, protocol, MAX_SYSTEM_REFERENCE_CHARS, false)
  }
  return undefined
}

function isToolResult(item: Record<string, unknown>, protocol: ConversationProtocol): boolean {
  return (
    item.role === 'tool' ||
    item.role === 'function' ||
    item.type === 'function_call_output' ||
    parts(item, protocol).some(
      (part) =>
        isRecordLike(part) &&
        (part.type === 'tool_result' || 'functionResponse' in part || 'toolResult' in part)
    )
  )
}

function shortResultText(content: unknown, limit: number, values?: string[]): string {
  if (typeof content === 'string') {
    if (content.length > limit) return ''
    values?.push(content)
    return content.trim()
  }
  let text = ''
  for (const part of toArray(content).slice(-MAX_PARALLEL_RESULTS)) {
    if (
      isRecordLike(part) &&
      typeof part.text === 'string' &&
      (part.type === undefined || part.type === 'text' || part.type === 'output_text') &&
      part.text.length <= limit - text.length - 1
    ) {
      text += ` ${part.text}`
      values?.push(part.text)
    }
  }
  return text.trim()
}

function geminiStructuredResultText(
  response: Record<string, unknown>,
  limit: number,
  values: string[],
  textField: string | undefined
): string {
  let text = ''
  let visited = 0
  const visit = (value: unknown, depth: number, root = false): void => {
    if (visited >= MAX_STRUCTURED_RESULT_NODES || text.length >= limit) return
    visited++
    if (depth > MAX_STRUCTURED_RESULT_DEPTH) return
    if (typeof value === 'string') {
      if (value.length <= limit - text.length - 1) {
        text += ` ${value}`
        values.push(value)
      }
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (visited >= MAX_STRUCTURED_RESULT_NODES || text.length >= limit) break
        visit(item, depth + 1)
      }
      return
    }
    if (!isPlainRecord(value)) return
    if (root && Object.hasOwn(value, 'structuredContent')) visit(value.structuredContent, 0)
    if (
      (typeof value.type === 'string' &&
        ['image', 'audio', 'video', 'blob'].includes(value.type)) ||
      (typeof value.mimeType === 'string' && !value.mimeType.startsWith('text/'))
    )
      return
    for (const key in value) {
      if (visited >= MAX_STRUCTURED_RESULT_NODES || text.length >= limit) break
      if (root && (key === 'structuredContent' || key === textField)) continue
      if (!Object.hasOwn(value, key) || /^(base64|encoded|bytes)$/i.test(key)) {
        visited++
        continue
      }
      visit(value[key], root ? 0 : depth + 1)
    }
  }
  visit(response, 0, true)
  return text.trim()
}

/** Read a bounded amount of already model-visible result text. */
function latestResultText(
  item: Record<string, unknown>,
  protocol: ConversationProtocol,
  limit: number,
  structuredResultValues: string[]
): string {
  if (protocol === 'chat-completions') return shortResultText(item.content, limit)
  if (protocol === 'responses') return shortResultText(item.output, limit)
  let text = ''
  for (const part of parts(item, protocol).slice(-MAX_PARALLEL_RESULTS)) {
    if (!isRecordLike(part)) continue
    const remaining = limit - text.length - 1
    if (remaining < 1) break
    let result = ''
    if (protocol === 'anthropic' && part.type === 'tool_result') {
      result = shortResultText(part.content, remaining)
    } else if (protocol === 'bedrock' && isRecordLike(part.toolResult)) {
      result = shortResultText(part.toolResult.content, remaining)
    } else if (protocol === 'gemini' && isRecordLike(part.functionResponse)) {
      const response = part.functionResponse.response
      if (isRecordLike(response)) {
        let textField: string | undefined
        for (const field of ['text', 'output', 'content', 'message', 'value']) {
          result = shortResultText(response[field], remaining, structuredResultValues)
          if (result) {
            textField = field
            break
          }
        }
        const structured = geminiStructuredResultText(
          response,
          remaining - (result ? result.length + 1 : 0),
          structuredResultValues,
          textField
        )
        if (structured && !result.includes(structured)) {
          result = result ? `${result} ${structured}` : structured
        }
      }
    }
    if (result) text += ` ${result}`
  }
  return text.trim()
}

function addCallName(value: unknown, names: Set<string>): boolean {
  if (
    !isRecordLike(value) ||
    typeof value.name !== 'string' ||
    !value.name ||
    value.name.length > TOOL_SELECTION_LIMITS.nameLength ||
    (names.size >= TOOL_SELECTION_LIMITS.candidateCount && !names.has(value.name))
  ) {
    return false
  }
  names.add(value.name)
  return true
}

function collectCallNames(
  item: Record<string, unknown>,
  protocol: ConversationProtocol,
  names: Set<string>
): boolean {
  if (protocol === 'responses') {
    return item.type !== 'function_call' || addCallName(item, names)
  }
  if (protocol === 'chat-completions') {
    if (item.function_call && !addCallName(item.function_call, names)) return false
    if (item.tool_calls == null) return true
    return (
      Array.isArray(item.tool_calls) &&
      item.tool_calls.every(
        (call) =>
          isRecordLike(call) && (call.type === 'custom' || addCallName(call.function, names))
      )
    )
  }
  for (const part of parts(item, protocol)) {
    if (!isRecordLike(part)) continue
    if (protocol === 'anthropic' && part.type === 'tool_use' && !addCallName(part, names))
      return false
    if (protocol === 'gemini' && 'functionCall' in part && !addCallName(part.functionCall, names))
      return false
    if (protocol === 'bedrock' && 'toolUse' in part && !addCallName(part.toolUse, names))
      return false
  }
  return true
}

/**
 * Use current model-visible text, recent assistant intent and a small textual result.
 * Tool arguments, reasoning state, attachments and runtime params never enter retrieval.
 */
function selectionContext(
  request: ProviderRequest,
  protocol: ConversationProtocol,
  payload: Record<string, unknown>,
  items: unknown[],
  prompt?: Message
):
  | {
      query: string
      primaryQuery: string
      structuredResultValues: string[]
      references: Set<string>
      systemPhrase: string
    }
  | undefined {
  const references = new Set<string>()
  let promptIndex = -1
  let canonicalSystem = request.systemPrompt ?? ''
  if (canonicalSystem.length > MAX_SYSTEM_REFERENCE_CHARS) return undefined
  for (const message of request.messages ?? []) {
    if (message.role !== 'system' || typeof message.content !== 'string') continue
    const combined = appendSystemText(canonicalSystem, message.content)
    if (combined === undefined) return undefined
    canonicalSystem = combined
  }
  let wireSystem = nativeSystemText(payload, protocol)
  if (wireSystem === undefined) return undefined
  for (const [index, item] of items.entries()) {
    if (!isRecordLike(item) || !collectCallNames(item, protocol, references)) return undefined
    if (item.role === 'system' || item.role === 'developer') {
      const remaining = MAX_SYSTEM_REFERENCE_CHARS - wireSystem.length - (wireSystem ? 1 : 0)
      const text = visibleText(item, protocol, Math.max(0, remaining), false)
      if (text === undefined) return undefined
      const combined = appendSystemText(wireSystem, text)
      if (combined === undefined) return undefined
      wireSystem = combined
    }
    if (
      item.role === 'user' &&
      !isToolResult(item, protocol) &&
      !isConversationHistoryNotice(item) &&
      (!prompt || getConversationMessageSource(item) === getConversationMessageSource(prompt))
    ) {
      promptIndex = index
    }
  }
  if (prompt && (promptIndex < 0 || (prompt.content?.length ?? 0) > MAX_PROMPT_CHARS))
    return undefined
  const system = [
    ...new Set([
      withoutDateLines(canonicalSystem).replace(/\s+/g, ' '),
      withoutDateLines(wireSystem).replace(/\s+/g, ' '),
    ]),
  ]
    .filter(Boolean)
    .join('\n')
  if (system.length > MAX_SYSTEM_REFERENCE_CHARS) return undefined
  const systemNames = system.match(REFERENCE_PATTERN) ?? []
  for (const name of systemNames) references.add(name)

  const task = items[promptIndex]
  const taskText = isRecordLike(task) ? visibleText(task, protocol, MAX_PROMPT_CHARS, false) : ''
  if (taskText === undefined) return undefined
  const primaryQuery = taskText.trim() === FILES_ONLY_MESSAGE ? '' : taskText.trim()
  const query = [primaryQuery]
  const structuredResultValues: string[] = []
  let remaining = MAX_INTENT_CHARS
  let resultBudget = MAX_RESULT_CHARS
  let resultMessages = 0
  const resultMessageLimit =
    protocol === 'chat-completions' || protocol === 'responses' ? MAX_PARALLEL_RESULTS : 1
  let collectingResults = true
  for (let index = items.length - 1; index > promptIndex; index--) {
    const item = items[index]
    if (!isRecordLike(item)) continue
    if (collectingResults) {
      if (isToolResult(item, protocol)) {
        const result = latestResultText(item, protocol, resultBudget - 1, structuredResultValues)
        if (result) {
          query.push(result)
          resultBudget -= result.length + 1
        }
        resultMessages++
        if (resultBudget <= 1 || resultMessages === resultMessageLimit) collectingResults = false
      } else if (resultMessages > 0) {
        collectingResults = false
      }
    }
    if (remaining <= 2) {
      if (!collectingResults) break
      continue
    }
    if (item.role !== 'assistant' && item.role !== 'model') continue
    const intent = visibleText(item, protocol, remaining - 1)
    if (!intent) continue
    query.push(intent)
    remaining -= intent.length + 1
  }
  query.push(excerpt(system, MAX_SYSTEM_QUERY_CHARS))
  return {
    query: query.join('\n'),
    primaryQuery,
    structuredResultValues,
    references,
    systemPhrase: ` ${systemNames.join(' ').toLowerCase()} `,
  }
}

function usesAutomaticToolChoice(
  container: Record<string, unknown>,
  protocol: ConversationProtocol
): boolean {
  if (protocol === 'gemini') {
    if (container.toolConfig === undefined) return true
    if (!isRecordLike(container.toolConfig)) return false
    const choice = container.toolConfig.functionCallingConfig
    return (
      isRecordLike(choice) &&
      (choice.mode === undefined || choice.mode === 'AUTO') &&
      (choice.allowedFunctionNames === undefined ||
        (Array.isArray(choice.allowedFunctionNames) && choice.allowedFunctionNames.length === 0))
    )
  }
  if (protocol === 'bedrock') {
    const choice = container.toolChoice
    return (
      choice === undefined ||
      (isRecordLike(choice) && isRecordLike(choice.auto) && Object.keys(choice).length === 1)
    )
  }
  const choice = container.tool_choice
  if (choice === undefined || choice === 'auto') return true
  return protocol === 'anthropic' && isRecordLike(choice) && choice.type === 'auto'
}

/**
 * Undefined denotes an unsupported definition, null a native nonfunction tool that stays
 * available. Only function names can map back to request-scoped selection candidates.
 */
function functionName(
  entry: Record<string, unknown>,
  protocol: ConversationProtocol
): string | null | undefined {
  let name: unknown
  if (protocol === 'chat-completions' || protocol === 'responses') {
    if (typeof entry.type !== 'string') return undefined
    if (entry.type !== 'function') return null
    name =
      protocol === 'responses' ? entry.name : isRecordLike(entry.function) && entry.function.name
  } else if (protocol === 'bedrock') {
    if (isRecordLike(entry.cachePoint) || isRecordLike(entry.systemTool)) return null
    name = isRecordLike(entry.toolSpec) && entry.toolSpec.name
  } else {
    if (protocol === 'anthropic' && entry.type !== undefined && entry.type !== 'custom') return null
    name = entry.name
  }
  return typeof name === 'string' && name.length > 0 ? name : undefined
}

export interface ConversationToolSelectionContext {
  prompt?: Message
  selectedToolkitIds?: ReadonlySet<string>
}

/**
 * Selection operates only on the provider's current schema view. Keep the original request
 * and the adapters' full tool definitions available for later generations and execution.
 */
export function selectConversationGenerationTools<T>(
  request: ProviderRequest,
  protocol: ConversationProtocol,
  payload: T,
  selection: ConversationToolSelectionContext
): T {
  if (
    request.promptCaching ||
    !request.tools ||
    request.tools.length > TOOL_SELECTION_LIMITS.candidateCount ||
    !isRecordLike(payload)
  )
    return payload

  const modes = new Set(
    request.tools
      .filter((tool) => tool.selectionGroup)
      .map((tool) => tool.selectionMode ?? 'toolkit')
  )
  if (modes.size !== 1) return payload
  const toolkit = modes.has('toolkit')

  const container =
    protocol === 'gemini' ? payload.config : protocol === 'bedrock' ? payload.toolConfig : payload
  if (
    !isRecordLike(container) ||
    !Array.isArray(container.tools) ||
    !usesAutomaticToolChoice(container, protocol)
  ) {
    return payload
  }
  const items =
    protocol === 'responses'
      ? payload.input
      : protocol === 'gemini'
        ? payload.contents
        : payload.messages
  if (!Array.isArray(items)) return payload

  const lists: unknown[][] = []
  if (protocol === 'gemini') {
    for (const group of container.tools) {
      if (!isRecordLike(group)) return payload
      if (group.functionDeclarations === undefined) continue
      if (!Array.isArray(group.functionDeclarations) || Object.keys(group).length !== 1)
        return payload
      if (lists.length >= TOOL_SELECTION_LIMITS.candidateCount) return payload
      lists.push(group.functionDeclarations)
    }
  } else {
    lists.push(container.tools)
  }

  const byId = new Map(request.tools.map((tool) => [tool.id, tool]))
  if (byId.size !== request.tools.length) return payload
  const seen = new Set<string>()
  const candidates: ToolSelectionCandidate[] = []
  const candidateEntries = new Map<unknown, string>()
  const pinned = new Set<string>()
  let totalMetadataLength = 0
  for (const list of lists) {
    for (const entry of list) {
      if (!isRecordLike(entry)) return payload
      const name = functionName(entry, protocol)
      if (name === undefined) return payload
      if (name === null) {
        if (typeof entry.name === 'string' && byId.has(entry.name)) return payload
        continue
      }
      if (seen.size >= TOOL_SELECTION_LIMITS.candidateCount || seen.has(name)) return payload
      seen.add(name)
      const tool = byId.get(name)
      if (!tool?.selectionGroup) continue
      if (
        !toolkit &&
        ((tool.usageControl !== undefined && tool.usageControl !== 'auto') ||
          entry.cache_control !== undefined)
      ) {
        continue
      }
      if (entry.cache_control !== undefined) pinned.add(tool.selectionGroup.id)
      const parameterNames: string[] = []
      const candidate = {
        id: tool.id,
        group: tool.selectionGroup,
        name: tool.selectionName ?? tool.canonicalId ?? tool.id,
        description: tool.description,
        parameterNames,
      }
      let length = getToolSelectionMetadataLength(candidate, toolkit ? candidate.group : undefined)
      if (
        length === undefined ||
        totalMetadataLength + length > TOOL_SELECTION_LIMITS.totalMetadataLength
      )
        return payload

      const properties = tool.parameters.properties
      for (const parameterName in properties) {
        if (!Object.hasOwn(properties, parameterName)) continue
        if (
          parameterNames.length >= TOOL_SELECTION_LIMITS.parameterCount ||
          parameterName.length > TOOL_SELECTION_LIMITS.parameterNameLength
        )
          return payload
        length += parameterName.length
        if (totalMetadataLength + length > TOOL_SELECTION_LIMITS.totalMetadataLength) return payload
        parameterNames.push(parameterName)
      }
      totalMetadataLength += length
      candidates.push(candidate)
      candidateEntries.set(entry, toolkit ? tool.selectionGroup.id : tool.id)
    }
  }
  if (candidates.length === 0) return payload
  const context = selectionContext(request, protocol, payload, items, selection.prompt)
  if (!context) return payload
  const relevant = toolkit
    ? selectRelevantToolkitIds(
        context.query,
        candidates,
        context.primaryQuery,
        context.structuredResultValues
      )
    : selectRelevantToolIds(context.query, candidates, context.primaryQuery)
  if (!relevant?.size) return payload

  const selected = new Set([...relevant, ...pinned])
  const groups = toolkit
    ? new Map(candidates.map((candidate) => [candidate.group.id, candidate.group.name]))
    : undefined
  for (const tool of request.tools) {
    const group = tool.selectionGroup
    if (!group) continue
    if (groups) {
      if (selection.selectedToolkitIds?.has(group.id)) selected.add(group.id)
      if (!groups.has(group.id)) continue
    }
    if (
      context.references.has(tool.id) ||
      (tool.canonicalId && context.references.has(tool.canonicalId)) ||
      (tool.selectionName && context.references.has(tool.selectionName)) ||
      (tool.usageControl !== undefined && tool.usageControl !== 'auto')
    ) {
      selected.add(toolkit ? group.id : tool.id)
    }
  }
  if (groups) {
    for (const [id, name] of groups) {
      const groupName = name.match(REFERENCE_PATTERN)?.join(' ').toLowerCase()
      if (
        context.references.has(id) ||
        (groupName && context.systemPhrase.includes(` ${groupName} `))
      ) {
        selected.add(id)
      }
    }
    // Use a new set each turn so an inherited generation context cannot mutate its parent's choices.
    selection.selectedToolkitIds = selected
  }

  const discarded = new Set<unknown>()
  for (const [entry, id] of candidateEntries) {
    if (!selected.has(id)) discarded.add(entry)
  }
  if (!discarded.size) return payload
  const keep = (entry: unknown) => !discarded.has(entry)
  if (protocol === 'gemini') {
    const tools = container.tools.flatMap((group) => {
      if (!isRecordLike(group) || !Array.isArray(group.functionDeclarations)) return [group]
      const functionDeclarations = group.functionDeclarations.filter(keep)
      return functionDeclarations.length ? [{ ...group, functionDeclarations }] : []
    })
    return { ...payload, config: { ...container, tools } }
  }
  const tools = container.tools.filter(keep)
  if (protocol === 'bedrock') return { ...payload, toolConfig: { ...container, tools } }
  return { ...payload, tools }
}
