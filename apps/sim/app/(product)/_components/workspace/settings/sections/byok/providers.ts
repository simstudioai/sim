import type { ComponentType } from 'react'
import {
  AnthropicIcon,
  BasetenIcon,
  type BYOKProviderId,
  CohereIcon,
  FalIcon,
  FireworksIcon,
  GeminiIcon,
  GoogleIcon,
  KieIcon,
  KimiIcon,
  LitellmIcon,
  MiniMaxIcon,
  MistralIcon,
  OllamaIcon,
  OpenAIIcon,
  QwenIcon,
  TogetherIcon,
  TypeSafeIcon,
  VercelIcon,
  xAIIcon,
  ZaiIcon,
} from '@/app/(product)/_lib/data/byok'

interface ByokProvider {
  id: BYOKProviderId
  name: string
  /** Brand artwork for a provider the design system has no mark for. */
  icon?: ComponentType<{ className?: string }>
  description: string
  placeholder: string
  /** Set for an endpoint provider, whose entry names its own server and may need no key. */
  baseUrlPlaceholder?: string
}

export const PROVIDERS: readonly ByokProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    icon: OpenAIIcon,
    description: 'LLM calls and Knowledge Base embeddings',
    placeholder: 'sk-...',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    icon: AnthropicIcon,
    description: 'LLM calls',
    placeholder: 'sk-ant-...',
  },
  {
    id: 'google',
    name: 'Google',
    icon: GeminiIcon,
    description: 'LLM calls',
    placeholder: 'Enter your API key',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    icon: MistralIcon,
    description: 'LLM calls and Knowledge Base OCR',
    placeholder: 'Enter your API key',
  },
  {
    id: 'zai',
    name: 'Z.ai',
    icon: ZaiIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Z.ai API key',
  },
  {
    id: 'cohere',
    name: 'Cohere',
    icon: CohereIcon,
    description: 'Embeddings and Knowledge Base reranking',
    placeholder: 'Enter your Cohere API key',
  },
  { id: 'xai', name: 'xAI', icon: xAIIcon, description: 'LLM calls', placeholder: 'xai-...' },
  { id: 'kimi', name: 'Kimi', icon: KimiIcon, description: 'LLM calls', placeholder: 'sk-...' },
  {
    id: 'typesafe',
    name: 'TypeSafe',
    icon: TypeSafeIcon,
    description: 'Jev evaluation models',
    placeholder: 'Enter your TypeSafe API key',
  },
  {
    id: 'fireworks',
    name: 'Fireworks',
    icon: FireworksIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Fireworks API key',
  },
  {
    id: 'together',
    name: 'Together AI',
    icon: TogetherIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Together AI API key',
  },
  {
    id: 'baseten',
    name: 'Baseten',
    icon: BasetenIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Baseten API key',
  },
  {
    id: 'nebius',
    name: 'Nebius',
    description: 'LLM calls',
    placeholder: 'Enter your Nebius Token Factory API key',
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    icon: OllamaIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Ollama API key',
  },
  {
    id: 'vercel-ai-gateway',
    name: 'Vercel AI Gateway',
    icon: VercelIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Vercel AI Gateway API key',
  },
  {
    id: 'litellm',
    name: 'LiteLLM',
    icon: LitellmIcon,
    description: 'OpenAI-compatible endpoint',
    placeholder: 'Enter your API key',
    baseUrlPlaceholder: 'https://litellm.example.com',
  },
  {
    id: 'kie',
    name: 'Kie',
    icon: KieIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Kie API key',
  },
  {
    id: 'thinkingmachines',
    name: 'Thinking Machines',
    description: 'LLM calls',
    placeholder: 'Enter your Thinking Machines Tinker API key',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    icon: MiniMaxIcon,
    description: 'LLM calls',
    placeholder: 'Enter your MiniMax API key',
  },
  {
    id: 'alibaba',
    name: 'Alibaba Cloud',
    icon: QwenIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Model Studio (Singapore) API key',
  },
  {
    id: 'falai',
    name: 'Fal.ai',
    icon: FalIcon,
    description: 'Image and video generation',
    placeholder: 'Enter your Fal.ai API key',
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    description: 'Web scraping, crawling, search, and extraction',
    placeholder: 'Enter your Firecrawl API key',
  },
  {
    id: 'exa',
    name: 'Exa',
    description: 'AI-powered search and research',
    placeholder: 'Enter your Exa API key',
  },
  {
    id: 'context_dev',
    name: 'Context.dev',
    description: 'Web scraping, crawling, search, and brand intelligence',
    placeholder: 'Enter your Context.dev API key',
  },
  {
    id: 'tinyfish',
    name: 'TinyFish',
    description: 'Web agent automation, search, and page fetching',
    placeholder: 'Enter your TinyFish API key',
  },
  {
    id: 'serper',
    name: 'Serper',
    description: 'Google search API',
    placeholder: 'Enter your Serper API key',
  },
  {
    id: 'linkup',
    name: 'Linkup',
    description: 'Web search and content retrieval',
    placeholder: 'Enter your Linkup API key',
  },
  {
    id: 'parallel_ai',
    name: 'Parallel AI',
    description: 'Web search, extraction, and deep research',
    placeholder: 'Enter your Parallel AI API key',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    description: 'AI-powered chat and web search',
    placeholder: 'pplx-...',
  },
  {
    id: 'jina',
    name: 'Jina AI',
    description: 'Web reading and search',
    placeholder: 'jina_...',
  },
  {
    id: 'google_cloud',
    name: 'Google Cloud',
    icon: GoogleIcon,
    description: 'Translate, Maps, PageSpeed, and Books APIs',
    placeholder: 'Enter your Google Cloud API key',
  },
  {
    id: 'brandfetch',
    name: 'Brandfetch',
    description: 'Brand assets, logos, colors, and company info',
    placeholder: 'Enter your Brandfetch API key',
  },
  {
    id: 'hunter',
    name: 'Hunter',
    description: 'Email finder, verification, and domain search',
    placeholder: 'Enter your Hunter.io API key',
  },
  {
    id: 'peopledatalabs',
    name: 'People Data Labs',
    description: 'Person and company enrichment, search, and identity',
    placeholder: 'Enter your People Data Labs API key',
  },
  {
    id: 'findymail',
    name: 'Findymail',
    description: 'Email finder, verification, and phone lookup',
    placeholder: 'Enter your Findymail API key',
  },
  {
    id: 'prospeo',
    name: 'Prospeo',
    description: 'Person and company enrichment and search',
    placeholder: 'Enter your Prospeo API key',
  },
  {
    id: 'wiza',
    name: 'Wiza',
    description: 'Prospect search, individual reveal, and company enrichment',
    placeholder: 'Enter your Wiza API key',
  },
  {
    id: 'datagma',
    name: 'Datagma',
    description: 'Email, phone, person, and company enrichment',
    placeholder: 'Enter your Datagma API key',
  },
  {
    id: 'dropcontact',
    name: 'Dropcontact',
    description: 'GDPR-compliant contact enrichment and email finding',
    placeholder: 'Enter your Dropcontact API key',
  },
  {
    id: 'leadmagic',
    name: 'LeadMagic',
    description: 'Email finding, validation, and B2B profile enrichment',
    placeholder: 'Enter your LeadMagic API key',
  },
  {
    id: 'icypeas',
    name: 'Icypeas',
    description: 'Email finding and verification',
    placeholder: 'Enter your Icypeas API key',
  },
  {
    id: 'enrow',
    name: 'Enrow',
    description: 'Email finding and verification',
    placeholder: 'Enter your Enrow API key',
  },
  {
    id: 'zerobounce',
    name: 'ZeroBounce',
    description: 'Real-time email validation and deliverability checks',
    placeholder: 'Enter your ZeroBounce API key',
  },
  {
    id: 'neverbounce',
    name: 'NeverBounce',
    description: 'Real-time email verification and list cleaning',
    placeholder: 'Enter your NeverBounce API key',
  },
  {
    id: 'millionverifier',
    name: 'MillionVerifier',
    description: 'Real-time email verification and deliverability checks',
    placeholder: 'Enter your MillionVerifier API key',
  },
]

/**
 * Every provider belongs to exactly one group; rows keep their `PROVIDERS` order within it. The
 * models group is the one a permission group's model provider choices narrow.
 */
export const PROVIDER_SECTIONS: readonly {
  label: string
  models: boolean
  ids: readonly BYOKProviderId[]
}[] = [
  {
    label: 'Models',
    models: true,
    ids: [
      'openai',
      'anthropic',
      'google',
      'mistral',
      'zai',
      'cohere',
      'xai',
      'kimi',
      'typesafe',
      'fireworks',
      'together',
      'baseten',
      'nebius',
      'ollama-cloud',
      'vercel-ai-gateway',
      'litellm',
      'kie',
      'thinkingmachines',
      'minimax',
      'alibaba',
      'falai',
    ],
  },
  {
    label: 'Search & web',
    models: false,
    ids: [
      'firecrawl',
      'exa',
      'context_dev',
      'tinyfish',
      'serper',
      'linkup',
      'parallel_ai',
      'perplexity',
      'jina',
      'google_cloud',
    ],
  },
  {
    label: 'Enrichment',
    models: false,
    ids: [
      'brandfetch',
      'hunter',
      'peopledatalabs',
      'findymail',
      'prospeo',
      'wiza',
      'datagma',
      'dropcontact',
      'leadmagic',
      'icypeas',
      'enrow',
      'zerobounce',
      'neverbounce',
      'millionverifier',
    ],
  },
]

/** The model providers, whose rows a permission group's model choices narrow. */
export const MODEL_PROVIDER_IDS: ReadonlySet<BYOKProviderId> = new Set(
  PROVIDER_SECTIONS.filter((section) => section.models).flatMap((section) => section.ids)
)
