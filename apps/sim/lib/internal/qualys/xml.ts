import { Parser } from 'htmlparser2'
import { QualysOperationError } from '@/lib/internal/qualys/errors'

/**
 * One XML element of a Qualys response, reduced to what the normalizers read. Names are
 * upper-cased because Qualys samples print the same element in both cases (`<host>` and `<HOST>`).
 */
export interface QualysXmlElement {
  name: string
  attributes: Readonly<Record<string, string>>
  children: QualysXmlElement[]
  text: string
}

/**
 * Parses a Qualys `/api/` XML response into a light element tree. The SAX parser never fetches or
 * expands a DTD and decodes only the predefined and numeric entities, so a hostile document
 * cannot pull in external content or grow by entity expansion; the caller bounds the input size.
 * The keep-alive comments long responses carry are skipped, and CDATA is read as text.
 */
export function parseQualysXml(xml: string): QualysXmlElement {
  const root: QualysXmlElement = { name: '#document', attributes: {}, children: [], text: '' }
  const stack: QualysXmlElement[] = [root]
  const textParts: string[][] = [[]]
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        const element: QualysXmlElement = {
          name: name.toUpperCase(),
          attributes,
          children: [],
          text: '',
        }
        stack[stack.length - 1]?.children.push(element)
        stack.push(element)
        textParts.push([])
      },
      ontext(text) {
        textParts[textParts.length - 1]?.push(text)
      },
      onclosetag() {
        if (stack.length <= 1) return
        const element = stack.pop()
        const parts = textParts.pop()
        if (element && parts) element.text = parts.join('').trim()
      },
    },
    { xmlMode: true, recognizeCDATA: true }
  )
  parser.write(xml)
  parser.end()
  const documentElement = root.children[0]
  if (!documentElement) {
    throw new QualysOperationError(502, 'Qualys returned a response that is not XML')
  }
  return documentElement
}

/** The direct children of `parent` named `name` (upper-case). */
export function xmlChildren(
  parent: QualysXmlElement | undefined,
  name: string
): QualysXmlElement[] {
  return parent ? parent.children.filter((child) => child.name === name) : []
}

/** The first direct child of `parent` named `name` (upper-case). */
export function xmlChild(
  parent: QualysXmlElement | undefined,
  name: string
): QualysXmlElement | undefined {
  return parent?.children.find((child) => child.name === name)
}

/** The element reached by following `path` of child names from `parent`. */
export function xmlPath(
  parent: QualysXmlElement | undefined,
  ...path: string[]
): QualysXmlElement | undefined {
  let current = parent
  for (const name of path) current = xmlChild(current, name)
  return current
}

/** The text of the child named `name`, or `null` when it is absent or empty. */
export function xmlText(parent: QualysXmlElement | undefined, name: string): string | null {
  const text = xmlChild(parent, name)?.text
  return text ? text : null
}

/** The integer text of the child named `name`, or `null` when it is absent or not a number. */
export function xmlNumber(parent: QualysXmlElement | undefined, name: string): number | null {
  const text = xmlText(parent, name)
  if (text === null) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}
