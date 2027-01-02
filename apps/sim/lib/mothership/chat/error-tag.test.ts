/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { buildMothershipErrorTag, lastMothershipErrorTag } from '@/lib/mothership/chat/error-tag'

describe('lastMothershipErrorTag', () => {
  it('opens at the real tag when the display message quotes the opening delimiter', () => {
    const before = 'Partial reply'
    const displayMessage = 'Provider rejected <mothership-error> in the prompt'
    const text = `${before}${buildMothershipErrorTag({ displayMessage })}`

    expect(lastMothershipErrorTag(text)).toEqual({
      start: before.length,
      end: text.length,
      message: displayMessage,
    })
  })
})
