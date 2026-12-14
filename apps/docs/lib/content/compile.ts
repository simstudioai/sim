import { createHash } from 'node:crypto'
import { compile } from '@mdx-js/mdx'
import rehypeShiki from '@shikijs/rehype'
import Slugger from 'github-slugger'
import type { Element, Root as HtmlRoot } from 'hast'
import type { Root, RootContent } from 'mdast'
import type { MdxjsEsm } from 'mdast-util-mdxjs-esm'
import { toString as mdastToString } from 'mdast-util-to-string'
import remarkGfm from 'remark-gfm'
import { visit } from 'unist-util-visit'
import type { VFile } from 'vfile'
import { serializeMarkdown } from '@/lib/content/markdown'
import type { DocsHeading } from '@/lib/content/types'
import { getIntegrationCatalogContent, type IntegrationFaq } from '@/lib/integrations/seo'
import { simShikiOptions } from '@/lib/shiki-theme'

const COMPONENT_IMPORTS: Record<string, readonly string[]> = {
  '@sim/emcn-docs/callout': ['Callout'],
  '@sim/emcn-docs/cards': ['Cards', 'Card'],
  '@sim/emcn-docs/steps': ['Steps', 'Step'],
  '@sim/emcn-docs/tabs': ['Tabs', 'Tab', 'TabsList', 'TabsTrigger'],
  '@/components/docs/image/image': ['Image'],
  '@sim/emcn-docs/command-table': ['CommandTable'],
  '@sim/emcn-docs/reference-details': ['ReferenceDetails'],
  '@/components/introduction/introduction': ['IntroductionHero', 'IntroductionLink'],
  '@/components/workflow-preview': ['WorkflowPreview', 'BlockPreview', 'OutputBundle'],
}
const HTML_ELEMENTS = new Set([
  'a',
  'div',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'code',
  'br',
  'span',
  'img',
  'video',
  'source',
  'iframe',
  'strong',
  'em',
  'details',
  'summary',
])

interface CompileContext {
  source: string
  description: string
  /** Questions appended to the page as its FAQ section (integration pages and their index). */
  faqs: readonly IntegrationFaq[]
  headings: DocsHeading[]
  markdown: string
  links: string[]
  media: string[]
  ids: string[]
  codeFences: Array<{ lang?: string | null; meta?: string | null; sha256: string }>
}

function checkImports(node: MdxjsEsm, allowed: Set<string>, source: string) {
  for (const statement of node.data?.estree?.body ?? []) {
    if (statement.type !== 'ImportDeclaration' || typeof statement.source.value !== 'string')
      throw new Error(`${source}: only component imports are supported in MDX ESM`)
    const path = statement.source.value
    const exports = COMPONENT_IMPORTS[path]
    if (!exports) throw new Error(`${source}: unknown component module ${path}`)
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier')
        throw new Error(`${source}: use named component imports`)
      const imported =
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : specifier.imported.value
      if (typeof imported !== 'string')
        throw new Error(`${source}: component names must be strings`)
      if (
        !exports.includes(imported) &&
        !(path === '@/components/workflow-preview' && imported.endsWith('_WORKFLOW'))
      )
        throw new Error(`${source}: unknown export ${imported} from ${path}`)
      allowed.add(specifier.local.name)
    }
  }
}

const text = (value: string) => ({ type: 'text' as const, value })

/**
 * The integrations index's catalog, as Markdown: every integration by category, each linking to
 * its page. Expanded in place of `<IntegrationCatalog />` before headings, anchors and links are
 * collected, so the catalog is in the table of contents, the anchor and link checks, the Markdown
 * copy and search like authored content.
 */
function integrationCatalogNodes(): RootContent[] {
  const { intro, categories } = getIntegrationCatalogContent()
  return [
    { type: 'paragraph', children: [text(intro)] },
    ...categories.flatMap((category): RootContent[] => [
      {
        type: 'heading',
        depth: 3,
        children: [
          text(`${category.label} (${category.integrations.length}) [#category-${category.id}]`),
        ],
      },
      {
        type: 'list',
        ordered: false,
        spread: false,
        children: category.integrations.map((integration) => ({
          type: 'listItem' as const,
          spread: false,
          children: [
            {
              type: 'paragraph' as const,
              children: [
                {
                  type: 'link' as const,
                  url: integration.path,
                  children: [text(integration.name)],
                },
                text(`: ${integration.description}`),
              ],
            },
          ],
        })),
      },
    ]),
  ]
}

/** A page's FAQ, as Markdown, so it reaches the Markdown copy and search as well as the page. */
function faqNodes(faqs: readonly IntegrationFaq[]): RootContent[] {
  if (faqs.length === 0) return []
  return [
    { type: 'heading', depth: 2, children: [text('Frequently asked questions [#faq]')] },
    ...faqs.flatMap(({ question, answer }): RootContent[] => [
      { type: 'heading', depth: 3, children: [text(question)] },
      { type: 'paragraph', children: [text(answer)] },
    ]),
  ]
}

function catalogPlugin(context: CompileContext) {
  return (tree: Root) => {
    tree.children = tree.children.flatMap((node) =>
      node.type === 'mdxJsxFlowElement' && node.name === 'IntegrationCatalog'
        ? integrationCatalogNodes()
        : [node]
    )
    tree.children.push(...faqNodes(context.faqs))
    const slugger = new Slugger()
    const ids = new Set<string>()
    const allowed = new Set<string>()
    visit(tree, 'mdxjsEsm', (node) => checkImports(node, allowed, context.source))
    const addId = (id: string) => {
      if (ids.has(id)) throw new Error(`${context.source}: duplicate anchor #${id}`)
      ids.add(id)
    }
    visit(tree, (node) => {
      if (node.type === 'code')
        context.codeFences.push({
          lang: node.lang,
          meta: node.meta,
          sha256: createHash('sha256').update(node.value).digest('hex'),
        })
      if (node.type === 'heading') {
        const last = node.children.at(-1)
        const match = last?.type === 'text' ? /\s*\[#([\s\S]+?)]\s*$/.exec(last.value) : null
        if (last?.type === 'text' && match) last.value = last.value.slice(0, match.index)
        const title = mdastToString(node)
        const id = match?.[1] ?? slugger.slug(title)
        addId(id)
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id } }
        context.headings.push({ id, title, depth: node.depth })
      }
      if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
        if (node.name && !allowed.has(node.name) && !HTML_ELEMENTS.has(node.name))
          throw new Error(`${context.source}: unknown component ${node.name}`)
        for (const attribute of node.attributes) {
          if (attribute.type !== 'mdxJsxAttribute' || typeof attribute.value !== 'string') continue
          if (attribute.name === 'id') addId(attribute.value)
          if (attribute.name === 'href') context.links.push(attribute.value)
          if (attribute.name === 'src') context.media.push(attribute.value)
        }
      }
      if (node.type === 'link' || node.type === 'definition') context.links.push(node.url)
      if (node.type === 'image') context.media.push(node.url)
    })
    context.ids = [...ids]
    context.markdown = serializeMarkdown(tree)
    const firstParagraph = tree.children.findIndex((node) => node.type === 'paragraph')
    if (
      firstParagraph >= 0 &&
      mdastToString(tree.children[firstParagraph]).trim() === context.description.trim()
    )
      tree.children.splice(firstParagraph, 1)
  }
}

function codeMetadata() {
  return (tree: HtmlRoot, file: VFile) => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'pre') return
      const code = node.children.find(
        (child): child is Element => child.type === 'element' && child.tagName === 'code'
      )
      if (!code) return
      const classes = Array.isArray(code.properties.className) ? code.properties.className : []
      const language = classes.find(
        (value) => typeof value === 'string' && value.startsWith('language-')
      )
      const meta = typeof code.data?.meta === 'string' ? code.data.meta : ''
      node.properties['data-language'] = typeof language === 'string' ? language.slice(9) : 'text'
      node.properties['data-code'] = code.children
        .filter((child) => child.type === 'text')
        .map((child) => child.value)
        .join('')
        .replace(/\n$/, '')
      const title = /(?:title|filename)=["']([^"']+)["']/.exec(meta)?.[1]
      if (title) node.properties['data-title'] = title
    })
    if (!file.path) throw new Error('Compiled documentation requires source provenance')
  }
}

function staticImages() {
  return (tree: Root) => {
    const imageComponents = new Set<string>()
    visit(tree, 'mdxjsEsm', (node) => {
      for (const statement of node.data?.estree?.body ?? []) {
        if (
          statement.type !== 'ImportDeclaration' ||
          statement.source.value !== '@/components/docs/image/image'
        )
          continue
        for (const specifier of statement.specifiers)
          if (specifier.type === 'ImportSpecifier') imageComponents.add(specifier.local.name)
      }
    })
    const imports: MdxjsEsm[] = []
    visit(tree, (node) => {
      if (
        (node.type !== 'mdxJsxFlowElement' && node.type !== 'mdxJsxTextElement') ||
        !node.name ||
        !imageComponents.has(node.name)
      )
        return
      const source = node.attributes.find(
        (attribute) => attribute.type === 'mdxJsxAttribute' && attribute.name === 'src'
      )
      if (
        source?.type !== 'mdxJsxAttribute' ||
        typeof source.value !== 'string' ||
        !/^\/static\/.+\.(png|jpe?g|webp|avif)$/.test(source.value)
      )
        return
      const name = `__docsImage${imports.length}`
      const specifier = `@/public${source.value}`
      imports.push({
        type: 'mdxjsEsm',
        value: `import ${name} from ${JSON.stringify(specifier)}`,
        data: {
          estree: {
            type: 'Program',
            sourceType: 'module',
            body: [
              {
                type: 'ImportDeclaration',
                attributes: [],
                specifiers: [
                  { type: 'ImportDefaultSpecifier', local: { type: 'Identifier', name } },
                ],
                source: { type: 'Literal', value: specifier },
              },
            ],
          },
        },
      })
      source.value = {
        type: 'mdxJsxAttributeValueExpression',
        value: name,
        data: {
          estree: {
            type: 'Program',
            sourceType: 'module',
            body: [{ type: 'ExpressionStatement', expression: { type: 'Identifier', name } }],
          },
        },
      }
    })
    tree.children.unshift(...imports)
  }
}

/** Compiles trusted repository MDX once at build time; no evaluators or compilers ship to the browser. */
export async function compileDocument(
  source: string,
  body: string,
  description: string,
  faqs: readonly IntegrationFaq[] = []
) {
  const context: CompileContext = {
    source,
    description,
    faqs,
    headings: [],
    markdown: '',
    links: [],
    media: [],
    ids: [],
    codeFences: [],
  }
  const result = await compile(
    { value: body, path: source },
    {
      format: 'mdx',
      outputFormat: 'program',
      development: false,
      remarkPlugins: [remarkGfm, [catalogPlugin, context], staticImages],
      rehypePlugins: [
        codeMetadata,
        [rehypeShiki, { ...simShikiOptions, fallbackLanguage: 'text' }],
      ],
    }
  )
  return { ...context, javascript: String(result) }
}
