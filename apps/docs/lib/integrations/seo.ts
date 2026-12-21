import type { IntegrationMetadata } from '@sim/deployment-config/integration-metadata'
import { INTEGRATION_TOTALS } from '@sim/deployment-config/integration-totals'
import integrationsJson from '@sim/deployment-config/integrations.json'
import { formatLowerBound } from '@sim/utils/formatting'
import { compareStrings, stripVersionSuffix } from '@sim/utils/string'
import type { DocsPage } from '@/lib/content/types'
import { INTEGRATION_SEO_OVERRIDES } from '@/lib/integrations/seo-overrides'

/**
 * Search titles, descriptions and FAQs for the integration pages and the integrations index,
 * built from the integration catalog the way the previous website's integration pages built them,
 * so the pages its `/integrations/*` addresses now redirect to keep their search wording. Every
 * integration in the catalog gets them, new ones included.
 */

/** One question and answer of a page's FAQ, shown on the page and as FAQPage structured data. */
export interface IntegrationFaq {
  question: string
  answer: string
}

interface IntegrationSeo {
  /** The full `<title>`, used verbatim. */
  title: string
  description: string
  faqs: readonly IntegrationFaq[]
}

interface CatalogIntegration {
  type: string
  slug: string
  name: string
  description: string
  authType: IntegrationMetadata['authType']
  integrationType: string
  operations: readonly { name: string; description: string }[]
  triggers: readonly { name: string }[]
}

const INTEGRATIONS = integrationsJson.integrations as readonly CatalogIntegration[]
const BY_TYPE = new Map(INTEGRATIONS.map((integration) => [integration.type, integration]))

/** The docs title template; a full title is used as is so it can match the old wording. */
const DOCS_TITLE_SUFFIX = ' | Sim Docs'
const META_DESCRIPTION_MAX = 160

function sentence(value: string): string {
  const trimmed = value.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

function proseList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function articleFor(name: string): string {
  return /^[aeio]/i.test(name) ? 'an' : 'a'
}

/**
 * Turns a Title Case tool name into a mid-sentence phrase (`Get Markets` → `get markets`). Only
 * plain capitalized words are lowercased, so acronyms and the integration's own name survive.
 */
function toPhrase(toolName: string, integrationName: string): string {
  const keep = new Set(integrationName.split(/\s+/))
  return toolName
    .split(' ')
    .map((word) => (!keep.has(word) && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(' ')
}

function capabilityPhrase({ operations, triggers }: CatalogIntegration): string {
  return [
    operations.length > 0 ? pluralize(operations.length, 'tool') : null,
    triggers.length > 0 ? pluralize(triggers.length, 'trigger') : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' and ')
}

const AUTH_STEP: Record<CatalogIntegration['authType'], (name: string) => string> = {
  oauth: (name) => `Connect ${articleFor(name)} ${name} account in the block's credential field.`,
  'api-key': (name) => `Paste your ${name} API key to authenticate.`,
  credentials: (name) =>
    `Enter the ${name} connection details the block asks for, such as a host or tenant and any username and password.`,
  none: () => 'No authentication is needed, so the block works as soon as you drop it in.',
}

/** The block description, a sample of its tools, then its trigger count, in whole sentences. */
function buildDescription(integration: CatalogIntegration): string {
  const { name, description, operations, triggers } = integration
  const sentences = [sentence(description)]
  if (operations.length > 0) {
    const sample = operations.slice(0, 3).map((operation) => toPhrase(operation.name, name))
    const remaining = operations.length - sample.length
    sentences.push(
      `Sim AI agents can ${proseList(remaining > 0 ? [...sample, pluralize(remaining, `more ${name} action`)] : sample)}.`
    )
  }
  if (triggers.length > 0) {
    sentences.push(
      `${name} events can start agents through ${pluralize(triggers.length, 'trigger')}.`
    )
  }
  return sentences.reduce((text, next) => {
    const joined = `${text} ${next}`
    return joined.length <= META_DESCRIPTION_MAX ? joined : text
  })
}

/** Questions answered from catalog facts only: the description, tools, triggers and auth. */
function buildFaqs(integration: CatalogIntegration): IntegrationFaq[] {
  const { name, description, operations, triggers, authType } = integration
  const firstOperation = operations[0]
  const capability = capabilityPhrase(integration)
  const triggerNames = triggers.map((trigger) => trigger.name)
  const triggerList =
    triggerNames.length > 6
      ? `${triggerNames.slice(0, 6).join(', ')}, and ${triggerNames.length - 6} more`
      : proseList(triggerNames)
  const finalStep = firstOperation
    ? `Pick a tool such as "${firstOperation.name}", wire up its inputs, and click Run.`
    : triggers.length > 0
      ? `Choose the ${name} event you want to listen for, and your agent runs whenever it occurs.`
      : `Configure the block's inputs and click Run.`

  return [
    {
      question: `What is Sim's ${name} integration?`,
      answer: `Sim's ${name} integration ${capability ? `adds ${capability} to` : `connects ${name} to`} the AI agents you build in Sim's visual workflow builder. ${sentence(description)}`,
    },
    ...(operations.length > 0
      ? [
          {
            question: `What can I automate with ${name} in Sim?`,
            answer: `You can ${proseList(operations.slice(0, 5).map((operation) => toPhrase(operation.name, name)))} with ${name} in Sim${
              operations.length > 5
                ? `, plus ${operations.length - 5} more ${name} tools listed on this page`
                : ''
            }. ${operations.length === 1 ? 'It runs' : 'Each runs'} as a tool inside an AI agent, so the agent can combine ${name} with any other connected service and apply LLM reasoning between steps.`,
          },
        ]
      : []),
    {
      question: `How do I connect ${name} to Sim?`,
      answer: `(1) Create a free account at sim.ai. (2) Create an agent in your workspace. (3) Drag ${articleFor(name)} ${name} block onto the workflow builder. (4) ${AUTH_STEP[authType](name)} (5) ${finalStep}`,
    },
    ...(firstOperation && operations.length >= 2
      ? [
          {
            question: `How do I ${toPhrase(firstOperation.name, name)} with ${name} in Sim?`,
            answer: `Add ${articleFor(name)} ${name} block to your agent and select "${firstOperation.name}" as the tool.${
              firstOperation.description ? ` ${sentence(firstOperation.description)}` : ''
            } Fill in the required fields. Inputs can reference outputs from earlier steps, such as text generated by an AI block or data fetched from another integration.`,
          },
        ]
      : []),
    ...(triggers.length > 0
      ? [
          {
            question: `Can ${name} events start a Sim agent automatically?`,
            answer: `Yes. Sim supports ${pluralize(triggers.length, 'trigger')} for ${name}: ${triggerList}. Add ${articleFor(name)} ${name} trigger to your agent, and every matching ${name} event starts a run with the event data available to the rest of the workflow.`,
          },
        ]
      : []),
  ]
}

const INTEGRATION_COUNT = INTEGRATION_TOTALS.integrations
const AUTHENTICATED_COUNT = INTEGRATIONS.filter(
  (integration) => integration.authType !== 'none'
).length

/** Catalog-level questions, answered once on the integrations index. */
const CATALOG_FAQS: readonly IntegrationFaq[] = [
  {
    question: 'How do integrations work in Sim?',
    answer: `Each integration is a block you drag onto Sim's workflow builder. Together, Sim's ${INTEGRATION_COUNT} integrations expose ${formatLowerBound(INTEGRATION_TOTALS.actions)} tools that AI agents can call. ${AUTHENTICATED_COUNT} connect with an account, an API key or connection details, and the rest need no authentication. Wire blocks together, add an AI agent block for reasoning, and run.`,
  },
  {
    question: 'Are Sim integrations free to use?',
    answer: `Yes. Sim's free plan includes every integration in the library, all ${INTEGRATION_COUNT} of them, with no credit card required. Create an account at sim.ai and start building.`,
  },
  {
    question: 'Can an AI agent decide when to use an integration?',
    answer:
      'Yes. This is the core of Sim. You give an agent access to integration tools and describe the goal in plain language; the agent decides which tools to call, in what order, and how to handle the results. Automations adapt to context instead of breaking when inputs change.',
  },
  {
    question: 'Can external events trigger my agents automatically?',
    answer: `Yes. ${INTEGRATION_TOTALS.integrationsWithTriggers} Sim integrations include triggers, delivered by webhook or by polling depending on the service. Add a trigger block to your agent, and every matching event in the external service starts a run.`,
  },
  {
    question: 'How many integrations does Sim support?',
    answer: `Sim supports ${INTEGRATION_COUNT} integrations across messaging, CRMs, databases, developer tools, AI providers, and more, and the catalog grows continually.`,
  },
]

const INDEX_SEO: IntegrationSeo = {
  title: `Integrations for AI agents${DOCS_TITLE_SUFFIX}`,
  description: `Connect ${formatLowerBound(INTEGRATION_COUNT)} apps and services to Sim's AI agents, with ${formatLowerBound(INTEGRATION_TOTALS.actions)} actions, and triggers from ${INTEGRATION_TOTALS.integrationsWithTriggers} of them. Choose an account and use it in a workflow.`,
  faqs: CATALOG_FAQS,
}

/** Display names for the catalog's integration categories, as the app labels them. */
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  ai: 'AI',
  analytics: 'Analytics',
  commerce: 'Commerce',
  communication: 'Communication',
  databases: 'Databases',
  devops: 'DevOps',
  documents: 'Documents',
  email: 'Email',
  hr: 'HR',
  marketing: 'Marketing',
  observability: 'Observability',
  productivity: 'Productivity',
  sales: 'Sales',
  search: 'Search',
  security: 'Security',
  support: 'Support',
}

/** The integrations index's catalog: the totals intro and every integration by category. */
export interface IntegrationCatalogContent {
  intro: string
  categories: readonly {
    id: string
    label: string
    integrations: readonly { name: string; path: string; description: string }[]
  }[]
}

/**
 * Every integration in the catalog, by category, with the catalog totals: what the integrations
 * index lists, in HTML and in its Markdown copy.
 */
export function getIntegrationCatalogContent(): IntegrationCatalogContent {
  const byCategory = new Map<string, CatalogIntegration[]>()
  for (const integration of INTEGRATIONS) {
    const members = byCategory.get(integration.integrationType) ?? []
    members.push(integration)
    byCategory.set(integration.integrationType, members)
  }
  const label = (id: string) => CATEGORY_LABELS[id] ?? id
  return {
    intro: `Connect every tool your team uses. Sim's catalog lists ${INTEGRATION_COUNT} integrations that together give AI agents ${formatLowerBound(INTEGRATION_TOTALS.actions)} actions; ${INTEGRATION_TOTALS.integrationsWithTriggers} of them include triggers that start an agent from an event in the external service.`,
    categories: [...byCategory.entries()]
      .sort(([a], [b]) => compareStrings(label(a), label(b)))
      .map(([id, members]) => ({
        id,
        label: label(id),
        integrations: members.map((integration) => ({
          name: integration.name,
          path: `/integrations/${stripVersionSuffix(integration.type)}`,
          description: integration.description,
        })),
      })),
  }
}

/** The search title, description and FAQ for an integration page or the integrations index. */
export function getIntegrationSeo(
  page: Pick<DocsPage, 'url' | 'integration'>
): IntegrationSeo | null {
  if (page.url === '/integrations') return INDEX_SEO
  const integration = page.integration ? BY_TYPE.get(page.integration.type) : undefined
  if (!integration) return null
  const override = INTEGRATION_SEO_OVERRIDES[integration.slug]
  return {
    title: override?.title ?? `${integration.name} integration for AI agents${DOCS_TITLE_SUFFIX}`,
    description: override?.description ?? buildDescription(integration),
    faqs: override?.faqs ?? buildFaqs(integration),
  }
}
