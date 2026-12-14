/**
 * Checks the Image Generator's fal requests against live provider schemas without submitting jobs,
 * both prompt-only and, for models with an image-input endpoint, with reference images attached.
 * Run with bun apps/sim/scripts/validate-fal-image-models.ts.
 * FAL_IMAGE_SCHEMA_DIR can supply saved schemas named <endpoint with / replaced by __>.json.
 * FAL_IMAGE_REPORT_PATH saves a repeatable per-model validation report.
 */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import Ajv from 'ajv/dist/2020'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { buildImageGenerationRequest, type ReferenceImageData } from '@/lib/internal/image/request'
import { imageGenerationInputSchema } from '@/lib/internal/image/schema'
import { getImageModelVariant, imageModels } from '@/lib/media/image-catalog'
import { ImageGeneratorV2Block } from '@/blocks/blocks/image_generator'
import { imageGenerateTool } from '@/tools/image/generate'

const logger = createLogger('ValidateFalImageModels')
interface Schema {
  $ref?: string
  properties?: Record<string, Schema>
  items?: Schema
  allOf?: Schema[]
  anyOf?: Schema[]
}
interface ApiSchema {
  components: { schemas: Record<string, Schema> }
  paths: Record<
    string,
    {
      post?: { requestBody: { content: { 'application/json': { schema: Schema } } } }
      get?: { responses: { '200': { content: { 'application/json': { schema: Schema } } } } }
    }
  >
}
async function loadSchema(endpoint: string): Promise<ApiSchema> {
  if (process.env.FAL_IMAGE_SCHEMA_DIR) {
    return JSON.parse(
      await readFile(
        join(process.env.FAL_IMAGE_SCHEMA_DIR, `${endpoint.replaceAll('/', '__')}.json`),
        'utf8'
      )
    )
  }
  const url = new URL('https://fal.ai/api/openapi/queue/openapi.json')
  url.searchParams.set('endpoint_id', endpoint)
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`fal schema returned HTTP ${response.status}`)
  return readResponseJsonWithLimit<ApiSchema>(response, {
    maxBytes: 4 * 1024 * 1024,
    label: 'fal image schema',
  })
}

/** A 1x1 PNG standing in for a reference image; the schemas only check the field shape. */
const REFERENCE_IMAGE: ReferenceImageData = {
  mimeType: 'image/png',
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
}

function referenceFiles(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `reference-${index}`,
    name: `reference-${index}.png`,
    url: '',
    size: 68,
    type: 'image/png',
    key: `execution/schema-validation/reference-${index}.png`,
  }))
}

/**
 * Sends every setting the block offers for one fal endpoint through the block, tool and request
 * builder, and validates each request body against the endpoint's published schema. With
 * `referenceCount`, the model runs as its image-input variant with that many reference images.
 */
async function validateEndpoint(catalogModel: (typeof imageModels)[number], referenceCount = 0) {
  const model = getImageModelVariant(catalogModel, referenceCount > 0)
  assert(model?.endpoint)
  const endpoint = model.endpoint
  const api = await loadSchema(endpoint)
  const resolve = (schema: Schema): Schema =>
    schema.$ref ? resolve(api.components.schemas[schema.$ref.split('/').pop() ?? '']) : schema
  const path = `/${endpoint}`
  const input = api.paths[path]?.post?.requestBody.content['application/json'].schema
  const output =
    api.paths[`${path}/requests/{request_id}`]?.get?.responses['200'].content['application/json']
      .schema
  assert(input && output && model.output)
  const file = resolve(output).properties?.[model.output]
  assert(file)
  const image = model.output === 'images' ? resolve(file).items : file
  assert(image)
  function hasUrl(schema: Schema): boolean {
    const item = resolve(schema)
    return Boolean(item.properties?.url) || (item.allOf ?? item.anyOf ?? []).some(hasUrl)
  }
  assert(hasUrl(image), 'Expected a downloadable image response')
  const validate = new Ajv({ strict: false, validateFormats: false, logger: false }).compile({
    ...resolve(input),
    components: api.components,
    additionalProperties: false,
  })
  const base = {
    provider: 'falai' as const,
    apiKey: 'schema-validation',
    model: catalogModel.id,
    prompt: 'A red kite above a meadow.',
    ...(referenceCount > 0 && { referenceImages: referenceFiles(referenceCount) }),
  }
  const images = Array.from({ length: referenceCount }, () => REFERENCE_IMAGE)
  const mapParams = ImageGeneratorV2Block.tools.config?.params
  assert(mapParams)
  let requests = 0
  const check = (settings: Record<string, unknown>, key?: string, value?: string) => {
    const mapped = mapParams({ ...base, ...settings })
    const toolInput = imageGenerateTool.operation.input({ ...base, ...mapped })
    const parsed = imageGenerationInputSchema.parse(toolInput)
    assert.equal(parsed.referenceImages?.length ?? 0, referenceCount)
    const request = buildImageGenerationRequest(parsed, images)
    assert.equal(request.endpoint, `https://queue.fal.run/${endpoint}`)
    assert(validate(request.body), JSON.stringify(validate.errors))
    if (key && value !== 'default') assert.equal(String(request.body[key]), value)
    assert.equal(request.body.prompt, base.prompt)
    if (referenceCount > 0) {
      const { imageField, referenceField } = model.image ?? {}
      assert(imageField)
      const sent = [request.body[imageField], referenceField && request.body[referenceField]]
        .flat()
        .filter(Boolean)
      assert.equal(sent.length, referenceCount, 'Expected every reference image in the request')
    }
    requests++
  }
  check({})
  for (const field of ImageGeneratorV2Block.subBlocks) {
    if (!evaluateSubBlockCondition(field.condition, base)) continue
    const option = model.options?.[field.id as keyof NonNullable<typeof model.options>]
    const wireKey = option?.field ?? model.booleans?.[field.id]
    if (!wireKey) continue
    const options =
      field.type === 'switch'
        ? [{ id: 'true' }, { id: 'false' }]
        : typeof field.options === 'function'
          ? field.options({ values: base })
          : field.options
    assert(options?.length)
    for (const value of options) check({ [field.id]: value.id }, wireKey, value.id)
  }
  if (model.seed) check({ seed: 42 }, 'seed', '42')
  return { endpoint, referenceImages: referenceCount, requests }
}

const results = []
for (const model of imageModels.filter((item) => item.provider === 'falai')) {
  const runs = [0, ...(model.image ? [...new Set([1, model.image.maxImages])] : [])]
  for (const referenceCount of runs) {
    const started = Date.now()
    try {
      const result = await validateEndpoint(model, referenceCount)
      results.push({ ...result, passed: true, durationMs: Date.now() - started })
    } catch (error) {
      results.push({
        endpoint: referenceCount > 0 ? model.image?.endpoint : model.endpoint,
        referenceImages: referenceCount,
        requests: 0,
        passed: false,
        error: getErrorMessage(error),
        durationMs: Date.now() - started,
      })
    }
  }
}
if (process.env.FAL_IMAGE_REPORT_PATH)
  await writeFile(process.env.FAL_IMAGE_REPORT_PATH, JSON.stringify(results, null, 2))
const failures = results.filter((item) => !item.passed)
if (failures.length) {
  logger.error('Image model validation failed', { failures })
  process.exitCode = 1
} else {
  logger.info('All fal image models verified', {
    runs: results.length,
    requests: results.reduce((count, item) => count + (item.requests ?? 0), 0),
  })
}
