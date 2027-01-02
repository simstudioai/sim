import { toRecord } from '@sim/utils/object'
import type { LxmoneVideoTaskOutput } from '@/tools/lxmone/types'
import type { ToolConfig } from '@/tools/types'

/** Fixed gateway origin for all lxmone.xyz API requests. */
export const LXMONE_BASE_URL = 'https://lxmone.xyz'

export const lxmoneApiKeyParam = {
  apiKey: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'lxmone.xyz API key',
  },
} as const satisfies ToolConfig['params']

/** Builds Bearer auth headers for lxmone.xyz requests without logging credentials. */
export function lxmoneHeaders(apiKey: string, hasBody = false): Record<string, string> {
  const trimmed = apiKey?.trim()
  if (!trimmed) {
    throw new Error('lxmone.xyz API key is required')
  }
  return {
    Authorization: `Bearer ${trimmed}`,
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  }
}

/** Extracts an API error message from either `{ error: { message } }` or `{ message }` bodies. */
export function extractLxmoneErrorMessage(payload: unknown, fallback: string): string {
  const data = toRecord(payload)
  const nestedError = data.error
  if (typeof nestedError === 'string' && nestedError.trim()) {
    return nestedError.trim()
  }
  if (nestedError && typeof nestedError === 'object') {
    const nestedMessage = toRecord(nestedError).message
    if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
      return nestedMessage.trim()
    }
  }
  if (typeof data.message === 'string' && data.message.trim()) {
    return data.message.trim()
  }
  return fallback
}

/** Parses newline- or comma-separated public HTTP(S) reference URLs into a clean array. */
export function parseReferenceImageUrls(
  value: string[] | string | undefined
): string[] | undefined {
  if (value === undefined || value === null) return undefined
  const rawList = Array.isArray(value)
    ? value
    : value
        .split(/[\r\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean)

  const urls: string[] = []
  for (const item of rawList) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new Error('Reference image URLs must be valid HTTP(S) URLs')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Reference image URLs must use http:// or https://')
    }
    urls.push(trimmed)
  }

  return urls.length > 0 ? urls : undefined
}

/** Maps a lxmone.xyz video task creation or status response to the shared task output shape. */
export function mapLxmoneVideoTask(
  payload: unknown,
  fallbackTaskId?: string
): LxmoneVideoTaskOutput {
  const data = toRecord(payload)
  const rawId =
    (typeof data.id === 'string' && data.id.trim()) ||
    (typeof data.task_id === 'string' && data.task_id.trim()) ||
    (typeof data.request_id === 'string' && data.request_id.trim()) ||
    fallbackTaskId?.trim() ||
    ''

  if (!rawId) {
    throw new Error('lxmone.xyz response did not include a video task ID')
  }

  const outputRecord = toRecord(data.output)
  const videoUrl =
    (typeof data.video_url === 'string' && data.video_url) ||
    (typeof data.url === 'string' && data.url) ||
    (typeof outputRecord.video_url === 'string' && outputRecord.video_url) ||
    (typeof outputRecord.url === 'string' && outputRecord.url) ||
    null

  let errorMessage: string | null = null
  if (typeof data.error === 'string' && data.error.trim()) {
    errorMessage = data.error.trim()
  } else if (data.error && typeof data.error === 'object') {
    const nested = toRecord(data.error).message
    if (typeof nested === 'string' && nested.trim()) {
      errorMessage = nested.trim()
    }
  }

  return {
    taskId: rawId,
    status: typeof data.status === 'string' && data.status.trim() ? data.status.trim() : 'unknown',
    model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : null,
    progress:
      typeof data.progress === 'number' && Number.isFinite(data.progress) ? data.progress : null,
    videoUrl,
    contentUrl: `${LXMONE_BASE_URL}/v1/videos/${encodeURIComponent(rawId)}/content`,
    error: errorMessage,
  }
}
