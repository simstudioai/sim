import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import type { BrowserPagePrompt, BrowserPagePromptResponse } from '@sim/browser-protocol'
import type {
  AuthenticationResponseDetails,
  AuthInfo,
  Certificate,
  Session,
  WebContents,
  WebFrameMain,
} from 'electron'
import { app, shell, webContents as electronWebContents } from 'electron'
import {
  appLaunchNoticeForContents,
  handleBrowserLogin,
  handleSelectClientCertificate,
  handleSelectPasskeyAccount,
  httpAuthChallenge,
  noteMainFrameNavigation,
  pagePromptForContents,
  requestExternalLaunch,
  resetPagePromptDecisions,
  respondToPagePrompt,
  setPagePromptHost,
} from '@/main/browser-agent/page-prompts'
import { registerAgentWebContents } from '@/main/browser-agent/registry'

const PAGE = 'https://meet.example'
const APP_ORIGIN = 'https://sim.example'

interface Context {
  promptsEnabled: boolean
  onScreen: boolean
  userActivated: boolean
  agentActedLast: boolean
  agentDrives: boolean
}

let context: Context

function agentContents(session: Session = {} as Session): WebContents {
  const contents = {
    isDestroyed: () => false,
    getURL: () => `${PAGE}/j/1`,
    mainFrame: { frameTreeNodeId: 1 },
    session,
  } as WebContents
  registerAgentWebContents(contents)
  return contents
}

function shownPrompt(contents: WebContents): BrowserPagePrompt {
  const prompt = pagePromptForContents(contents)
  if (!prompt) throw new Error('No prompt shown')
  return prompt
}

function answer(contents: WebContents, response: BrowserPagePromptResponse, scopeId = 'chat') {
  respondToPagePrompt(scopeId, {
    action: 'respond-prompt',
    requestId: shownPrompt(contents).requestId,
    response,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  context = {
    promptsEnabled: true,
    onScreen: true,
    userActivated: false,
    agentActedLast: false,
    agentDrives: false,
  }
  setPagePromptHost({
    tabContext: () => ({ scopeId: 'chat', ...context }),
    publish: () => {},
    focus: () => {},
    noticeForAgent: () => {},
  })
})

afterEach(() => {
  setPagePromptHost(null)
  resetPagePromptDecisions()
  vi.useRealTimers()
})

describe('httpAuthChallenge', () => {
  const url = 'https://intranet.example:8443/reports'
  const page = { url, isRequestForNavigation: true }
  const server = { isProxy: false, host: 'intranet.example', port: 8443 }

  it("asks about the tab's own top-level navigation, challenged by the host it requested", () => {
    expect(httpAuthChallenge(page, server, url)).toEqual({
      origin: 'https://intranet.example:8443',
      proxy: false,
      insecure: false,
    })
    expect(
      httpAuthChallenge(
        { url: 'http://router.local/', isRequestForNavigation: true },
        { isProxy: false, host: 'router.local', port: 80 },
        'http://router.local/'
      )
    ).toMatchObject({ insecure: true })
  })

  it('cancels frame, subresource, and cross-origin challenges', () => {
    expect(httpAuthChallenge(page, server, 'https://intranet.example:8443/')).toBeNull()
    expect(httpAuthChallenge(page, server, undefined)).toBeNull()
    expect(httpAuthChallenge({ ...page, isRequestForNavigation: false }, server, url)).toBeNull()
    expect(httpAuthChallenge(page, { ...server, host: 'evil.example' }, url)).toBeNull()
    expect(httpAuthChallenge(page, { ...server, port: 443 }, url)).toBeNull()
  })

  it('asks about a proxy for any request', () => {
    expect(
      httpAuthChallenge(
        { url: 'https://example.com/pixel.png', isRequestForNavigation: false },
        { isProxy: true, host: 'proxy.corp', port: 3128 },
        undefined
      )
    ).toEqual({ origin: 'proxy.corp:3128', proxy: true, insecure: false })
  })
})

describe('HTTP sign-in', () => {
  const url = 'https://intranet.example/'
  const login = (contents: WebContents, firstAuthAttempt = true) => {
    const callback = vi.fn()
    handleBrowserLogin(
      { preventDefault: () => {} },
      contents,
      { url, isRequestForNavigation: true, firstAuthAttempt } as AuthenticationResponseDetails,
      {
        isProxy: false,
        scheme: 'basic',
        host: 'intranet.example',
        port: 443,
        realm: '',
      } as AuthInfo,
      callback
    )
    return callback
  }

  it('stops asking a page that keeps reloading into the same challenge', () => {
    const contents = agentContents()
    for (let attempt = 0; attempt < 3; attempt++) {
      noteMainFrameNavigation(contents, url)
      const callback = login(contents)
      expect(pagePromptForContents(contents)).toMatchObject({ kind: 'http-auth' })
      answer(contents, { allowed: false })
      expect(callback).toHaveBeenCalledExactlyOnceWith()
    }
    noteMainFrameNavigation(contents, url)
    expect(login(contents)).toHaveBeenCalledExactlyOnceWith()
    expect(pagePromptForContents(contents)).toBeUndefined()

    vi.advanceTimersByTime(60_000)
    login(contents)
    expect(pagePromptForContents(contents)).toMatchObject({ kind: 'http-auth' })
  })

  it('passes on only the credentials of an accepted answer', () => {
    const contents = agentContents()
    noteMainFrameNavigation(contents, url)
    const callback = login(contents)
    answer(contents, { allowed: true, kind: 'http-auth', username: 'ada', password: 'pw' })
    expect(callback).toHaveBeenCalledExactlyOnceWith('ada', 'pw')
  })

  it('cancels instead of leaving the page waiting when an accepted answer is malformed', () => {
    const contents = agentContents()
    noteMainFrameNavigation(contents, url)
    const callback = login(contents)
    // double-cast-allowed: an IPC payload is untyped; this is a renderer's malformed answer
    answer(contents, { allowed: true, kind: 'http-auth' } as unknown as BrowserPagePromptResponse)
    expect(callback).toHaveBeenCalledExactlyOnceWith()
    expect(pagePromptForContents(contents)).toBeUndefined()
  })
})

describe('client certificates', () => {
  const certificate = (fingerprint: string, subjectName: string) =>
    ({ fingerprint, subjectName, issuerName: 'Corp CA', validExpiry: 2_000_000_000 }) as Certificate
  const first = certificate('sha256/first', 'Personal')
  const work = certificate('sha256/work', 'Work badge')

  // Electron passes the TLS server's host:port, never a URL.
  function request(
    contents: WebContents | null,
    list: Certificate[],
    hostAndPort = 'mtls.corp:443',
    appOrigin = APP_ORIGIN
  ) {
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    handleSelectClientCertificate(() => appOrigin, event, contents, hostAndPort, list, callback)
    return { event, callback }
  }

  it("keeps Electron's default only for the Sim server outside browser tabs", () => {
    const windowContents = { isDestroyed: () => false } as WebContents
    const simServer = request(windowContents, [first], 'sim.example:443')
    expect(simServer.event.preventDefault).not.toHaveBeenCalled()
    expect(simServer.callback).not.toHaveBeenCalled()

    const mcpSignIn = request(windowContents, [first], 'idp.example:443')
    expect(mcpSignIn.event.preventDefault).toHaveBeenCalled()
    expect(mcpSignIn.callback).toHaveBeenCalledExactlyOnceWith()
    expect(request(null, [first]).callback).toHaveBeenCalledExactlyOnceWith()
  })

  it('sends no certificate for the host of a Sim server served over plain http', () => {
    const { event, callback } = request(
      { isDestroyed: () => false } as WebContents,
      [first],
      'sim.example:443',
      'http://sim.example'
    )
    expect(event.preventDefault).toHaveBeenCalled()
    expect(callback).toHaveBeenCalledExactlyOnceWith()
  })

  it('sends no certificate when there is none, or no renderer to ask', () => {
    const contents = agentContents()
    const empty = request(contents, [])
    expect(empty.event.preventDefault).toHaveBeenCalled()
    expect(empty.callback).toHaveBeenCalledExactlyOnceWith()

    context.promptsEnabled = false
    expect(request(contents, [first, work]).callback).toHaveBeenCalledExactlyOnceWith()
  })

  it('sends only the picked certificate, remembers it per host, and forgets it on reset', () => {
    const session = {} as Session
    const contents = agentContents(session)
    const { callback } = request(contents, [first, work])
    expect(shownPrompt(contents)).toMatchObject({ kind: 'client-certificate', host: 'mtls.corp' })
    answer(contents, { allowed: true, kind: 'client-certificate', choiceId: 'sha256/work' })
    expect(callback).toHaveBeenCalledExactlyOnceWith(work)

    expect(request(agentContents(session), [first, work]).callback).toHaveBeenCalledWith(work)
    expect(
      request(agentContents(session), [first, work], 'other.corp:443').callback
    ).not.toHaveBeenCalled()

    const otherSession = {} as Session
    const otherContents = agentContents(otherSession)
    request(otherContents, [first])
    answer(otherContents, { allowed: true, kind: 'client-certificate', choiceId: 'sha256/first' })

    resetPagePromptDecisions(session)
    expect(request(agentContents(session), [first, work]).callback).not.toHaveBeenCalled()
    expect(request(agentContents(otherSession), [first]).callback).toHaveBeenCalledWith(first)

    resetPagePromptDecisions()
    expect(request(agentContents(otherSession), [first]).callback).not.toHaveBeenCalled()
  })

  it("remembers Don't send, but not a closed picker or a prompt nobody answered", () => {
    const declined = agentContents()
    const refused = request(declined, [first])
    answer(declined, { allowed: false, remember: true })
    expect(refused.callback).toHaveBeenCalledExactlyOnceWith()
    expect(request(agentContents(declined.session), [first]).callback).toHaveBeenCalledWith()

    const closed = agentContents()
    const dismissed = request(closed, [first])
    answer(closed, { allowed: false })
    expect(dismissed.callback).toHaveBeenCalledExactlyOnceWith()
    expect(request(agentContents(closed.session), [first]).callback).not.toHaveBeenCalled()

    const ignored = agentContents()
    const unanswered = request(ignored, [first])
    vi.advanceTimersByTime(120_000)
    expect(unanswered.callback).toHaveBeenCalledExactlyOnceWith()
    expect(request(agentContents(ignored.session), [first]).callback).not.toHaveBeenCalled()
  })

  it('sends nothing for an unknown choice, an off-screen answer, or another chat', () => {
    const forged = agentContents()
    const unknown = request(forged, [first])
    answer(forged, { allowed: true, kind: 'client-certificate', choiceId: 'sha256/forged' })
    expect(unknown.callback).toHaveBeenCalledExactlyOnceWith()

    const elsewhere = agentContents()
    const otherChat = request(elsewhere, [first])
    answer(elsewhere, { allowed: true, kind: 'client-certificate', choiceId: 'sha256/first' }, 'x')
    expect(otherChat.callback).not.toHaveBeenCalled()

    context.onScreen = false
    const hidden = agentContents()
    const offScreen = request(hidden, [first])
    answer(hidden, { allowed: true, kind: 'client-certificate', choiceId: 'sha256/first' })
    expect(offScreen.callback).toHaveBeenCalledExactlyOnceWith()
  })
})

describe('app links', () => {
  const topFrame = (origin = PAGE) => ({ parent: null, frameTreeNodeId: 1, origin }) as WebFrameMain

  beforeEach(() => {
    app.getApplicationNameForProtocol = vi.fn(() => 'Zoom')
    vi.mocked(shell.openExternal).mockClear()
    context.userActivated = true
  })

  it('refuses a launch a frame initiated, even one targeting the top document', () => {
    const contents = agentContents()
    const frame = {
      parent: topFrame(),
      frameTreeNodeId: 2,
      origin: 'https://ads.example',
    } as WebFrameMain
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join', frame)
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join', topFrame('https://ads.example'))
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join', null)
    expect(pagePromptForContents(contents)).toBeUndefined()
    expect(appLaunchNoticeForContents(contents)).toBeUndefined()
  })

  it('asks after the top document is clicked, and otherwise only offers passively', () => {
    const clicked = agentContents()
    requestExternalLaunch(clicked, 'zoommtg://zoom.us/join', topFrame())
    expect(pagePromptForContents(clicked)).toMatchObject({ kind: 'external-app', appName: 'Zoom' })

    context.userActivated = false
    const unclicked = agentContents()
    requestExternalLaunch(unclicked, 'zoommtg://zoom.us/join', topFrame())
    expect(pagePromptForContents(unclicked)).toBeUndefined()
    expect(appLaunchNoticeForContents(unclicked)).toMatchObject({ origin: PAGE, appName: 'Zoom' })
  })

  it('opens nothing, not even a clicked mail link, without a renderer that shows prompts', async () => {
    context.promptsEnabled = false
    requestExternalLaunch(agentContents(), 'mailto:ada@example.com', topFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('opens only the first link while its prompt is pending', async () => {
    const contents = agentContents()
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join?id=1', topFrame())
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join?id=2', topFrame())
    expect(appLaunchNoticeForContents(contents)).toBeUndefined()
    answer(contents, { allowed: true, kind: 'external-app', alwaysAllow: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith('zoommtg://zoom.us/join?id=1')
  })

  it('forgets "Always allow" on reset', async () => {
    const contents = agentContents()
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join?id=1', topFrame())
    answer(contents, { allowed: true, kind: 'external-app', alwaysAllow: true })
    resetPagePromptDecisions()
    vi.advanceTimersByTime(20_000)
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join?id=2', topFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(pagePromptForContents(contents)).toMatchObject({ kind: 'external-app' })
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith('zoommtg://zoom.us/join?id=1')
  })
})

describe('accepting an answer', () => {
  const topFrame = { parent: null, frameTreeNodeId: 1, origin: PAGE } as WebFrameMain

  /** What a renderer could send over IPC without `allowed: true`, which the gesture gate keys on. */
  function withoutAllowed(response: Record<string, unknown>): BrowserPagePromptResponse {
    // double-cast-allowed: an IPC payload is untyped; this is the shape a hostile renderer could send
    return response as unknown as BrowserPagePromptResponse
  }

  it.each([
    [
      'client-certificate',
      { kind: 'client-certificate', choiceId: 'sha256/first' },
      (contents: WebContents, callback: () => void) =>
        handleSelectClientCertificate(
          () => APP_ORIGIN,
          { preventDefault: () => {} },
          contents,
          'mtls.corp:443',
          [{ fingerprint: 'sha256/first', subjectName: 'Personal' } as Certificate],
          callback
        ),
    ],
    [
      'passkey-account',
      { kind: 'passkey-account', choiceId: 'credential-1' },
      (contents: WebContents, callback: () => void) => {
        vi.mocked(electronWebContents.fromFrame).mockReturnValue(contents)
        handleSelectPasskeyAccount(
          {},
          {
            relyingPartyId: 'meet.example',
            accounts: [{ credentialId: 'credential-1', name: 'ada', userHandle: 'u1' }],
            frame: topFrame,
          },
          callback
        )
      },
    ],
    [
      'http-auth',
      { kind: 'http-auth', username: 'ada', password: 'pw' },
      (contents: WebContents, callback: () => void) => {
        noteMainFrameNavigation(contents, 'https://intranet.example/')
        handleBrowserLogin(
          { preventDefault: () => {} },
          contents,
          {
            url: 'https://intranet.example/',
            isRequestForNavigation: true,
            firstAuthAttempt: true,
          } as AuthenticationResponseDetails,
          { isProxy: false, scheme: 'basic', host: 'intranet.example', port: 443 } as AuthInfo,
          callback
        )
      },
    ],
  ])('sends nothing for a %s answer without allowed: true', (_kind, response, ask) => {
    const contents = agentContents()
    const callback = vi.fn()
    ask(contents, callback)
    answer(contents, withoutAllowed(response))
    expect(callback).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    ['an app prompt', { kind: 'external-app', alwaysAllow: true }, 'prompt'],
    ['an app notice', { kind: 'app-launch-notice' }, 'notice'],
  ])('opens nothing for %s answer without allowed: true', async (_label, response, slot) => {
    app.getApplicationNameForProtocol = vi.fn(() => 'Zoom')
    vi.mocked(shell.openExternal).mockClear()
    context.userActivated = slot === 'prompt'
    const contents = agentContents()
    requestExternalLaunch(contents, 'zoommtg://zoom.us/join', topFrame)
    const requestId =
      slot === 'prompt'
        ? shownPrompt(contents).requestId
        : appLaunchNoticeForContents(contents)?.requestId
    respondToPagePrompt('chat', {
      action: 'respond-prompt',
      requestId,
      response: withoutAllowed(response),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(shell.openExternal).not.toHaveBeenCalled()
  })
})
