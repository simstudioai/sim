import { LOCALE } from '@/app/(product)/_lib/shared/time'

/**
 * A count with its noun: `1 member`, `3 members`, `1,200 members`. Pass the plural form for an
 * irregular noun (`plural(3, 'person', 'people')`).
 */
export function plural(count: number, noun: string, pluralNoun = `${noun}s`): string {
  return `${count.toLocaleString(LOCALE)} ${count === 1 ? noun : pluralNoun}`
}
