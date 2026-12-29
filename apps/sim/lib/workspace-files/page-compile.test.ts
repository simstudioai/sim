import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { MarkdownManager } from '@tiptap/markdown'
import { describe, expect, it } from 'vitest'
import {
  collectSimPageDiagnostics,
  compileSimPage,
  isHandWrittenCompiledPage,
  isSimPageSource,
  SIM_PAGE_MARKER,
  simPageHeaderError,
} from '@/lib/workspace-files/page-compile'
import { MarkdownMention } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/mention/mention-node'

const SOURCE = `---
title: Workspace Overview
eyebrow: Snapshot · 18 August 2026
lede: A concise inventory.
---

## Summary

An experimentation workspace, **not** a production estate.

\`\`\`sim:table
columns: [Name, Status, "Blocks:num"]
rows:
  - [default-agent, Draft, 2]
  - [forceful-arm, Deployed, 4]
\`\`\`
`

describe('isSimPageSource', () => {
  it('recognises source by its titled frontmatter', () => {
    expect(isSimPageSource(SOURCE)).toBe(true)
  })

  // Files stored by the retired write-time compiler stay renderable as-is.
  it('is false for legacy stored-compiled pages', () => {
    expect(isSimPageSource(`<!DOCTYPE html>\n${SIM_PAGE_MARKER}\n<h1>x</h1>`)).toBe(false)
  })
})

describe('simPageHeaderError', () => {
  it('accepts a valid page and content that never opened a header', () => {
    expect(simPageHeaderError(SOURCE)).toBeNull()
    expect(simPageHeaderError('<!DOCTYPE html><p>--- not a header</p>')).toBeNull()
    expect(simPageHeaderError('')).toBeNull()
  })

  it.each([
    ['an unclosed header', '---\ntitle: T\n<p>body</p>', 'no closing ---'],
    ['text after the opening line', '---title: T\n---\n', 'not on a line of its own'],
    ['a missing title', '---\nlayout: docs\n---\n', '"title"'],
    ['an empty header', '---\n---\n<p>body</p>', '"title"'],
    ['a layout from another tool', '---\ntitle: T\nlayout: post\n---\n', '"layout"'],
    ['broken YAML', '---\ntitle: [T\n---\n', 'not valid YAML'],
    ['a list instead of fields', '---\n- T\n---\n', '"name: value" fields'],
  ])('names what is wrong with %s', (_case, source, reason) => {
    expect(isSimPageSource(source)).toBe(false)
    expect(simPageHeaderError(source)).toContain(reason)
  })
})

describe('compileSimPage', () => {
  it('compiles CRLF source exactly like its LF twin', () => {
    const crlf = SOURCE.replaceAll('\n', '\r\n')
    expect(isSimPageSource(crlf)).toBe(true)
    expect(compileSimPage(SOURCE)).toContain('<table>')
    expect(compileSimPage(crlf)).toBe(compileSimPage(SOURCE))
  })

  // Authoring mistakes surface on the page the author reads, not in a log.
  // A malformed block renders NOTHING for the reader; the skip is reported
  // only through diagnostics, which apply_file_edit hands back to the agent.
  it('omits a malformed structured fence and reports it as a diagnostic', () => {
    const source = '---\ntitle: T\n---\n```sim:kv\n- { key: }\n```'
    expect(compileSimPage(source)).not.toContain('was skipped')
    expect(collectSimPageDiagnostics(source)).toEqual([
      'sim:kv block starting "- { key: }" skipped: its payload did not match the expected shape',
    ])
  })

  it('sends external links to a new tab on every surface', () => {
    const html = compileSimPage(
      '---\ntitle: T\n---\nSee the [Sim docs](https://docs.sim.ai/start).'
    )
    expect(html).toContain(
      '<a href="https://docs.sim.ai/start" target="_blank" rel="noopener noreferrer">'
    )
  })

  it('resolves workspace image refs to the authed byte route', () => {
    const html = compileSimPage('---\ntitle: T\n---\n![diagram](sim:file/img9)')
    expect(html).toContain('src="/api/files/view/img9"')
  })

  it('resolves a qualified Project file without treating its owner query as part of the ID', () => {
    const html = compileSimPage(
      '---\ntitle: T\n---\n![diagram](sim:file/img%2D9?project=project%2Done)\n[open](sim:file/img%2D9?project=project%2Done#details)',
      { workspaceId: 'ambient-workspace', baseUrl: 'https://sim.example/' }
    )
    expect(html).toContain('src="https://sim.example/api/projects/project-one/files/img-9/content"')
    expect(html).toContain(
      'href="https://sim.example/projects/project-one/files/img-9#details" data-sim-link=""'
    )
  })

  it('retains an explicit workspace owner when a Project page contains a workspace file link', () => {
    const html = compileSimPage(
      '---\ntitle: T\n---\n[open](sim:file/img9?workspace=source-workspace)',
      { projectId: 'ambient-project' }
    )
    expect(html).toContain('href="/workspace/source-workspace/files/img9" data-sim-link=""')
    expect(html).not.toContain('/api/projects/ambient-project/files/img9')
  })

  it('rejects cross-owner images in a Project page before compiling byte URLs', () => {
    for (const owner of ['workspace=source-workspace', 'project=other-project']) {
      expect(() =>
        compileSimPage(`---\ntitle: T\n---\n![diagram](sim:file/img9?${owner})`, {
          projectId: 'ambient-project',
        })
      ).toThrow('Project pages can only embed files owned by the same Project')
    }
  })

  it('leaves ambiguous and malformed file ownership inert instead of inventing a byte URL', () => {
    const links = [
      'sim:file/img9?project=one&workspace=two',
      'sim:file/img9?project=one&project=two',
      'sim:file/img9?organization=one',
      'sim:file/img9?project=',
      'sim:file/img9?project=one%2Ftwo',
      'sim:file/img%252F9?project=one',
      'sim:file/%E0%A4%A?project=one',
    ]
    const html = compileSimPage(
      `---\ntitle: T\n---\n${links.map((link) => `[open](${link}) ![image](${link})`).join('\n')}`,
      { projectId: 'ambient-project' }
    )
    expect(html).not.toContain('/api/projects/')
    expect(html).not.toContain('/api/files/view/')
    expect(html.match(/href="sim:file\//g)).toHaveLength(links.length)
    expect(html.match(/src="sim:file\//g)).toHaveLength(links.length)
  })

  // The rich editor registers its mention tokenizer on the `marked` singleton, which a page must not see.
  it('renders sim links after the editor registers its Markdown extensions in the same process', () => {
    new MarkdownManager({ extensions: [MarkdownMention] })
    const html = compileSimPage('---\ntitle: T\n---\n[open](sim:file/img9)', {
      workspaceId: 'workspace-1',
    })
    expect(html).toContain('href="/workspace/workspace-1/files/img9"')
  })

  it('escapes html in yaml-derived values', () => {
    const html = compileSimPage(
      '---\ntitle: T\n---\n```sim:kv\n- { key: "<script>", value: "<img src=x>" }\n```'
    )
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<img src=x>')
  })
})

describe('isHandWrittenCompiledPage', () => {
  it('rejects content carrying the compiler signature', () => {
    expect(isHandWrittenCompiledPage(`<!DOCTYPE html>\n${SIM_PAGE_MARKER}\n<h1>x</h1>`)).toBe(true)
  })

  it('rejects an artifact-opted document with no styles of its own', () => {
    expect(
      isHandWrittenCompiledPage(
        '<!DOCTYPE html><html><head><meta name="sim-artifact"></head><body><h1>x</h1></body></html>'
      )
    ).toBe(true)
  })
})

describe('in-document tabs', () => {
  const TABBED = `---
title: API Guide
---

Shared intro paragraph.

# Overview

## Getting started

Overview body.

# Reference

## Endpoints

Reference body.
`

  it('turns two top-level headings into tab buttons and panels', () => {
    const html = compileSimPage(TABBED)
    expect(html).toContain('data-doc-tabs')
    expect(html).toContain('data-tab-target="doc-tab-0"')
    expect(html).toContain('>Overview</button>')
    expect(html).toContain('>Reference</button>')
    expect(html).toContain('id="doc-tab-0" data-tab-panel')
    expect(html).toContain('id="doc-tab-1" data-tab-panel')
    expect(html.match(/doc-tab-panel is-active/g)).toHaveLength(1)
    expect(html).toContain('Overview body.')
    expect(html).toContain('Reference body.')
  })

  it.each([
    ['a heading with a long inner run of spaces', (n: number) => `# a${' '.repeat(n)}x\n\n# B`],
    ['a fence line broken by a lone carriage return', (n: number) => `\`\`\`${'a'.repeat(n)}\rx`],
  ])('compiles %s in linear time', (_name, body) => {
    expectLinearGrowth((n) => {
      const source = `---\ntitle: T\n---\n${body(n)}\n`
      return () => compileSimPage(source)
    }, 5000)
  })

  it('keeps the text after a lone carriage return out of a tab title', () => {
    const html = compileSimPage('---\ntitle: T\n---\n# First\rbody\n\n# Second\n\n# Third\n')
    expect(html.match(/data-tab-target/g)).toHaveLength(2)
  })

  it('ignores # lines inside code fences', () => {
    const html = compileSimPage(`---
title: One Pager
---

# Only Tab

\`\`\`bash
# a comment, not a tab
echo hi
\`\`\`

# Second Tab

Body.
`)
    expect(html).toContain('data-doc-tabs')
    expect(html).not.toContain('>a comment, not a tab</button>')
    expect(html.match(/data-tab-target/g)).toHaveLength(2)
  })
})
