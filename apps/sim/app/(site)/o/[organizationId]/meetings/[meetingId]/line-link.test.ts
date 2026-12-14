import { describe, expect, it } from 'vitest'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { linkedLine } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/line-link'

const PATH = '/o/org-1/meetings/meeting-1'

describe('linkedLine', () => {
  it.each([
    ['a line of this meeting', `${getBaseUrl()}${PATH}?line=412`, 412],
    ['a line of this meeting, by its path', `${PATH}?line=0`, 0],
    ['another site with the same path', `https://example.com${PATH}?line=412`, null],
    ['another meeting', `${getBaseUrl()}/o/org-1/meetings/meeting-2?line=412`, null],
    ['no line', `${getBaseUrl()}${PATH}`, null],
    ['something that is no line', `${getBaseUrl()}${PATH}?line=4e2`, null],
  ])('reads %s', (_name, href, line) => {
    expect(linkedLine(href, PATH)).toBe(line)
  })
})
