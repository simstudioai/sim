import type { BrevoAttributeFieldParams, BrevoAttributeIdParams } from '@/tools/brevo/types'
import { brevoArray, brevoList, brevoSegment, brevoUrl } from '@/tools/brevo/utils'
import type { ToolConfig } from '@/tools/types'

const CATEGORIES = new Set(['normal', 'transactional', 'category', 'calculated', 'global'])

export const ATTRIBUTE_ID_PARAMS = {
  attributeCategory: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Attribute category: normal, transactional, category, calculated or global',
  },
  attributeName: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Attribute name, such as FIRSTNAME',
  },
} as const satisfies ToolConfig['params']

export const ATTRIBUTE_VALUE_PARAMS = {
  value: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Formula or value of a calculated or global attribute',
  },
  enumeration: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Values of a category attribute, such as [{"value": 1, "label": "Gold"}, {"value": 2, "label": "Silver"}]. Labels up to 200 characters',
  },
  multiCategoryOptions: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Options of a normal multiple-choice attribute, comma-separated (each up to 200 characters)',
  },
} as const satisfies ToolConfig['params']

/** https://developers.brevo.com/reference/create-attribute */
export function attributeUrl(params: BrevoAttributeIdParams, categories = CATEGORIES): string {
  const category = String(params.attributeCategory ?? '').trim()
  if (!categories.has(category)) {
    throw new Error(`attributeCategory must be one of ${[...categories].join(', ')}`)
  }
  return brevoUrl(
    `/contacts/attributes/${category}/${brevoSegment(params.attributeName, 'attributeName')}`
  )
}

export function attributeValueBody(params: BrevoAttributeFieldParams): Record<string, unknown> {
  return {
    value: params.value?.trim(),
    enumeration: brevoArray(params.enumeration, 'enumeration'),
    multiCategoryOptions: brevoList(params.multiCategoryOptions, 'multiCategoryOptions'),
  }
}

export function attributeResult(params: BrevoAttributeIdParams | undefined) {
  return {
    attributeCategory: String(params?.attributeCategory ?? '').trim(),
    attributeName: String(params?.attributeName ?? '').trim(),
  }
}

export const ATTRIBUTE_RESULT_OUTPUTS = {
  attributeCategory: { type: 'string', description: 'Category of the attribute' },
  attributeName: { type: 'string', description: 'Name of the attribute' },
} as const satisfies ToolConfig['outputs']
