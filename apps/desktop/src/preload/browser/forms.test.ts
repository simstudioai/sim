/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectLoginFields,
  findLoginTarget,
  isFillable,
  loginCaptureFieldsFor,
  readLoginCapture,
} from '@/preload/browser/forms'

beforeEach(() => {
  document.body.innerHTML = ''
  vi.spyOn(HTMLInputElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 20,
    y: 20,
    width: 200,
    height: 32,
    top: 20,
    left: 20,
    right: 220,
    bottom: 52,
    toJSON: () => ({}),
  })
})

function target(markup: string) {
  document.body.innerHTML = markup
  return findLoginTarget(collectLoginFields().fields)
}

function field(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement
}

describe('saved credential target detection', () => {
  it('pairs a standard login within its form', () => {
    const result = target(
      '<form><input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password"></form>'
    )
    expect(result).toEqual({ username: field('user'), password: field('pass') })
  })
  it.each(['new-password', 'section-signup new-password', 'one-time-code'])(
    'never selects %s as a saved password',
    (autocomplete) => {
      expect(
        target(`<form><input type="password" autocomplete="${autocomplete}"></form>`)
      ).toBeNull()
    }
  )
  it('excludes one-time codes from username candidates', () => {
    const result = target(
      '<form><input id="user" name="email"><input id="otp" autocomplete="one-time-code"><input id="pass" type="password"></form>'
    )
    expect(result?.username).toBe(field('user'))
  })
  it.each([
    'hidden',
    'inert',
    'aria-hidden="true"',
    'style="visibility:hidden"',
    'style="display:none"',
    'style="opacity:0"',
  ])('rejects a field inside %s', (attribute) => {
    expect(target(`<div ${attribute}><input type="password"></div>`)).toBeNull()
  })
  it.each(['disabled', 'readonly'])('rejects a %s password', (attribute) => {
    expect(target(`<input type="password" ${attribute}>`)).toBeNull()
  })
  it('rechecks detachment and disabling immediately', () => {
    target('<input id="pass" type="password">')
    const password = field('pass')
    expect(isFillable(password)).toBe(true)
    password.disabled = true
    expect(isFillable(password)).toBe(false)
    password.disabled = false
    password.remove()
    expect(isFillable(password)).toBe(false)
  })
  it('traverses open shadow roots and respects focus within them', () => {
    document.body.innerHTML = '<div id="host"></div>'
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' })
    root.innerHTML =
      '<form><input id="user" autocomplete="username"><input id="pass" type="password"></form>'
    const password = root.querySelector<HTMLInputElement>('#pass')!
    password.focus()
    const collected = collectLoginFields()
    expect(collected.roots).toContain(root)
    expect(findLoginTarget(collected.fields)).toEqual({
      username: root.querySelector('#user'),
      password,
    })
    root.host.setAttribute('inert', '')
    expect(findLoginTarget(collected.fields)).toBeNull()
  })
})

describe('username-first sign-in steps', () => {
  it.each([
    ['a named text field', '<input id="user" name="username">'],
    ['a labelled text field', '<label>Email or phone<input id="user"></label>'],
    ['a placeholder', '<input id="user" placeholder="User ID">'],
  ])('offers %s beside a Next button', (_case, markup) => {
    document.body.innerHTML = `<div><div>${markup}</div><button>Next</button></div>`
    field('user').focus()
    expect(findLoginTarget(collectLoginFields().fields)).toEqual({
      username: field('user'),
      password: null,
    })
  })
  it.each([
    ['an unrelated text field', '<input id="user" name="city"><button>Next</button>'],
    ['an account number', '<input id="user" placeholder="Account number"><button>Next</button>'],
    ['a newsletter signup', '<input id="user" name="email"><button>Subscribe</button>'],
    ['a field with no sign-in action', '<input id="user" name="username"><button>Search</button>'],
  ])('ignores %s', (_case, markup) => {
    document.body.innerHTML = `<form>${markup}</form>`
    field('user').focus()
    expect(findLoginTarget(collectLoginFields().fields)).toBeNull()
  })
})

describe('reading a submitted login', () => {
  function capture(markup: string, values: Record<string, string>) {
    document.body.innerHTML = markup
    for (const [id, value] of Object.entries(values)) field(id).value = value
    const password = document.querySelector<HTMLInputElement>('input[type=password]')
    if (!password) throw new Error('No password field')
    const fields = loginCaptureFieldsFor(password, collectLoginFields().fields)
    return fields ? readLoginCapture(fields) : null
  }

  it('reads the login and survives the form being removed', () => {
    document.body.innerHTML =
      '<form><input id="user" autocomplete="username"><input id="pass" type="password"></form>'
    const fields = loginCaptureFieldsFor(field('pass'), collectLoginFields().fields)
    if (!fields) throw new Error('No capture')
    field('user').value = ' ada@example.com '
    field('pass').value = 'hunter2'
    document.body.innerHTML = ''
    expect(readLoginCapture(fields)).toEqual({ username: 'ada@example.com', password: 'hunter2' })
  })
  it('takes the confirmed new password from a change-password form', () => {
    expect(
      capture(
        '<form><input id="user" name="email"><input id="old" type="password"><input id="new" type="password"><input id="again" type="password"></form>',
        { user: 'ada', old: 'old-secret', new: 'new-secret', again: 'new-secret' }
      )
    ).toEqual({ username: 'ada', password: 'new-secret' })
  })
  it('refuses a form whose passwords disagree', () => {
    expect(
      capture('<form><input id="a" type="password"><input id="b" type="password"></form>', {
        a: 'one',
        b: 'two',
      })
    ).toBeNull()
  })
  it('never captures a one-time code', () => {
    document.body.innerHTML = '<input id="otp" type="password" autocomplete="one-time-code">'
    expect(loginCaptureFieldsFor(field('otp'), collectLoginFields().fields)).toBeNull()
  })
})
