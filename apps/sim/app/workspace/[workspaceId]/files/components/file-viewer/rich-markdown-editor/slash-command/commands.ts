import type { ComponentType, SVGProps } from 'react'
import {
  ChartColumn,
  Code,
  Heading1,
  Heading2,
  Heading3,
  ImageUp as ImageIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Pilcrow,
  Table as TableIcon,
  TextQuote,
} from '@sim/emcn/icons'
import type { Editor, Range } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { formatShortcut } from '@/lib/core/utils/platform'
import { DASHBOARD_EMBED_LANGUAGE } from '@/lib/dashboards/embed-language'

/** A time-series starter; the table id is left for the author to fill in. */
const DASHBOARD_EMBED_STARTER = `title: Rows over time
time: 7d
source:
  tableId: # table id
blocks:
  - chart: Rows per day
    source:
      groupBy: [createdAt]
      bucket: day
      aggregate:
        rows: { op: count }
    option:
      xAxis: { type: time }
      yAxis: { type: value }
      series:
        - { type: line, encode: { x: createdAt, y: rows } }
`

export interface SlashCommandContext {
  editor: Editor
  range: Range
}

/**
 * Per-editor storage on the `slashCommand` extension. The host editor component sets `insertImage`
 * after mount; it opens an image file picker and uploads + inserts the chosen image(s) at `at`. Null
 * in headless/read-only contexts, where the Image command is a no-op.
 */
export interface SlashCommandStorage {
  insertImage: ((at: number) => void) | null
  /** Set by a host outside a workspace, which has no tables for a chart to read. */
  withoutCharts?: boolean
}

export interface SlashCommandItem {
  title: string
  /** Group heading the item is shown under in the menu. */
  group: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
  /** Extra search terms matched against the slash query, beyond the title. */
  aliases: string[]
  /** Keyboard shortcut shown on the right of the item (omitted when there is none). */
  shortcut?: string
  run: (ctx: SlashCommandContext) => void
}

/**
 * The blocks insertable via the `/` menu. Each `run` first deletes the typed `/query`
 * (`deleteRange(range)`) so the command replaces the trigger text rather than appending.
 * Kept to blocks that round-trip cleanly through markdown — no media/embeds.
 */
export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    title: 'Text',
    group: 'Basic',
    icon: Pilcrow,
    aliases: ['paragraph', 'body'],
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setParagraph().run(),
  },
  {
    title: 'Heading 1',
    group: 'Basic',
    icon: Heading1,
    aliases: ['h1', 'title'],
    shortcut: formatShortcut('1', { alt: true }),
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setHeading({ level: 1 }).run(),
  },
  {
    title: 'Heading 2',
    group: 'Basic',
    icon: Heading2,
    aliases: ['h2', 'subtitle'],
    shortcut: formatShortcut('2', { alt: true }),
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setHeading({ level: 2 }).run(),
  },
  {
    title: 'Heading 3',
    group: 'Basic',
    icon: Heading3,
    aliases: ['h3'],
    shortcut: formatShortcut('3', { alt: true }),
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setHeading({ level: 3 }).run(),
  },
  {
    title: 'Bulleted list',
    group: 'Lists',
    icon: List,
    aliases: ['unordered', 'ul', 'bullet'],
    shortcut: formatShortcut('8', { shift: true }),
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    title: 'Numbered list',
    group: 'Lists',
    icon: ListOrdered,
    aliases: ['ordered', 'ol'],
    shortcut: formatShortcut('7', { shift: true }),
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    title: 'Checklist',
    group: 'Lists',
    icon: ListChecks,
    aliases: ['todo', 'task', 'checkbox'],
    shortcut: formatShortcut('9', { shift: true }),
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    title: 'Quote',
    group: 'Blocks',
    icon: TextQuote,
    aliases: ['blockquote', 'citation'],
    shortcut: formatShortcut('B', { shift: true }),
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    title: 'Code block',
    group: 'Blocks',
    icon: Code,
    aliases: ['codeblock', 'snippet', 'fence'],
    shortcut: formatShortcut('C', { alt: true }),
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
  {
    title: 'Chart',
    group: 'Blocks',
    icon: ChartColumn,
    aliases: ['dashboard', 'graph', 'metric', 'live data'],
    run: ({ editor, range }) =>
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: 'codeBlock',
          attrs: { language: DASHBOARD_EMBED_LANGUAGE },
          content: [{ type: 'text', text: DASHBOARD_EMBED_STARTER }],
        })
        .command(({ tr }) => {
          let fence = -1
          tr.doc.nodesBetween(range.from - 1, tr.doc.content.size, (node, pos) => {
            if (fence < 0 && node.type.name === 'codeBlock') fence = pos
            return fence < 0
          })
          if (fence < 0) return false
          tr.setSelection(TextSelection.create(tr.doc, fence + 1))
          return true
        })
        .run(),
  },
  {
    title: 'Table',
    group: 'Blocks',
    icon: TableIcon,
    aliases: ['grid', 'rows', 'columns'],
    run: ({ editor, range }) =>
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run(),
  },
  {
    title: 'Divider',
    group: 'Blocks',
    icon: Minus,
    aliases: ['hr', 'horizontal rule', 'separator'],
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
  },
  {
    title: 'Image',
    group: 'Media',
    icon: ImageIcon,
    aliases: ['picture', 'photo', 'upload', 'img'],
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).run()
      editor.storage.slashCommand.insertImage?.(editor.state.selection.from)
    },
  },
]

/**
 * Runs a command from the Insert menu rather than from a typed `/`: on the empty line holding the
 * caret, else on a new line after the caret's block, so nothing already written changes.
 */
export function insertBlock(editor: Editor, command: SlashCommandItem): void {
  const { $to } = editor.state.selection
  const onEmptyLine =
    $to.depth === 1 && $to.parent.type.name === 'paragraph' && $to.parent.content.size === 0
  let at = $to.pos
  if (!onEmptyLine) {
    const after = $to.depth > 0 ? $to.after(1) : $to.pos
    editor.commands.insertContentAt(after, { type: 'paragraph' })
    at = after + 1
  }
  // A command acts on the whole selection, so collapse it to the new line first.
  editor.commands.setTextSelection(at)
  command.run({ editor, range: { from: at, to: at } })
}

/**
 * Filters commands by a case-insensitive match against title or aliases. Order is preserved so the
 * menu stays stable as the query narrows. The Image command is dropped when image insertion isn't
 * available (`allowImages: false`) — e.g. the modal field editors, which have no upload affordance —
 * and the Chart command where there are no tables to chart (`allowCharts: false`).
 */
export function filterSlashCommands(
  query: string,
  options?: { allowImages?: boolean; allowCharts?: boolean }
): SlashCommandItem[] {
  const { allowImages = true, allowCharts = true } = options ?? {}
  const available = SLASH_COMMANDS.filter(
    ({ title }) => (allowImages || title !== 'Image') && (allowCharts || title !== 'Chart')
  )
  const q = query.trim().toLowerCase()
  if (!q) return [...available]
  return available.filter(
    (command) =>
      command.title.toLowerCase().includes(q) || command.aliases.some((alias) => alias.includes(q))
  )
}
