/**
 * A count with its noun: `1 member`, `3 members`. Pass the plural form for an irregular noun
 * (`plural(3, 'person', 'people')`).
 */
export function plural(count: number, noun: string, pluralNoun = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : pluralNoun}`
}
