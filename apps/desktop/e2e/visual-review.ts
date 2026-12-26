/**
 * Shared steps of the visual-review specs, which capture Sim's desktop surfaces in light and dark
 * as `visual-<name>.png` for a person to look at. The workflow uploads every `visual-*.png` under
 * `test-results` as `desktop-visual-review-*`; nothing is compared against a baseline.
 */
import type { Locator, Page } from '@playwright/test'
import { type DesktopBridge, expect, test } from './harness'

export const VISUAL_THEMES = ['light', 'dark'] as const
export type VisualTheme = (typeof VISUAL_THEMES)[number]

type FixtureGlobals = DesktopBridge & { setFixtureTheme?: (theme: VisualTheme) => void }

export interface VisualCaptureOptions {
  /** Limits the capture to an element, or to its top `height` pixels. */
  crop?: { locator: Locator; height?: number }
  /**
   * Whether to lay the browser scope's native page where it shows. The shell's screenshot leaves
   * the native page out, so this is on unless Sim draws that area itself (a modal's snapshot, an
   * empty tab) or no browser page is on screen.
   */
  page?: boolean
}

/** Switches a fixture built on Sim's theme provider to `theme` and waits for the root class. */
export async function setVisualTheme(shell: Page, theme: VisualTheme): Promise<void> {
  await shell.evaluate((theme) => (globalThis as FixtureGlobals).setFixtureTheme?.(theme), theme)
  if (theme === 'dark') await expect(shell.locator('html')).toHaveClass(/\bdark\b/)
  else await expect(shell.locator('html')).not.toHaveClass(/\bdark\b/)
}

/** Saves the shell window as `visual-<name>.png`, with the native browser page of `scope` laid in. */
export async function captureVisual(
  shell: Page,
  scope: string,
  name: string,
  { crop, page = true }: VisualCaptureOptions = {}
): Promise<void> {
  // The strip scrolls the selected tab into view with an animation; capture it settled.
  await expect
    .poll(() =>
      shell.evaluate(async () => {
        const left = () =>
          document.querySelector('[role="tab"][aria-selected="true"]')?.getBoundingClientRect().left
        const before = left()
        // The reveal moves the tab every frame until it lands.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return before === left()
      })
    )
    .toBe(true)
  // Tab fills and the loading bar fade out after a switch.
  await shell.waitForTimeout(250)
  await shell.evaluate(
    async ({ scope, page }) => {
      await document.fonts.ready
      if (!page) return
      const frame = await (
        globalThis as DesktopBridge
      ).simDesktop.browserAgent.capturePanelSnapshot(scope)
      const bounds = frame?.viewportBounds
      if (!frame?.dataUrl || !bounds) return
      const image = document.createElement('img')
      image.dataset.visualReviewFrame = ''
      image.src = frame.dataUrl
      Object.assign(image.style, {
        position: 'fixed',
        left: `${bounds.x}px`,
        top: `${bounds.y}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
        pointerEvents: 'none',
        // Over the panel, under Sim's own popovers and their captured page frames.
        zIndex: 'calc(var(--z-dropdown) - 2)',
      })
      document.body.append(image)
      await image.decode()
    },
    { scope, page }
  )
  try {
    const path = test.info().outputPath(`visual-${name}.png`)
    const box = crop ? await crop.locator.boundingBox() : null
    await shell.screenshot(
      box
        ? { path, clip: { ...box, height: Math.min(box.height, crop?.height ?? box.height) } }
        : { path }
    )
  } finally {
    await shell.evaluate(() => {
      for (const image of document.querySelectorAll('img[data-visual-review-frame]')) {
        image.remove()
      }
    })
  }
}

/**
 * Whether `check` came true in time. A runner that cannot reach the state leaves a note on the
 * report instead of failing, and the captures show what it could reach.
 */
export function reached(
  check: Promise<void>,
  note: () => string | Promise<string>
): Promise<boolean> {
  return check.then(
    () => true,
    async () => {
      test.info().annotations.push({ type: 'visual-review', description: await note() })
      return false
    }
  )
}

/**
 * One capture's setup and screenshot. A state that cannot be reached fails the test but leaves the
 * remaining captures to run, so one broken state does not hide every other screen from review.
 */
export async function reviewStep(name: string, body: () => Promise<void>): Promise<void> {
  const error = await test.step(name, body).then(
    () => undefined,
    (cause: unknown) => cause
  )
  expect.soft(error, `${name} could not be captured`).toBeUndefined()
}
