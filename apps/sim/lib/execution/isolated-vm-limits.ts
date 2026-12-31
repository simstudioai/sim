import { env } from '@/lib/core/config/env'

export const MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS =
  Number.parseInt(env.IVM_MAX_BROKER_RESULT_JSON_CHARS) || 16_777_216

export const MAX_SANDBOX_IMAGE_DATA_URI_CHARS = 8 * 1024 * 1024

/**
 * Largest frame the worker host accepts (`MAX_MESSAGE_BYTES` in `isolated-vm-host.cjs`, which must
 * hold the same value). A larger frame makes the host close the whole connection, failing every
 * execution on it, so the app refuses to send one. Matches the isolate's 128 MB `memoryLimit`: an
 * input larger than that could not be copied into the isolate anyway.
 */
export const REMOTE_WORKER_MAX_MESSAGE_BYTES = 128 * 1024 * 1024
