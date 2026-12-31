import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { getRemainingExecutionMs, isTimeoutAbortReason } from '@/lib/core/execution-limits'
import { obj, propertyText, requiredId, requireGraphQlObject } from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgGetPhysicalPropertiesParams,
  MfgGetPhysicalPropertiesResponse,
  MfgMeasure,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'

const logger = createLogger('AutodeskMfgPhysicalProperties')

const TOOL_ID = 'autodesk_manufacturing_data_model_get_physical_properties'
const COMPLETED = 'COMPLETED'
const POLL_INTERVAL_MS = 5000
const DEFAULT_MAX_WAIT_SECONDS = 60
const MAX_WAIT_SECONDS = 300
/** Time kept back from the run's deadline so the tool can still return its last status. */
const DEADLINE_RESERVE_MS = 5000

const QUERY = `query GetModelPhysicalProperties($modelId: ID!) {
  model(modelId: $modelId) {
    id name { value }
    physicalProperties {
      status
      mass    { displayValue value definition { name specification units { id name } } }
      volume  { displayValue value definition { name specification units { id name } } }
      area    { displayValue value definition { name units { name } } }
      density { displayValue value definition { name units { name } } }
      boundingBox { length { displayValue value } width { displayValue value } height { displayValue value } }
    }
  }
}`

function parseMeasure(value: Record<string, unknown> | null): MfgMeasure | null {
  if (!value) return null
  return {
    value: value.value ?? null,
    displayValue: toStringOrNull(value.displayValue),
    unit: toStringOrNull(obj(obj(value, 'definition'), 'units')?.name),
  }
}

function parseMaxWaitSeconds(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_MAX_WAIT_SECONDS
  const seconds = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_WAIT_SECONDS) {
    throw new Error(`maxWaitSeconds must be between 0 and ${MAX_WAIT_SECONDS}`)
  }
  return seconds
}

const MEASURE_OUTPUT = {
  type: 'object',
  nullable: true,
  properties: {
    value: { type: 'json', description: 'Numeric value', nullable: true },
    displayValue: { type: 'string', description: 'Formatted value', nullable: true },
    unit: { type: 'string', description: 'Unit name, e.g. Kilograms', nullable: true },
  },
} as const satisfies ToolOutputProperty

/**
 * Physical properties are computed on request: the first query starts the calculation and returns
 * a pending status (SCHEDULED, QUEUED, IN_PROGRESS) until it reaches COMPLETED. A FAILED or
 * CANCELLED job is resubmitted by Autodesk, so only COMPLETED ends the wait. Because the query can
 * start a job in the provider, the tool is a write.
 */
export const autodeskManufacturingDataModelGetPhysicalPropertiesTool: ToolConfig<
  MfgGetPhysicalPropertiesParams,
  MfgGetPhysicalPropertiesResponse
> = {
  id: TOOL_ID,
  name: 'Autodesk Manufacturing Data Model Get Physical Properties',
  description:
    "Get a model's mass, volume, area, density, and bounding box. The first request starts the calculation; by default the tool waits for it to finish.",
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    modelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Model ID (the root model from Get Design)',
    },
    waitForCompletion: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Wait for the calculation to complete (default true). False returns the current status at once',
      default: true,
    },
    maxWaitSeconds: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Longest time to wait for the calculation, in seconds (0-${MAX_WAIT_SECONDS}, default ${DEFAULT_MAX_WAIT_SECONDS})`,
    },
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      parseMaxWaitSeconds(params.maxWaitSeconds)
      return {
        query: QUERY,
        variables: { modelId: requiredId(params.modelId, 'Model ID') },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const model = requireGraphQlObject(data, 'model', 'Model not found')
    const physical = obj(model, 'physicalProperties')
    const box = obj(physical, 'boundingBox')
    return {
      success: true,
      output: {
        modelId: toStringOrNull(model.id),
        modelName: propertyText(model.name),
        status: toStringOrNull(physical?.status),
        mass: parseMeasure(obj(physical, 'mass')),
        volume: parseMeasure(obj(physical, 'volume')),
        area: parseMeasure(obj(physical, 'area')),
        density: parseMeasure(obj(physical, 'density')),
        boundingBox: box
          ? {
              length: parseMeasure(obj(box, 'length')),
              width: parseMeasure(obj(box, 'width')),
              height: parseMeasure(obj(box, 'height')),
            }
          : null,
      },
    }
  },

  postProcess: async (result, params, executeTool, context) => {
    if (!result.success || params.waitForCompletion === false) return result
    if (result.output.status === COMPLETED) return result

    const signal = context?.signal
    let output = result.output
    try {
      const waitMs = parseMaxWaitSeconds(params.maxWaitSeconds) * 1000
      const remainingRunMs = getRemainingExecutionMs(signal)
      const deadline =
        Date.now() +
        (remainingRunMs === undefined
          ? waitMs
          : Math.min(waitMs, Math.max(0, remainingRunMs - DEADLINE_RESERVE_MS)))
      while (output.status !== COMPLETED) {
        const remaining = deadline - Date.now()
        if (remaining <= 0 || signal?.aborted) break
        await interruptibleSleep(Math.min(POLL_INTERVAL_MS, remaining), signal)
        if (signal?.aborted) break

        const polled = await executeTool(TOOL_ID, {
          accessToken: params.accessToken,
          region: params.region,
          modelId: params.modelId,
          waitForCompletion: false,
        })
        if (!polled.success) {
          return {
            ...result,
            output,
            success: false,
            error: polled.error ?? 'Failed to read the physical properties status',
          }
        }
        output = polled.output as MfgGetPhysicalPropertiesResponse['output']
      }
    } catch (error) {
      return {
        ...result,
        output,
        success: false,
        error: getErrorMessage(error, 'Failed to read the physical properties status'),
      }
    }

    if (signal?.aborted && !isTimeoutAbortReason(signal.reason) && output.status !== COMPLETED) {
      return {
        ...result,
        output,
        success: false,
        error: `Cancelled while waiting for the physical properties (last status: ${output.status ?? 'unknown'}).`,
      }
    }

    if (output.status !== COMPLETED) {
      logger.warn('Physical properties did not complete within the wait', {
        status: output.status,
      })
      return {
        ...result,
        output,
        success: false,
        error: `Physical properties are still being calculated (status: ${output.status ?? 'unknown'}). Run again later, or raise Max Wait.`,
      }
    }
    return { ...result, output }
  },

  outputs: {
    modelId: { type: 'string', description: 'Model ID' },
    modelName: { type: 'string', description: 'Model name', nullable: true },
    status: {
      type: 'string',
      description:
        'Calculation status: SCHEDULED, QUEUED, IN_PROGRESS, COMPLETED, FAILED, or CANCELLED',
      nullable: true,
    },
    mass: { ...MEASURE_OUTPUT, description: 'Mass' },
    volume: { ...MEASURE_OUTPUT, description: 'Volume' },
    area: { ...MEASURE_OUTPUT, description: 'Surface area' },
    density: { ...MEASURE_OUTPUT, description: 'Density' },
    boundingBox: {
      type: 'object',
      description: "Bounding box in centimeters, in the model's coordinate system",
      nullable: true,
      properties: {
        length: { ...MEASURE_OUTPUT, description: 'Length' },
        width: { ...MEASURE_OUTPUT, description: 'Width' },
        height: { ...MEASURE_OUTPUT, description: 'Height' },
      },
    },
  },
}
