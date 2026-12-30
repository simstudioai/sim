import { describe, expect, it } from 'vitest'
import { findRouteBoundaryViolations, isRedirectOnly } from './check-route-boundaries'

const W = 'workspace/[workspaceId]'
const RENDERS = 'export default function Page() { return <Thing /> }'
const REDIRECTS = "export default async function Page() { redirect('/x') }"

const errorFile = (title: string, back = '') =>
  `export default function E() { return <ErrorState title=${title}>${back}</ErrorState> }`
const BACK = '<ChipLink href={href} leftIcon={ArrowLeft}>Back</ChipLink>'

const run = (files: Record<string, string>) =>
  findRouteBoundaryViolations(new Map(Object.entries(files))).map(
    ({ rule, file }) => `${rule} ${file}`
  )

describe('redirect-only pages', () => {
  it('counts a page that redirects or 404s and renders nothing, and only that', () => {
    expect(isRedirectOnly(REDIRECTS)).toBe(true)
    expect(isRedirectOnly('export default function P() { notFound() }')).toBe(true)
    expect(isRedirectOnly(`${REDIRECTS}\nconst x = <A />`)).toBe(false)
    // Re-exports an imported component: it renders, though it has no JSX of its own.
    expect(isRedirectOnly("import U from './u'\nexport default U")).toBe(false)
  })
})

describe('missing-error', () => {
  it('flags a rendering page whose only boundary is the root', () => {
    expect(
      run({
        [`${W}/error.tsx`]: errorFile("'Something went wrong'"),
        [`${W}/changelog/page.tsx`]: RENDERS,
      })
    ).toEqual([`missing-error ${W}/changelog/page.tsx`])
  })

  it('accepts an error in the folder or an ancestor below the root, and skips redirects', () => {
    expect(
      run({
        [`${W}/tables/error.tsx`]: errorFile('"Couldn\'t load tables"'),
        [`${W}/tables/page.tsx`]: RENDERS,
        [`${W}/tables/view/page.tsx`]: RENDERS,
        [`${W}/settings/page.tsx`]: REDIRECTS,
        [`${W}/w/[workflowId]/page.tsx`]: RENDERS,
        'invite/page.tsx': RENDERS,
      })
    ).toEqual([])
  })
})

describe('error-title and error-back', () => {
  it('flags a title not shaped "Couldn\'t load <noun>", and a root that says anything else', () => {
    expect(
      run({
        [`${W}/error.tsx`]: errorFile('"Couldn\'t load workspace"'),
        [`${W}/page.tsx`]: REDIRECTS,
        [`${W}/logs/error.tsx`]: errorFile("'Something went wrong'"),
        [`${W}/logs/page.tsx`]: RENDERS,
        [`${W}/files/error.tsx`]: errorFile('"Couldn\'t load Files"'),
        [`${W}/files/page.tsx`]: RENDERS,
        [`${W}/components/error/error.tsx`]: errorFile("'Page not found'"),
      })
    ).toEqual([
      `error-title ${W}/error.tsx`,
      `error-title ${W}/files/error.tsx`,
      `error-title ${W}/logs/error.tsx`,
    ])
  })

  it('wants a Back link in a record segment, except where there is no list', () => {
    expect(
      run({
        [`${W}/files/[fileId]/error.tsx`]: errorFile('"Couldn\'t load file"'),
        [`${W}/files/[fileId]/page.tsx`]: RENDERS,
        [`${W}/tables/[tableId]/error.tsx`]: errorFile('"Couldn\'t load table"', BACK),
        [`${W}/tables/[tableId]/page.tsx`]: RENDERS,
        [`${W}/chat/[chatId]/error.tsx`]: errorFile('"Couldn\'t load chat"'),
        [`${W}/chat/[chatId]/page.tsx`]: RENDERS,
      })
    ).toEqual([`error-back ${W}/files/[fileId]/error.tsx`])
  })
})

describe('loading boundaries', () => {
  it('flags a loader that returns null, anywhere in the app', () => {
    expect(
      run({
        'access-requests/loading.tsx': 'export default function L() { return null }',
        'invite/loading.tsx': 'export default () => null',
        'home/loading.tsx': 'export default function L() { return <ApplicationLoading /> }',
        'home/page.tsx': REDIRECTS,
      })
    ).toEqual(['loading-null access-requests/loading.tsx', 'loading-null invite/loading.tsx'])
  })

  it('flags literal placeholders in a loader under a root', () => {
    expect(
      run({
        [`${W}/logs/loading.tsx`]:
          "export default function L() { return <R searchPlaceholder='Search logs' placeholder={`x`} /> }",
        [`${W}/files/loading.tsx`]:
          'export default function L() { return <R searchPlaceholder={FILES_SEARCH_PLACEHOLDER} /> }',
      })
    ).toEqual([
      `loading-placeholder ${W}/logs/loading.tsx`,
      `loading-placeholder ${W}/logs/loading.tsx`,
    ])
  })
})
