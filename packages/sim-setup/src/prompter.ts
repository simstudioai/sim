import * as clack from '@clack/prompts'
import { SetupError } from './errors'
import { exitWith } from './terminal'
import { isRich, theme } from './theme'

const SPINNER_FRAMES = ['◐', '◓', '◑', '◒']

function guardCancel<T>(value: T | typeof clack.CANCEL_SYMBOL): T {
  if (clack.isCancel(value)) {
    clack.cancel('Setup cancelled.')
    exitWith(130)
  }
  return value
}

export interface SelectOption<T extends string> {
  value: T
  label: string
  hint?: string
}

function formatOptions<T extends string>(options: SelectOption<T>[]) {
  return options.map((option) => {
    if (option.hint === undefined) return { value: option.value, label: option.label }
    return {
      value: option.value,
      label: option.label,
      hint: isRich() ? theme.muted(option.hint) : option.hint,
    }
  })
}

/**
 * Fails fast when no one can answer a prompt: without a terminal on stdin, a
 * prompt waits forever in CI, a pipe, or `ssh` without `-t`.
 */
export function requireTerminal(action: string, hints: string[]): void {
  if (!process.stdin.isTTY) throw new SetupError(`${action} needs an interactive terminal.`, hints)
}

export async function select<T extends string>(params: {
  message: string
  options: SelectOption<T>[]
  initialValue?: T
}): Promise<T> {
  return guardCancel(
    await clack.select({
      message: isRich() ? theme.accent(params.message) : params.message,
      options: formatOptions(params.options) as clack.Option<T>[],
      ...(params.initialValue === undefined ? {} : { initialValue: params.initialValue }),
    })
  )
}

export async function multiselect<T extends string>(params: {
  message: string
  options: SelectOption<T>[]
  initialValues?: T[]
}): Promise<T[]> {
  return guardCancel(
    await clack.multiselect({
      message: isRich() ? theme.accent(params.message) : params.message,
      options: formatOptions(params.options) as clack.Option<T>[],
      ...(params.initialValues === undefined ? {} : { initialValues: params.initialValues }),
      required: false,
    })
  )
}

export async function text(params: {
  message: string
  placeholder?: string
  initialValue?: string
  defaultValue?: string
  validate?: (value: string) => string | undefined
}): Promise<string> {
  return guardCancel(
    await clack.text({
      message: isRich() ? theme.accent(params.message) : params.message,
      ...(params.placeholder === undefined ? {} : { placeholder: params.placeholder }),
      ...(params.initialValue === undefined ? {} : { initialValue: params.initialValue }),
      ...(params.defaultValue === undefined ? {} : { defaultValue: params.defaultValue }),
      ...(params.validate === undefined
        ? {}
        : { validate: (value: string | undefined) => params.validate?.(value ?? '') }),
    })
  )
}

export async function password(params: {
  message: string
  validate?: (value: string) => string | undefined
}): Promise<string> {
  return guardCancel(
    await clack.password({
      message: isRich() ? theme.accent(params.message) : params.message,
      ...(params.validate === undefined
        ? {}
        : { validate: (value: string | undefined) => params.validate?.(value ?? '') }),
    })
  )
}

export async function confirm(params: {
  message: string
  initialValue?: boolean
}): Promise<boolean> {
  return guardCancel(
    await clack.confirm({
      message: isRich() ? theme.accent(params.message) : params.message,
      ...(params.initialValue === undefined ? {} : { initialValue: params.initialValue }),
    })
  )
}

export function spinner() {
  if (!isRich() || !process.stdout.isTTY) return clack.spinner()
  return clack.spinner({
    frames: SPINNER_FRAMES,
    delay: 90,
  })
}

export function note(message: string, title?: string): void {
  clack.note(message, title && isRich() ? theme.heading(title) : title)
}

export const outro = clack.outro
export const log = clack.log
