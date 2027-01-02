import { describe, expect, it } from 'vitest'
import { findRetiredStyles } from './check-source-text'

describe('retired font weights', () => {
  const FILE = 'packages/workflow-renderer/src/workflow-type.tsx'

  it('flags the stock weights off the three steps, behind variants too', () => {
    const source = [
      "const a = cn('text-micro font-bold', 'md:font-light')",
      "const b = '[&_strong]:font-extrabold font-black font-thin font-extralight'",
    ].join('\n')
    expect(findRetiredStyles(FILE, source).map((offender) => offender.split(' ')[0])).toEqual([
      `${FILE}:1`,
      `${FILE}:1`,
      `${FILE}:2`,
      `${FILE}:2`,
      `${FILE}:2`,
      `${FILE}:2`,
    ])
  })

  it('leaves the three steps, look-alikes and react-email templates alone', () => {
    const source =
      "const a = 'font-normal font-medium font-semibold font-mono font-bolder my-font-bold font-light-x'"
    expect(findRetiredStyles(FILE, source)).toEqual([])
    const email = "import { Text } from '@react-email/components'\nconst a = 'font-bold'"
    expect(findRetiredStyles('apps/sim/components/emails/welcome.tsx', email)).toEqual([])
  })
})
