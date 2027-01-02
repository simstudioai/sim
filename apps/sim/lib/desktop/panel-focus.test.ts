/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { trackPanelFocus } from '@/lib/desktop/panel-focus'

describe('trackPanelFocus', () => {
  it('follows interaction and releases focus outside the panel or on cleanup', () => {
    const panel = document.createElement('div')
    const panelButton = document.createElement('button')
    const outsideButton = document.createElement('button')
    panel.appendChild(panelButton)
    document.body.append(panel, outsideButton)
    const reportFocus = vi.fn()

    const cleanup = trackPanelFocus(panel, reportFocus)
    // Appearing is not a claim: the agent opens these panels on the user's
    // behalf, so a Cmd-W aimed at the chat must not reach a panel they have
    // not touched.
    expect(reportFocus).not.toHaveBeenCalled()

    panelButton.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(reportFocus).toHaveBeenLastCalledWith(true, false)

    outsideButton.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(reportFocus).toHaveBeenLastCalledWith(false, false)

    panelButton.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(reportFocus).toHaveBeenLastCalledWith(true, false)

    cleanup()
    expect(reportFocus).toHaveBeenLastCalledWith(false, false)
    reportFocus.mockClear()
    panelButton.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(reportFocus).not.toHaveBeenCalled()

    panel.remove()
    outsideButton.remove()
  })

  it('reclaims a focused panel after its window loses and regains focus', () => {
    const panel = document.createElement('div')
    const terminalInput = document.createElement('textarea')
    const panelButton = document.createElement('button')
    panel.append(terminalInput, panelButton)
    document.body.append(panel)
    const reportFocus = vi.fn()

    const cleanup = trackPanelFocus(panel, reportFocus, (target) => target === terminalInput)
    terminalInput.focus()
    expect(document.activeElement).toBe(terminalInput)
    expect(reportFocus).toHaveBeenLastCalledWith(true, true)

    window.dispatchEvent(new Event('blur'))
    expect(document.activeElement).toBe(terminalInput)
    expect(reportFocus).toHaveBeenLastCalledWith(false, false)

    window.dispatchEvent(new Event('focus'))
    expect(reportFocus).toHaveBeenLastCalledWith(true, true)

    // The panel's chrome keeps the panel's claim, but not the shell's keyboard.
    panelButton.focus()
    expect(reportFocus.mock.calls).toEqual([
      [true, true],
      [false, false],
      [true, true],
      [true, false],
    ])

    cleanup()
    panel.remove()
  })

  it('keeps the shell keyboard claim when its focused screen is clicked', () => {
    const panel = document.createElement('div')
    const terminalInput = document.createElement('textarea')
    const terminalScreen = document.createElement('div')
    panel.append(terminalInput, terminalScreen)
    document.body.append(panel)
    const reportFocus = vi.fn()

    const cleanup = trackPanelFocus(panel, reportFocus, (target) => target === terminalInput)
    terminalInput.focus()
    expect(reportFocus).toHaveBeenLastCalledWith(true, true)

    // The shell already has focus, so the press moves none and no focusin follows.
    terminalScreen.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(reportFocus).toHaveBeenLastCalledWith(true, true)

    // A press on chrome that takes no focus leaves the shell for nowhere.
    terminalInput.blur()
    expect(reportFocus).toHaveBeenLastCalledWith(true, false)

    cleanup()
    panel.remove()
  })
})
