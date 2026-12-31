/**
 * Vendors of models that are not chat models, which a group blocks by name in `deniedModelVendors`.
 * A vendor that is also a chat provider is absent on purpose: OpenAI embeddings and Mistral OCR run
 * knowledge bases, so restricting a chat provider leaves them alone.
 */
export const MODEL_VENDORS = [
  { id: 'cohere', name: 'Cohere', description: 'Embeddings and reranking' },
  { id: 'falai', name: 'Fal.ai', description: 'Image, video, and audio generation' },
] as const

export type ModelVendorId = (typeof MODEL_VENDORS)[number]['id']

export const MODEL_VENDOR_IDS: readonly ModelVendorId[] = MODEL_VENDORS.map(({ id }) => id)

export function asModelVendorId(id: string | undefined): ModelVendorId | undefined {
  return MODEL_VENDOR_IDS.find((vendor) => vendor === id)
}
