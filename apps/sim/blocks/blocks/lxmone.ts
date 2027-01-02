import { LxmoneIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

const AUTH_OPERATIONS = ['lxmone_generate_image', 'lxmone_generate_video', 'lxmone_get_video_task']
const GENERATION_OPERATIONS = ['lxmone_generate_image', 'lxmone_generate_video']

export const LxmoneBlock: BlockConfig = {
  type: 'lxmone',
  name: 'lxmone.xyz',
  description: 'Generate images and videos with lxmone.xyz models',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Browse the live lxmone.xyz model catalog, generate images with OpenAI-compatible image models, submit asynchronous video generation tasks, and check video task status.',
  docsLink: 'https://docs.sim.ai/integrations/lxmone',
  category: 'tools',
  integrationType: IntegrationType.AI,
  bgColor: '#111827',
  icon: LxmoneIcon,
  canvasPresentation: {
    defaultTitle: 'lxmone.xyz',
    sentences: {
      byOperation: {
        lxmone_list_models: ['List live models', { text: 'for', field: 'purpose' }],
        lxmone_generate_image: [
          { text: 'Generate an image of', field: 'prompt', core: true },
          { text: 'with', field: 'imageModel' },
        ],
        lxmone_generate_video: [
          { text: 'Generate a video of', field: 'prompt', core: true },
          { text: 'with', field: 'videoModel' },
        ],
        lxmone_get_video_task: [{ text: 'Check video task', field: 'taskId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Models', id: 'lxmone_list_models' },
        { label: 'Generate Image', id: 'lxmone_generate_image' },
        { label: 'Generate Video', id: 'lxmone_generate_video' },
        { label: 'Get Video Task', id: 'lxmone_get_video_task' },
      ],
      value: () => 'lxmone_list_models',
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your lxmone.xyz API key',
      password: true,
      condition: { field: 'operation', value: AUTH_OPERATIONS },
      required: { field: 'operation', value: AUTH_OPERATIONS },
    },
    {
      id: 'purpose',
      title: 'Purpose Filter',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_list_models' },
      options: [
        { label: 'All', id: '' },
        { label: 'Image', id: 'image' },
        { label: 'Video', id: 'video' },
        { label: 'Language', id: 'language' },
        { label: 'Audio', id: 'audio' },
      ],
      value: () => '',
    },
    {
      id: 'availableOnly',
      title: 'Available Models Only',
      type: 'switch',
      condition: { field: 'operation', value: 'lxmone_list_models' },
      defaultValue: true,
      mode: 'advanced',
    },
    {
      id: 'imageModel',
      title: 'Image Model',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
      options: [
        { label: 'gpt-image-2.6', id: 'gpt-image-2.6' },
        { label: 'seedream-5.5', id: 'seedream-5.5' },
        { label: 'nano-banana-3', id: 'nano-banana-3' },
      ],
      value: () => 'gpt-image-2.6',
      required: { field: 'operation', value: 'lxmone_generate_image' },
    },
    {
      id: 'videoModel',
      title: 'Video Model',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_video' },
      options: [
        { label: 'seedance-2.6-flash', id: 'seedance-2.6-flash' },
        { label: 'kling-4.5-preview', id: 'kling-4.5-preview' },
        { label: 'pixverse-v7', id: 'pixverse-v7' },
        { label: 'happywan', id: 'happywan' },
        { label: 'wan3.0-video-s', id: 'wan3.0-video-s' },
      ],
      value: () => 'seedance-2.6-flash',
      required: { field: 'operation', value: 'lxmone_generate_video' },
    },
    {
      id: 'prompt',
      title: 'Prompt',
      type: 'long-input',
      condition: { field: 'operation', value: GENERATION_OPERATIONS },
      placeholder: 'Describe the image or video to generate',
      required: { field: 'operation', value: GENERATION_OPERATIONS },
    },
    {
      id: 'size',
      title: 'Size',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
      options: [
        { label: 'Default', id: '' },
        { label: '1024x1024', id: '1024x1024' },
        { label: '1536x1024', id: '1536x1024' },
        { label: '1024x1536', id: '1024x1536' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'n',
      title: 'Number of Images',
      type: 'short-input',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
      placeholder: 'Defaults to 1',
      mode: 'advanced',
    },
    {
      id: 'responseFormat',
      title: 'Response Format',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
      options: [
        { label: 'URL', id: 'url' },
        { label: 'Base64 JSON', id: 'b64_json' },
      ],
      value: () => 'url',
      mode: 'advanced',
    },
    {
      id: 'seconds',
      title: 'Duration (Seconds)',
      type: 'short-input',
      condition: { field: 'operation', value: 'lxmone_generate_video' },
      placeholder: 'Model default (e.g., 5 or 10)',
      mode: 'advanced',
    },
    {
      id: 'resolution',
      title: 'Resolution',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_video' },
      options: [
        { label: 'Default', id: '' },
        { label: '480p', id: '480p' },
        { label: '720p', id: '720p' },
        { label: '1080p', id: '1080p' },
        { label: '2K', id: '2K' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'aspectRatio',
      title: 'Aspect Ratio',
      type: 'dropdown',
      condition: { field: 'operation', value: 'lxmone_generate_video' },
      options: [
        { label: 'Default', id: '' },
        { label: '16:9', id: '16:9' },
        { label: '9:16', id: '9:16' },
        { label: '1:1', id: '1:1' },
        { label: '4:3', id: '4:3' },
        { label: '3:4', id: '3:4' },
        { label: '21:9', id: '21:9' },
      ],
      value: () => '',
      mode: 'advanced',
    },
    {
      id: 'referenceImageUrls',
      title: 'Reference Image URLs',
      type: 'long-input',
      condition: { field: 'operation', value: 'lxmone_generate_video' },
      placeholder: 'One public HTTP(S) image URL per line',
      mode: 'advanced',
    },
    {
      id: 'taskId',
      title: 'Task ID',
      type: 'short-input',
      condition: { field: 'operation', value: 'lxmone_get_video_task' },
      placeholder: 'Enter the video task ID',
      required: { field: 'operation', value: 'lxmone_get_video_task' },
      canvasNoun: 'a video task',
    },
  ],
  tools: {
    access: [
      'lxmone_list_models',
      'lxmone_generate_image',
      'lxmone_generate_video',
      'lxmone_get_video_task',
    ],
    config: {
      tool: (params) => params.operation || 'lxmone_list_models',
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const isList = operation === 'lxmone_list_models'
        const isImage = operation === 'lxmone_generate_image'
        const isVideo = operation === 'lxmone_generate_video'

        const model = isImage
          ? ((blockFieldOrToolArg(context, params.imageModel, params.model) as
              string | undefined) ?? 'gpt-image-2.6')
          : isVideo
            ? ((blockFieldOrToolArg(context, params.videoModel, params.model) as
                string | undefined) ?? 'seedance-2.6-flash')
            : undefined

        return {
          apiKey: params.apiKey,
          purpose: isList && params.purpose ? params.purpose : undefined,
          availableOnly: isList ? parseOptionalBooleanInput(params.availableOnly) : undefined,
          model,
          prompt: isImage || isVideo ? params.prompt : undefined,
          size: isImage && params.size ? params.size : undefined,
          n: isImage
            ? parseOptionalNumberInput(params.n, 'Number of Images', { integer: true, min: 1 })
            : undefined,
          responseFormat: isImage && params.responseFormat ? params.responseFormat : undefined,
          seconds: isVideo
            ? parseOptionalNumberInput(params.seconds, 'Duration (Seconds)', {
                integer: true,
                min: 1,
              })
            : undefined,
          resolution: isVideo && params.resolution ? params.resolution : undefined,
          aspectRatio: isVideo && params.aspectRatio ? params.aspectRatio : undefined,
          referenceImageUrls:
            isVideo && params.referenceImageUrls ? params.referenceImageUrls : undefined,
          taskId: operation === 'lxmone_get_video_task' ? params.taskId : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    apiKey: { type: 'string', description: 'lxmone.xyz API key' },
    purpose: { type: 'string', description: 'Optional model purpose filter' },
    availableOnly: { type: 'boolean', description: 'Filter catalog to currently available models' },
    imageModel: { type: 'string', description: 'Image model ID' },
    videoModel: { type: 'string', description: 'Video model ID' },
    prompt: { type: 'string', description: 'Generation prompt' },
    size: { type: 'string', description: 'Image dimensions' },
    n: { type: 'number', description: 'Number of images to generate' },
    responseFormat: { type: 'string', description: 'Image response format (url or b64_json)' },
    seconds: { type: 'number', description: 'Requested video duration in seconds' },
    resolution: { type: 'string', description: 'Target video resolution' },
    aspectRatio: { type: 'string', description: 'Video aspect ratio' },
    referenceImageUrls: { type: 'json', description: 'Optional public reference image URLs' },
    taskId: { type: 'string', description: 'Video generation task ID' },
  },
  outputs: {
    generatedAt: {
      type: 'string',
      description: 'Timestamp when the model catalog snapshot was generated',
      condition: { field: 'operation', value: 'lxmone_list_models' },
    },
    total: {
      type: 'number',
      description: 'Number of matching models returned',
      condition: { field: 'operation', value: 'lxmone_list_models' },
    },
    models: {
      type: 'array',
      description:
        'Matching catalog models (name, family, purpose, protocolId, billingMode, available, description, pricingSummary, fromUsd)',
      condition: { field: 'operation', value: 'lxmone_list_models' },
    },
    created: {
      type: 'number',
      description: 'Unix timestamp when the image response was created',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
    },
    imageUrl: {
      type: 'string',
      description: 'URL of the first generated image',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
    },
    images: {
      type: 'array',
      description: 'Generated images (url, b64Json, revisedPrompt)',
      condition: { field: 'operation', value: 'lxmone_generate_image' },
    },
    taskId: {
      type: 'string',
      description: 'Video generation task ID',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    status: {
      type: 'string',
      description: 'Video task status',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    model: {
      type: 'string',
      description: 'Model ID used for the video task',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    progress: {
      type: 'number',
      description: 'Task completion percentage when available',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    videoUrl: {
      type: 'string',
      description: 'Direct video URL when available',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    contentUrl: {
      type: 'string',
      description: 'Authenticated MP4 download endpoint (/v1/videos/{taskId}/content)',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
    error: {
      type: 'string',
      description: 'Failure reason when a video task fails',
      condition: { field: 'operation', value: ['lxmone_generate_video', 'lxmone_get_video_task'] },
    },
  },
}

export const LxmoneBlockMeta = {
  tags: ['image-generation', 'video-generation', 'automation'],
  url: 'https://lxmone.xyz',
  templates: [
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz catalog watcher',
      prompt:
        'Build a scheduled workflow that fetches the live lxmone.xyz model catalog filtered to video models, compares the available model list against a Sim table, and posts newly available models and USD pricing to Slack.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'automation'],
      alsoIntegrations: ['slack'],
      featured: true,
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz campaign still batch',
      prompt:
        'Create a workflow that reads product campaign rows from a Sim table, drafts studio photography prompts with an agent, generates images with lxmone.xyz using gpt-image-2.6 or seedream-5.5, and writes each image URL back to the table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'automation'],
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz async video pipeline',
      prompt:
        'Build a workflow that takes a creative brief, writes a concise motion prompt with an agent, submits a single video job with lxmone.xyz using seedance-2.6-flash, and stores the returned task ID in a Sim table for status polling.',
      modules: ['agent', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['content', 'automation'],
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz video status poller',
      prompt:
        'Build a scheduled workflow that reads pending lxmone.xyz video task IDs from a Sim table, checks each job with Get Video Task, updates completed rows with the video and content URLs, and flags failed tasks.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'automation'],
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz storyboard keyframe generator',
      prompt:
        'Create a workflow that splits a short script into scene beats with an agent, generates consistent keyframe stills via lxmone.xyz nano-banana-3, and submits image-guided video tasks using kling-4.5-preview with reference image URLs.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'creative'],
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz multi-model clip comparison',
      prompt:
        'Build a workflow that takes one visual prompt, submits parallel video tasks to pixverse-v7 and wan3.0-video-s on lxmone.xyz, and logs both task IDs and target settings into a Sim table for side-by-side review.',
      modules: ['tables', 'workflows'],
      category: 'engineering',
      tags: ['evaluation', 'automation'],
    },
    {
      icon: LxmoneIcon,
      title: 'lxmone.xyz vertical social reel studio',
      prompt:
        'Create a workflow that turns a blog post into a 9:16 cover image using seedream-5.5 and a short vertical video clip using happywan on lxmone.xyz, saving the image URL and video task ID for publishing.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['social', 'content'],
    },
  ],
  skills: [
    {
      name: 'browse-lxmone-models',
      description:
        'Inspect currently available lxmone.xyz image, video, language, and audio models with USD pricing.',
      content:
        '# Browse lxmone.xyz Models\n\nCheck live model availability before selecting a model ID for generation.\n\n## Steps\n1. Call List Models with `availableOnly: true` and an optional `purpose` filter (`image` or `video`).\n2. Confirm the model ID is marked `available: true` and note its `protocolId` and `pricingSummary`.\n3. Use `openai-images` models with Generate Image and `async-video-videos` models with Generate Video.\n\n## Output\nA short list of live model IDs with their purpose, protocol, and USD pricing summary.',
    },
    {
      name: 'generate-lxmone-image',
      description:
        'Generate images with live lxmone.xyz models such as gpt-image-2.6, seedream-5.5, or nano-banana-3.',
      content:
        '# Generate an Image on lxmone.xyz\n\nCreate images using the OpenAI-compatible `/v1/images/generations` endpoint on lxmone.xyz.\n\n## Steps\n1. Choose a live image model (`gpt-image-2.6`, `seedream-5.5`, or `nano-banana-3`).\n2. Write a clear visual prompt and optionally specify `size`, `n`, and `responseFormat` (`url` or `b64_json`).\n3. Run Generate Image once — do not blindly retry billable POST requests on ambiguous failures.\n4. Save or download returned `imageUrl` links promptly before temporary URLs expire.\n\n## Output\nThe primary `imageUrl` and the full `images` list.',
    },
    {
      name: 'generate-lxmone-video-async',
      description:
        'Submit an asynchronous video task on lxmone.xyz and track it safely with its returned task ID.',
      content:
        '# Generate a Video on lxmone.xyz\n\nSubmit a video job once and poll its status without creating duplicate billable tasks.\n\n## Steps\n1. Select a live video model (`seedance-2.6-flash`, `kling-4.5-preview`, `pixverse-v7`, `happywan`, or `wan3.0-video-s`).\n2. Call Generate Video with the prompt and optional `seconds`, `resolution`, `aspectRatio`, and public HTTP(S) `referenceImageUrls`.\n3. Persist the returned `taskId` immediately; never resubmit on transient poll errors.\n4. Call Get Video Task with that `taskId` until `status` is `completed` or `failed`, then fetch the completed video from `videoUrl` or `contentUrl`.\n\n## Output\nThe `taskId`, current `status`, `progress`, and final `videoUrl` / `contentUrl`.',
    },
  ],
} as const satisfies BlockMeta
