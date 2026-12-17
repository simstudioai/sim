import type { PlaceholderEntry } from '@/lib/pptx-renderer/model/layout'
import type { PlaceholderInfo } from '@/lib/pptx-renderer/model/nodes/base-node'
import type { SafeXmlNode } from '@/lib/pptx-renderer/parser/xml-parser'

type PlaceholderCategory = 'title' | 'body' | 'other'

const NON_VISUAL_PROPERTIES = [
  'nvSpPr',
  'nvPicPr',
  'nvGrpSpPr',
  'nvGraphicFramePr',
  'nvCxnSpPr',
] as const

/** The type and number of a placeholder node of a layout or master. */
function getPlaceholderInfo(node: SafeXmlNode): PlaceholderInfo | undefined {
  for (const name of NON_VISUAL_PROPERTIES) {
    const ph = node.child(name).child('nvPr').child('ph')
    if (ph.exists()) return { type: ph.attr('type'), idx: ph.numAttr('idx') }
  }
  return undefined
}

/**
 * Which of the master's text styles a placeholder uses. One that names no type is an `obj`
 * placeholder: the content box of PowerPoint's standard layouts.
 */
export function getPlaceholderCategory(
  placeholder: PlaceholderInfo | undefined
): PlaceholderCategory {
  if (!placeholder) return 'other'
  const type = placeholder.type ?? 'obj'
  if (type === 'title' || type === 'ctrTitle') return 'title'
  if (type === 'body' || type === 'subTitle' || type === 'obj') return 'body'
  return 'other'
}

/** The type a master gives the placeholder that this one inherits from. */
function getMasterType(placeholder: PlaceholderInfo): string {
  const { type } = placeholder
  return type === 'dt' || type === 'ftr' || type === 'sldNum'
    ? type
    : getPlaceholderCategory(placeholder)
}

/**
 * The layout placeholder a slide's one inherits from: the one with its number that holds the same
 * kind of content, or else the first of its type.
 */
export function findLayoutPlaceholder(
  placeholders: PlaceholderEntry[],
  placeholder: PlaceholderInfo
): PlaceholderEntry | undefined {
  const { type, idx } = placeholder
  const masterType = getMasterType(placeholder)
  const find = (matches: (info: PlaceholderInfo) => boolean) =>
    placeholders.find(({ node }) => {
      const info = getPlaceholderInfo(node)
      return info !== undefined && matches(info)
    })
  return (
    (idx !== undefined
      ? find((info) => info.idx === idx && getMasterType(info) === masterType)
      : undefined) ??
    (type !== undefined
      ? find((info) => info.type === type)
      : find((info) => idx !== undefined && info.idx === idx))
  )
}

/**
 * The master placeholder a slide's one inherits from. A master numbers its few placeholders on its
 * own, so they match by what they hold: its date can have the number of a slide's second content box.
 */
export function findMasterPlaceholder(
  placeholders: SafeXmlNode[],
  placeholder: PlaceholderInfo
): SafeXmlNode | undefined {
  const masterType = getMasterType(placeholder)
  return placeholders.find((node) => {
    const info = getPlaceholderInfo(node)
    return info !== undefined && getMasterType(info) === masterType
  })
}
