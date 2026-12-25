/** Inline image limits shared by Assistant upload, preview, and model preparation. */
export const ASSISTANT_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const ASSISTANT_IMAGE_MAX_COUNT = 5
export const ASSISTANT_IMAGE_MAX_TOTAL_BYTES = ASSISTANT_IMAGE_MAX_BYTES * ASSISTANT_IMAGE_MAX_COUNT
export const ASSISTANT_IMAGE_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const
export const ASSISTANT_IMAGE_ACCEPT_ATTRIBUTE = ASSISTANT_IMAGE_CONTENT_TYPES.join(',')

export function isAssistantImageType(contentType: string): boolean {
  return ASSISTANT_IMAGE_CONTENT_TYPES.some((type) => type === contentType)
}

/**
 * Toast id for the notice that a draft holds files Assistant can't take. The composer clears it
 * once the last such file is removed, so the notice never outlives what it asks for.
 */
export const ASSISTANT_UNSUPPORTED_FILES_TOAST_ID = 'assistant-unsupported-files'
