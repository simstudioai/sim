/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Button } from '../button/button'

let root: Root
let container: HTMLDivElement

const bubbleText = () => document.querySelector('[data-native-surface-overlay]')?.textContent

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <Button size='icon' aria-label='Archive'>
        A
      </Button>
    )
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('control tooltip', () => {
  it('shows on the first hover, though its bubble mounts only on that hover', () => {
    const button = container.querySelector('button') as HTMLButtonElement
    expect(bubbleText()).toBeUndefined()

    act(() => {
      button.dispatchEvent(
        new MouseEvent('pointerover', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    expect(bubbleText()).toBe('Archive')

    act(() => {
      button.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }))
    })
    expect(bubbleText()).toBeUndefined()
  })

  it('holds back a control that appears under the pointer that just pressed elsewhere', () => {
    const button = container.querySelector('button') as HTMLButtonElement
    act(() => {
      document.body.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 })
      )
    })
    act(() => {
      button.dispatchEvent(
        new MouseEvent('pointerover', { bubbles: true, clientX: 50, clientY: 50 })
      )
    })
    expect(bubbleText()).toBeUndefined()

    act(() => {
      button.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }))
      button.dispatchEvent(
        new MouseEvent('pointerover', { bubbles: true, clientX: 10, clientY: 10 })
      )
    })
    expect(bubbleText()).toBe('Archive')
  })
})
