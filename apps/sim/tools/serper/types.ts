import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Shared output property definitions for Serper API responses.
 * Based on Serper.dev API documentation: https://serper.dev/
 * Reference: https://github.com/yigitkonur/serper-deno-sdk
 */

/**
 * Combined search result output definition (supports all search types for legacy compatibility)
 * This is used when returning a unified result format across different search types
 */
export const SERPER_SEARCH_RESULT_OUTPUT_PROPERTIES = {
  title: { type: 'string', description: 'Result title' },
  link: { type: 'string', description: 'Result URL' },
  snippet: { type: 'string', description: 'Result description/snippet', optional: true },
  position: { type: 'number', description: 'Position in search results' },
  date: { type: 'string', description: 'Publication date (news/videos)', optional: true },
  imageUrl: { type: 'string', description: 'Image URL (images/news/shopping)', optional: true },
  source: { type: 'string', description: 'Source name (news/videos/shopping)', optional: true },
  rating: { type: 'number', description: 'Rating (places)', optional: true },
  ratingCount: { type: 'number', description: 'Number of reviews (places)', optional: true },
  address: { type: 'string', description: 'Address (places)', optional: true },
  price: { type: 'string', description: 'Price (shopping)', optional: true },
  duration: { type: 'string', description: 'Duration (videos)', optional: true },
} as const satisfies Record<string, OutputProperty>

export interface SearchParams {
  query: string
  apiKey: string
  num?: number
  gl?: string
  hl?: string
  type?: 'search' | 'news' | 'places' | 'images' | 'videos' | 'shopping' | 'scholar' | 'patents'
  tbs?: string
}

export interface SearchResult {
  title: string
  link: string
  snippet?: string
  position: number
  imageUrl?: string
  date?: string
  source?: string
  rating?: number
  ratingCount?: number
  /** Legacy passthrough of the raw `reviews` key on places items; not an advertised output. */
  reviews?: number
  address?: string
  price?: string
  duration?: string
}

interface KnowledgeGraph {
  title: string
  type?: string
  description?: string
  descriptionSource?: string
  descriptionLink?: string
  imageUrl?: string
  website?: string
  attributes?: Record<string, string>
}

interface AnswerBox {
  snippet?: string
  answer?: string
  title?: string
  link?: string
}

interface PeopleAlsoAsk {
  question: string
  snippet?: string
  title?: string
  link?: string
}

interface RelatedSearch {
  query: string
}

interface TopStory {
  title: string
  link: string
  source: string
  date?: string
  imageUrl?: string
}

export interface SearchResponse extends ToolResponse {
  output: {
    searchResults: SearchResult[]
    knowledgeGraph?: KnowledgeGraph
    answerBox?: AnswerBox
    peopleAlsoAsk?: PeopleAlsoAsk[]
    relatedSearches?: RelatedSearch[]
    topStories?: TopStory[]
  }
}
