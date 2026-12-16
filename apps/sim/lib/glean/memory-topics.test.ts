/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { splitMemoryTopics } from '@/lib/glean/memory-topics'

const split = (content: string) => splitMemoryTopics(content).map(({ name, text }) => [name, text])
const keys = (content: string) => splitMemoryTopics(content).map(({ key }) => key)

describe('splitMemoryTopics', () => {
  it('gives each topic its own lines, and keeps what comes before the first', () => {
    expect(
      split(
        'Good to know.\n**Likes**. You like tea.\nAlso in the evening.\n\n**Work hours**. You start at 8.'
      )
    ).toEqual([
      [null, 'Good to know.'],
      ['Likes', 'You like tea.\nAlso in the evening.'],
      ['Work hours', 'You start at 8.'],
    ])
  })

  it.each([
    ['no topics', 'You like tea.\nYou start at 8.'],
    ['bold text inside a sentence', 'You like **green tea**. Not black.'],
    ['a bold line that is no topic', '**Likes** tea'],
    ['a topic without a name', '** **. You like tea.'],
  ])('never guesses: %s stays one memory', (_, content) => {
    expect(split(content)).toEqual([[null, content]])
    expect(keys(content)).toEqual(['whole'])
  })

  it('takes a topic for the same one however it is written, and joins its text in order', () => {
    const [topic, ...others] = splitMemoryTopics(
      '**Work  Hours**. One.\r\n**Likes**. Tea.\r\n**work hours**. Two.'
    )
    expect(topic).toMatchObject({ name: 'Work  Hours', text: 'One.\nTwo.' })
    expect(others).toHaveLength(1)
    expect(keys('**Café**. A.')).toEqual(keys('**CAFÉ**. B.'))
    expect(keys('**Intro**. A.')).not.toEqual(['intro'])
  })

  it('keeps emoji and other scripts, and a topic without text', () => {
    expect(split('**☕️ 好き**. お茶が好き。\n**Empty**.')).toEqual([
      ['☕️ 好き', 'お茶が好き。'],
      ['Empty', 'Empty'],
    ])
  })

  it('finds nothing in nothing', () => {
    expect(split(' \n ')).toEqual([])
  })
})
