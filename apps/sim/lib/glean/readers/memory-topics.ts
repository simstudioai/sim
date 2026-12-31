import { sha256Hex } from '@sim/security/hash'

/** Glean keeps everything a person asked it to remember in one entry, a bold topic to a line. */
const TOPIC = /^\*\*([^*]+)\*\*\.(?:\s+(.*))?$/su

export interface MemoryTopic {
  /** Tells the topic from the others of its entry, however its name is written. */
  key: string
  /** As first written; null for text under no topic. */
  name: string | null
  text: string
}

const normalized = (name: string) =>
  name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

/**
 * Splits a saved entry into one memory for each topic. Text before the first topic is a memory of
 * its own, and text that is not written in topics stays whole, so nothing is lost or guessed. Both
 * have the same key, or adding a first topic would make the text before it a new memory.
 */
export function splitMemoryTopics(content: string): MemoryTopic[] {
  const topics = new Map<string, { name: string | null; lines: string[] }>()
  let current = { name: null as string | null, lines: [] as string[] }
  topics.set('text', current)
  for (const line of content.split(/\r?\n/)) {
    const [, name, rest] = TOPIC.exec(line) ?? []
    const known = name === undefined ? '' : normalized(name)
    if (name === undefined || known === '') {
      current.lines.push(line)
      continue
    }
    const key = `topic:${sha256Hex(known)}`
    current = topics.get(key) ?? { name: name.trim(), lines: [] }
    topics.set(key, current)
    if (rest) current.lines.push(rest)
  }
  return [...topics].flatMap(([key, { name, lines }]) => {
    const text = lines.join('\n').trim() || (name ?? '')
    return text === '' ? [] : [{ key, name, text }]
  })
}
