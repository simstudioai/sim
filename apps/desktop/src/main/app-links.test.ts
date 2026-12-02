import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

const { mockShowShellDialog } = vi.hoisted(() => ({
  mockShowShellDialog: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
}))
vi.mock('@/main/dialogs', () => ({ showShellDialog: mockShowShellDialog }))

import type { WebContents } from 'electron'
import { app, shell } from 'electron'
import { openAppLinkWithConsent } from '@/main/app-links'

const contents = {} as WebContents
const getApplicationNameForProtocol = vi.fn((_url: string) => 'Zoom')

describe('openAppLinkWithConsent', () => {
  beforeEach(() => {
    Object.assign(app, { getApplicationNameForProtocol })
    getApplicationNameForProtocol.mockReturnValue('Zoom')
    mockShowShellDialog.mockClear()
    mockShowShellDialog.mockResolvedValue({ response: 0, checkboxChecked: false })
    vi.mocked(shell.openExternal).mockClear()
  })

  it('opens the parser-rebuilt link once the user confirms the named app', async () => {
    await expect(openAppLinkWithConsent('ZoomMtg://zoom.us/join?confno=1', contents)).resolves.toBe(
      true
    )
    expect(mockShowShellDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Open Zoom?' })
    )
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith('zoommtg://zoom.us/join?confno=1')
  })

  it('shows the app name without control or bidi-override characters', async () => {
    getApplicationNameForProtocol.mockReturnValue('Zoom\u202e\nexe.')
    await openAppLinkWithConsent('zoommtg://zoom.us/join', contents)
    expect(mockShowShellDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Open Zoom exe.?' })
    )
  })

  it('opens nothing when the user cancels', async () => {
    mockShowShellDialog.mockResolvedValue({ response: 1, checkboxChecked: false })
    await expect(openAppLinkWithConsent('tel:+15555550100', contents)).resolves.toBe(false)
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('makes Cancel the default, so pressing Enter on a page-triggered prompt opens nothing', async () => {
    await openAppLinkWithConsent('zoommtg://zoom.us/join', contents)
    expect(mockShowShellDialog).toHaveBeenCalledWith(
      expect.objectContaining({ buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1 })
    )
  })

  it('never prompts for a denied scheme or one no app handles', async () => {
    await expect(openAppLinkWithConsent('file:///etc/passwd', contents)).resolves.toBe(false)
    getApplicationNameForProtocol.mockReturnValue('')
    await expect(openAppLinkWithConsent('unknownapp://x', contents)).resolves.toBe(false)
    expect(mockShowShellDialog).not.toHaveBeenCalled()
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('refuses a second request while a prompt is on screen', async () => {
    let answer: (value: { response: number; checkboxChecked: boolean }) => void = () => {}
    mockShowShellDialog.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    const first = openAppLinkWithConsent('zoommtg://zoom.us/join', contents)
    await expect(openAppLinkWithConsent('zoommtg://zoom.us/join', contents)).resolves.toBe(false)
    answer({ response: 0, checkboxChecked: false })
    await expect(first).resolves.toBe(true)
    expect(mockShowShellDialog).toHaveBeenCalledTimes(1)
    expect(shell.openExternal).toHaveBeenCalledTimes(1)
  })
})
