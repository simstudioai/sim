import type { ToolOutputProperty, ToolResponse } from '@/tools/types'

interface LxmoneApiKeyParams {
  apiKey: string
}

export interface LxmoneListModelsParams {
  purpose?: string
  availableOnly?: boolean
}

export interface LxmoneModelSummary {
  name: string
  family: string | null
  purpose: string | null
  protocolId: string | null
  billingMode: string | null
  available: boolean
  description: string | null
  pricingSummary: string | null
  fromUsd: number | null
}

export interface LxmoneListModelsResponse extends ToolResponse {
  output: {
    generatedAt: string | null
    total: number
    models: LxmoneModelSummary[]
  }
}

export interface LxmoneGenerateImageParams extends LxmoneApiKeyParams {
  model: string
  prompt: string
  size?: string
  n?: number
  responseFormat?: string
}

export interface LxmoneGeneratedImage {
  url: string | null
  b64Json: string | null
  revisedPrompt: string | null
}

export interface LxmoneGenerateImageResponse extends ToolResponse {
  output: {
    created: number | null
    imageUrl: string | null
    images: LxmoneGeneratedImage[]
  }
}

export interface LxmoneGenerateVideoParams extends LxmoneApiKeyParams {
  model: string
  prompt: string
  seconds?: number
  resolution?: string
  aspectRatio?: string
  referenceImageUrls?: string[] | string
}

export interface LxmoneGetVideoTaskParams extends LxmoneApiKeyParams {
  taskId: string
}

export interface LxmoneVideoTaskOutput {
  taskId: string
  status: string
  model: string | null
  progress: number | null
  videoUrl: string | null
  contentUrl: string
  error: string | null
}

export interface LxmoneVideoTaskResponse extends ToolResponse {
  output: LxmoneVideoTaskOutput
}

export const LXMONE_VIDEO_TASK_OUTPUTS = {
  taskId: {
    type: 'string',
    description: 'lxmone.xyz video generation task ID',
  },
  status: {
    type: 'string',
    description: 'Task status (e.g., queued, in_progress, processing, completed, failed)',
  },
  model: {
    type: 'string',
    description: 'Model ID used for the video task',
    nullable: true,
  },
  progress: {
    type: 'number',
    description: 'Task completion percentage when provided by the gateway',
    nullable: true,
  },
  videoUrl: {
    type: 'string',
    description: 'Direct video URL when returned by the gateway',
    nullable: true,
  },
  contentUrl: {
    type: 'string',
    description:
      'Authenticated download endpoint for the completed MP4 (/v1/videos/{taskId}/content)',
  },
  error: {
    type: 'string',
    description: 'Failure reason when the task fails',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>
