import { expect, type Locator } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

function paint(control: Locator) {
  return control.evaluate((element) => {
    const mark = element.querySelector<SVGGraphicsElement>(
      'svg :is(path, rect, circle, line, polyline, polygon)'
    )
    const matrix = mark?.getScreenCTM()
    if (!mark || !matrix) throw new Error('Missing visible interface glyph')
    const css = getComputedStyle(mark)
    const scale = css.vectorEffect === 'non-scaling-stroke' ? 1 : Math.hypot(matrix.a, matrix.b)
    const brush = document.createElement('canvas').getContext('2d')
    if (!brush) throw new Error('Cannot measure glyph ink')
    const normalized = (value: string) => {
      brush.fillStyle = value
      return brush.fillStyle
    }
    const iconInk = css.getPropertyValue('--color-icon').trim()
    if (!iconInk) throw new Error('The registry icon ink is not defined here')
    return {
      iconInk: normalized(css.stroke) === normalized(iconInk),
      stroke: css.stroke,
      width: Number.parseFloat(css.strokeWidth) * scale,
      surface: getComputedStyle(element).backgroundColor,
    }
  })
}

test('quiet actions and menu rows share one icon ink and stroke, and hover fills only the surface', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const theme of ['light', 'dark']) {
    await page.goto(fixtureUrl(`/home?state=full&theme=${theme}`))
    const sort = page.getByRole('button', { name: 'Sort workspaces' })
    await page.mouse.move(0, 0)
    const quiet = await paint(sort)
    await sort.hover()
    const hovered = await paint(sort)
    expect(hovered.surface).not.toBe(quiet.surface)
    expect(hovered.stroke).toBe(quiet.stroke)
    await page.getByRole('button', { name: 'Help', exact: true }).click()
    const docs = page.getByRole('menuitem', { name: 'Documentation' })
    const row = await paint(docs)
    expect(row.stroke).toBe(quiet.stroke)
    // Every interface icon takes the one icon ink, a step lighter than muted text (L293), and a menu
    // row is a default button (L295): its hover fills the row and leaves the icon's ink as it was.
    expect(quiet.iconInk).toBe(true)
    expect(row.iconInk).toBe(true)
    await docs.hover()
    const active = await paint(docs)
    expect(active.stroke).toBe(row.stroke)
    expect(active.surface).not.toBe(row.surface)
    expect(active.surface).toBe(hovered.surface)
    for (const mark of [hovered, row, active]) expect(mark.width).toBeCloseTo(quiet.width)
    await docs.press('ArrowUp')
    const keyboard = await paint(page.getByRole('menuitem', { name: 'Download apps' }))
    expect(keyboard).toEqual(active)
    await page.keyboard.press('Escape')
  }
})
