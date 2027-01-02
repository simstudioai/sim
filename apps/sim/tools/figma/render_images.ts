import { toBooleanFromInput, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaRenderImagesParams, FigmaRenderImagesResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaNodeIds,
  figmaOneOf,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const IMAGE_FORMATS = new Set(['jpg', 'png', 'svg', 'pdf'])

function imageScale(value: unknown): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const scale = Number(value)
  if (!Number.isFinite(scale) || scale < 0.01 || scale > 4) {
    throw new Error('scale must be a number from 0.01 to 4')
  }
  return scale
}

export const figmaRenderImagesTool: ToolConfig<FigmaRenderImagesParams, FigmaRenderImagesResponse> =
  {
    id: 'figma_render_images',
    name: 'Figma Render Images',
    description:
      'Export nodes of a Figma file as PNG, JPG, SVG or PDF and get a download URL for each. The URLs expire after 30 days; a node that could not be rendered has a null URL.',
    version: '1.0.0',
    effect: 'read',
    oauth: FIGMA_OAUTH,
    errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
    params: {
      ...FIGMA_AUTH_PARAMS,
      ...FIGMA_FILE_KEY_PARAM,
      ids: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Comma-separated node IDs to render, such as 1:2,1:3',
      },
      format: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Image format: png (default), jpg, svg or pdf',
      },
      scale: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Scale factor from 0.01 to 4 (default 1)',
      },
      version: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Version ID to render, from Get File Versions. Defaults to the current version',
      },
      svgOutlineText: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'SVG only: draw text as outlines (true, the default) or keep it as selectable <text> elements (false)',
      },
      svgIncludeId: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'SVG only: add each layer name as an id attribute (default false)',
      },
      svgIncludeNodeId: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'SVG only: add each node ID as a data-node-id attribute (default false)',
      },
      svgSimplifyStroke: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'SVG only: simplify inside and outside strokes to stroke attributes where possible (default true)',
      },
      contentsOnly: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Leave out content that overlaps the node (default true)',
      },
      useAbsoluteBounds: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Use the full size of the node even when it is cropped or surrounded by empty space (default false)',
      },
    },
    request: {
      ...FIGMA_READ,
      url: (params) => {
        const ids = figmaNodeIds(params.ids)
        if (!ids) throw new Error('ids is required')
        return figmaUrl(`/v1/images/${safeUrlPathSegment(params.fileKey, 'fileKey')}`, {
          ids,
          format: figmaOneOf(params.format, IMAGE_FORMATS, 'format', 'lower'),
          scale: imageScale(params.scale),
          version: params.version?.trim(),
          svg_outline_text: toBooleanFromInput(params.svgOutlineText),
          svg_include_id: toBooleanFromInput(params.svgIncludeId),
          svg_include_node_id: toBooleanFromInput(params.svgIncludeNodeId),
          svg_simplify_stroke: toBooleanFromInput(params.svgSimplifyStroke),
          contents_only: toBooleanFromInput(params.contentsOnly),
          use_absolute_bounds: toBooleanFromInput(params.useAbsoluteBounds),
        })
      },
    },
    transformResponse: async (response) => {
      const images = toRecord(toRecord(await response.json()).images)
      return {
        success: true,
        output: {
          images: Object.entries(images).map(([nodeId, url]) => ({
            nodeId,
            url: toStringOrNull(url),
          })),
        },
      }
    },
    outputs: {
      images: {
        type: 'array',
        description: 'One entry per requested node',
        items: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Node ID' },
            url: {
              type: 'string',
              description: 'Download URL of the rendered image; null when rendering failed',
              nullable: true,
            },
          },
        },
      },
    },
  }
