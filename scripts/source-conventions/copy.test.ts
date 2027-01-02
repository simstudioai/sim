import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

describe('ascii-ellipsis', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags three dots that trail copy, in strings, templates and JSX text', () => {
    const source = [
      "const label = 'Loading...'",
      `const title = \`Saving \${name}...\``,
      `const clipped = \`...\${tail}\``,
      'const el = <span>Uploading...</span>',
      "const more = count > 20 ? ',...' : ''",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ascii-ellipsis')).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves spread and rest syntax and code-sample placeholders alone', () => {
    const source = [
      "const sample = 'const all = [...items, ...rest]'",
      `const json = '{ "url": "https://...", "key": "..." }'`,
      "const body = 'async function(params) {...}'",
      "const token = 'xoxb-...'",
      "const cert = '-----BEGIN-----\\n...\\n-----END-----'",
      "const done = 'Saved…'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ascii-ellipsis')).toEqual([])
  })

  it('covers UI modules, emcn and the shells: not app/api, lib, ee server folders or tests', () => {
    const copy = "const label = 'Loading...'"
    expect(hits('apps/sim/app/api/files/route.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/lib/files/upload.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/app/workspace/files.test.tsx', copy, 'ascii-ellipsis')).toEqual([])
    expect(
      hits('apps/sim/ee/data-drains/lib/destinations/bigquery.ts', copy, 'ascii-ellipsis')
    ).toEqual([])
    expect(hits('apps/sim/ee/sim-search/application/search.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/ee/sso/components/form.tsx', copy, 'ascii-ellipsis')).toHaveLength(1)
    expect(hits('apps/sim/components/ui/field.tsx', copy, 'ascii-ellipsis')).toHaveLength(1)
    expect(
      hits('packages/emcn/src/components/input/input.tsx', copy, 'ascii-ellipsis')
    ).toHaveLength(1)
    expect(hits('apps/desktop/src/renderer/shell.ts', copy, 'ascii-ellipsis')).toHaveLength(1)
    expect(hits('apps/extension/src/popup/popup.tsx', copy, 'ascii-ellipsis')).toHaveLength(1)
    expect(hits('apps/desktop/src/renderer/shell.test.ts', copy, 'ascii-ellipsis')).toEqual([])
  })
})

describe('toast-error-helper', () => {
  const HOOK = 'apps/sim/hooks/queries/things.ts'

  it("flags a hand-rolled toastError and a caught error's raw message", () => {
    const source = [
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(error, '') })",
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(err, '') || undefined })",
      'toast.error("Couldn\'t save", { description: error.message, duration: 5000 })',
      'toast.error("Couldn\'t save", { description: saveError.message })',
    ].join('\n')
    expect(lines(HOOK, source, 'toast-error-helper')).toEqual([1, 2, 3, 4])
  })

  it('leaves a fallback, domain messages, toastError and the helper itself alone', () => {
    const source = [
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(error, 'Try again') })",
      'toast.error("Couldn\'t paste", { description: validation.message })',
      'toastError("Couldn\'t save", error)',
    ].join('\n')
    expect(hits(HOOK, source, 'toast-error-helper')).toEqual([])
    const helper =
      "toast.error(title, { ...options, description: getUserFacingErrorMessage(error, '') })"
    expect(hits('apps/sim/lib/api/client/error-toast.ts', helper, 'toast-error-helper')).toEqual([])
  })
})

describe('user-facing-error', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags raw error text shown as JSX, to a state setter or in a toast, directly or via a local', () => {
    const source = [
      'const a = <ChipModalError>{save.error?.message}</ChipModalError>',
      'try { run() } catch (err) { setError(getErrorMessage(err, "Couldn\'t run")) }',
      'try { run() } catch (error) { const message = error.message; setError(message) }',
      'save.mutate(input, { onError: (err) => setStatus({ error: err.message }) })',
      'const b = <Field error={error instanceof Error ? error.message : null} />',
      'toast.warning("Saved with gaps", { description: getErrorMessage(cause) })',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('leaves user-facing text, logs, our own errors, form state and auth pages alone', () => {
    const source = [
      'const a = <ChipModalError>{save.error && getUserFacingErrorMessage(save.error, "Couldn\'t save")}</ChipModalError>',
      'try { run() } catch (err) { logger.error("Run failed", { error: getErrorMessage(err) }) }',
      'try { run() } catch (err) { if (err instanceof LimitError) setError(err.message) }',
      'const b = <Field error={fieldState.error?.message} />',
      'const c = <p>{failure.message}</p>',
      'const d = <p>{data.attempt?.error?.message}</p>',
      'const e = (message: string) => setError(message)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'user-facing-error')).toEqual([])
    expect(
      hits('apps/sim/lib/files/upload.ts', 'setError(getErrorMessage(e))', 'user-facing-error')
    ).toEqual([])
  })

  it('treats the platform classes and ApiClientError as unknown origin, ours as our copy', () => {
    const source = [
      'try { run() } catch (err) { if (err instanceof ApiClientError) setError(err.message) }',
      'try { run() } catch (err) { if (err instanceof TypeError) setError(err.message) }',
      'if (listing.error instanceof ZipListingError) a = <p>{listing.error.message}</p>',
      'const b = <p>{listing.error instanceof ZipListingError ? listing.error.message : null}</p>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([1, 2])
  })

  it('narrows the right side of && by an instanceof on its left, through an && test too', () => {
    const source = [
      'const a = <p>{listing.error instanceof ZipListingError && listing.error.message}</p>',
      'if (ready && listing.error instanceof ZipListingError) b = <p>{listing.error.message}</p>',
      'const c = <p>{result instanceof Error && result.message}</p>',
      'const d = <p>{ready && result instanceof TypeError && result.message}</p>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([3, 4])
  })

  it('flags toError(…).message, alone or as the left of a fallback, like getErrorMessage', () => {
    const source = [
      'try { run() } catch (error) { setError(toError(error).message) }',
      'try { run() } catch (error) { setErrors([toError(error).message || "Couldn\'t send code"]) }',
      'const a = <p>{toError(cause).message}</p>',
      'const b = <p>{toError(cause).name}</p>',
      'logger.error("Send failed", { error: toError(cause).message })',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([1, 2, 3])
  })

  it("reads an onError handler's first parameter only, shorthand methods included", () => {
    const source = [
      'save.mutate(input, { onError(err) { setError(err.message) } })',
      'save.mutate(input, { onError: (err, variables) => setError(variables.message) })',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([1])
  })

  it("flags a query's destructured error and either side of an error fallback, not a hook's own error", () => {
    const source = [
      'const { error } = useThing()',
      'const a = <p>{error.message}</p>',
      'const b = <p>{(link.error ?? register.error)?.message}</p>',
      'const { uploadError } = useUpload()',
      'const c = <p>{uploadError.message}</p>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([2, 3])
  })

  it('flags raw text in the error fields a hook returns, not in what it passes to a call', () => {
    const source = [
      'export function usePicker() {',
      '  try { run() } catch (err) { callbacks.onError?.({ error: err.message }) }',
      '  const memo = useMemo(() => ({ error: getErrorMessage(query.error) }), [query.error])',
      '  return { picker: { error: query.error?.message }, inventoryError: cond ? getErrorMessage(e) : null }',
      '}',
      'function toResult(err) { return { error: getErrorMessage(err) } }',
    ].join('\n')
    expect(lines(COMPONENT, source, 'user-facing-error')).toEqual([3, 4, 4])
  })

  it("covers hooks and a connector's client modules, and only the auth pages word their own", () => {
    const hook = 'export const useThing = () => ({ error: query.error?.message })'
    expect(hits('apps/sim/hooks/use-thing.ts', hook, 'user-facing-error')).toHaveLength(1)
    expect(hits('apps/sim/hooks/use-thing.test.ts', hook, 'user-facing-error')).toEqual([])
    const connector = `'use client'\n${hook}`
    expect(
      hits('apps/sim/connectors/gitlab/use-form.ts', connector, 'user-facing-error')
    ).toHaveLength(1)
    expect(hits('apps/sim/connectors/gitlab/use-form.ts', hook, 'user-facing-error')).toEqual([])
    const page = "import { AuthHeader } from '@sim/auth-ui'\nconst a = <p>{save.error?.message}</p>"
    expect(hits('apps/sim/app/invite/[id]/invite.tsx', page, 'user-facing-error')).toHaveLength(1)
    expect(hits('apps/sim/app/(auth)/login/login-form.tsx', page, 'user-facing-error')).toEqual([])
  })

  it("flags raw error text worked into an error's message, which getUserFacingErrorMessage shows", () => {
    const source = [
      "throw new Error(`Couldn't confirm stop: ${getErrorMessage(err, 'lookup failed')}`)",
      'throw new Error("Couldn\'t load preview: " + toError(cause).message)',
      "try { run() } catch (lookupError) { throw new HttpError(`Couldn't start: ${lookupError.message}`) }",
    ].join('\n')
    expect(lines('apps/sim/hooks/queries/logs.ts', source, 'user-facing-error')).toEqual([1, 2, 3])
  })

  it("leaves a rethrown message, a message of our own making and the auth pages' errors alone", () => {
    const source = [
      'throw new ExecutionStreamHttpError(lookupError.message, lookupError.status)',
      "throw new Error(`Couldn't stop ${name}`)",
      "try { run() } catch (err) { if (err instanceof LimitError) throw new Error(`Couldn't run: ${err.message}`) }",
      'throw new Error(message)',
    ].join('\n')
    expect(hits('apps/sim/hooks/queries/logs.ts', source, 'user-facing-error')).toEqual([])
    const auth = "try { run() } catch (err) { throw new Error(`Couldn't sign in: ${err.message}`) }"
    expect(
      hits('apps/sim/app/(auth)/components/social-login-buttons.tsx', auth, 'user-facing-error')
    ).toEqual([])
  })
})

describe('toast-title-only', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags an info or success toast that carries a description', () => {
    const source = [
      "toast.info('Export cut short', { description: 'Narrow the date range' })",
      "toast.success('Continuing on Pro', {",
      '  duration: 5000,',
      "  description: 'The first charge is on Jan 5',",
      '})',
    ].join('\n')
    expect(lines(COMPONENT, source, 'toast-title-only')).toEqual([1, 2])
  })

  it('flags a plain toast with a description unless its variant is a literal error or warning', () => {
    const source = [
      "toast({ message: 'Workflow is locked', description: 'Unlock it to add blocks' })",
      "toast({ message: 'Saved', description: 'Synced', variant: 'success' })",
      "toast({ message: 'Saved', description: 'Synced', variant: kind })",
    ].join('\n')
    expect(lines(COMPONENT, source, 'toast-title-only')).toEqual([1, 2, 3])
  })

  it('leaves warning and error descriptions and title-only toasts alone', () => {
    const source = [
      "toast.warning('Export cut short', { description: 'Narrow the date range' })",
      'toast.error("Couldn\'t export", { description: detail })',
      "toast.success('Link copied', { duration: 2000 })",
      "toast.info('Draft changed; send again')",
      "toast({ message: 'Import cut short', description: detail, variant: 'warning' })",
      "toast({ message: \"Couldn't sync\", description: detail, variant: 'error' })",
      "toast({ message: 'Workflow is locked; unlock it to add blocks' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'toast-title-only')).toEqual([])
  })
})

describe('toast-duration', () => {
  const HOOK = 'apps/sim/hooks/queries/tables.ts'

  it('flags a literal duration on any toast form, in either branch of conditional options', () => {
    const source = [
      'toastError("Couldn\'t add column", error, { duration: 5000 })',
      'toast.error("Couldn\'t undo", { description: reason, duration: 10_000 })',
      "toast.success('Link copied', { duration: 2000 })",
      "toast({ message: 'Saved', duration: 3000 })",
      'toastError(title, error, limited ? { action: upgrade } : { duration: 5000 })',
    ].join('\n')
    expect(lines(HOOK, source, 'toast-duration')).toEqual([1, 2, 3, 4, 5])
  })

  it('reads options bound to a local first, including the third argument of toastError', () => {
    const source = [
      'const held = { duration: 5000 }',
      'toastError("Couldn\'t add column", error, held)',
      "const opts = { message: 'Saved', duration: 3000 }",
      'toast(opts)',
      'const copied = limited ? { action: upgrade } : { duration: 2000 }',
      "toast.success('Link copied', copied)",
    ].join('\n')
    expect(lines(HOOK, source, 'toast-duration')).toEqual([2, 4, 6])
  })

  it('leaves a persistent toast, a named duration, the defaults and non-toast durations alone', () => {
    const source = [
      'toastError("Couldn\'t save test", failure, { id, duration: 0 })',
      'toast.warning(title, { description, action, duration: BLOCKED_TOAST_MS })',
      "toast.info('Uploading…', { duration: 0 })",
      'toast.error("Couldn\'t move table", { description })',
      'fitViewToBounds({ padding: 0.15, duration: 600 })',
      'const persistent = { id, duration: 0 }',
      'toastError("Couldn\'t save test", failure, persistent)',
      'const fit = { duration: 600 }',
      'fitViewToBounds(fit)',
    ].join('\n')
    expect(hits(HOOK, source, 'toast-duration')).toEqual([])
  })
})

describe('ui-copy', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it("flags error toast titles that do not open Couldn't, in every branch, anywhere in apps/sim", () => {
    const source = [
      "toast.error('Failed to save')",
      "toastError('Something went wrong', error)",
      "toast.error(partial ? \"Couldn't move some items\" : 'Move failed')",
      'toast.error(`Error: ${message}`)',
    ].join('\n')
    expect(lines('apps/sim/hooks/queries/things.ts', source, 'ui-copy')).toEqual([1, 2, 3, 4])
  })

  it('flags failure wording, Enter, article and Choose placeholders, bare Search placeholders, question titles and Copied!', () => {
    const source = [
      "const a = <QueryLoadError fallback='Failed to load keys' />",
      "const b = { label: 'Could not connect' }",
      'const c = <p>Unable to reach the server</p>',
      "const d = <ChipInput placeholder='Enter your name' />",
      "const e = <SearchField placeholder='Search…' />",
      "const f = { placeholder: 'Search tables' }",
      "const g = <ChipConfirmModal title='Delete this key?' />",
      'const h = <span>Copied!</span>',
      "const i = <ChipCombobox placeholder='Select a workflow' />",
      "const j = { placeholder: 'Select an option' }",
      "const k = <ChipDropdown placeholder='Choose a region' />",
      "const l = <ChipModalField placeholder='Select the Slack workspace' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('leaves the documented forms, log and error text, and non-UI modules alone', () => {
    const source = [
      'toastError("Couldn\'t rename chat", error)',
      "toast.error(`Couldn't copy ${what}`)",
      'toast.error(failure)',
      "const a = <SearchField placeholder='Search tables…' />",
      "const b = <ChipInput placeholder='you@company.com' />",
      "const d = <ChipCombobox placeholder='Select workflow' />",
      "const e = <ChipDropdown placeholder='Select Slack app' />",
      "logger.error('Failed to load keys', { error })",
      "throw new Error('Could not parse')",
      "const c = <ChipModalHeader title='Delete key' />",
      "const f = <ChipInput placeholder='Search or enter a URL' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/lib/x/y.ts', "const a = { label: 'Failed to x' }", 'ui-copy')).toEqual([])
  })
})

describe('ui-copy missing items', () => {
  it('flags no longer available in any literal of a UI module, and not in server code', () => {
    const source = [
      'const a = <p>This account is no longer available</p>',
      "const b = name ?? 'No longer available'",
      'const c = `${noun} is no longer available`',
      'const d = <p>This account is unavailable</p>',
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', source, 'ui-copy')
    ).toEqual([1, 2, 3])
    expect(
      hits('apps/sim/lib/x/y.ts', "throw new Error('The file is no longer available')", 'ui-copy')
    ).toEqual([])
  })

  it("flags no longer exists in product copy, not in a UI module's logs or code", () => {
    const source = [
      'const a = <Tooltip.Content>This block no longer exists</Tooltip.Content>',
      "const b = <Chip title='Server no longer exists' />",
      "logger.warn('Stream no longer exists; falling back')",
      'class GoneError extends Error { constructor(id) { super(`Stream ${id} no longer exists`) } }',
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', source, 'ui-copy')
    ).toEqual([1, 2])
  })

  it("flags the wording in an OrchestrationError's message anywhere in apps/sim, not other errors", () => {
    const source = [
      "throw new OrchestrationError('not_found', 'The table no longer exists.')",
      'throw new OrchestrationError(',
      "  'forbidden',",
      '  `Your ${label} connection is no longer available`',
      ')',
      "throw new OrchestrationError('not_found', 'Table not found')",
      "throw new Error('Organization no longer exists')",
      "logger.info('Schedule no longer exists, skipping')",
    ].join('\n')
    expect(lines('apps/sim/lib/tables/service.ts', source, 'ui-copy')).toEqual([1, 4])
    expect(lines('apps/sim/lib/tables/service.test.ts', source, 'ui-copy')).toEqual([])
    expect(
      lines(
        'apps/sim/app/workspace/[workspaceId]/files/files.tsx',
        "throw new OrchestrationError('not_found', 'File is no longer available')",
        'ui-copy'
      )
    ).toEqual([1])
  })
})

describe('ui-copy toasts, empty lines and confirm bodies', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a toast title with a trailing period, a Select-a line, No X found, and will be', () => {
    const source = [
      "toast.success('Key created.')",
      'toast.info(`${count} rows copied.`)',
      "toastError(ok ? 'Couldn\\'t save' : 'Couldn\\'t save.', error)",
      'const a = <p>Select a block to edit</p>',
      'const b = <EmptyLine>No workflows found</EmptyLine>',
      "const c = <ChipConfirmModal text={['It ', { text: 'will be', bold: true }, ' removed']} />",
      'const d = <ChipConfirmModal text={`${name} will be deleted`} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('leaves the documented forms and other props alone', () => {
    const source = [
      "toast.success('Key created')",
      "toast.info('Saving…')",
      'toastError("Couldn\'t save key", error)',
      'const a = <EmptyLine>No block selected</EmptyLine>',
      'const b = <EmptyLine>No matching workflows</EmptyLine>',
      "const c = <ChipConfirmModal text='It is removed from every workflow' />",
      "const d = <Banner description='Members will be asked to set it up' />",
      "const e = <FieldError message='Select a workflow' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
  })
})

describe('locale-format', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/logs/row.tsx'

  it('flags locale calls, Intl.DateTimeFormat and date-fns in a UI module', () => {
    const source = [
      "import { format } from 'date-fns'",
      'const a = count.toLocaleString()',
      "const b = new Date(at).toLocaleDateString('en-US')",
      'const c = date?.toLocaleTimeString()',
      "const d = new Intl.DateTimeFormat('en-US', { month: 'short' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'locale-format')).toEqual([
      'date-fns',
      'toLocaleString',
      'toLocaleDateString',
      'toLocaleTimeString',
      'Intl.DateTimeFormat',
    ])
  })

  it('flags a number or relative-time formatter, but one for a currency amount', () => {
    const source = [
      "const a = new Intl.NumberFormat(undefined, { style: 'percent' })",
      "const b = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })",
      'const c = new Intl.NumberFormat()',
      "const d = new Intl.NumberFormat(undefined, { style: 'currency', currency: code })",
      "const e = new Intl.ListFormat('en', { type: 'conjunction' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'locale-format')).toEqual([
      'Intl.NumberFormat',
      'Intl.RelativeTimeFormat',
      'Intl.NumberFormat',
    ])
  })

  it('leaves the shared formatters, a currency format and non-UI modules alone', () => {
    const source = [
      "import { formatCount, formatDate } from '@sim/utils/formatting'",
      'const a = formatCount(count)',
      "const b = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'locale-format')).toEqual([])
    expect(
      hits(
        'packages/utils/src/formatting.ts',
        "const a = n.toLocaleString('en-US')",
        'locale-format'
      )
    ).toEqual([])
  })
})

describe('locale-format in emcn and the shells', () => {
  it("flags a host-locale call with no arguments in emcn, the extension and desktop's windows", () => {
    const source = 'const a = Math.round(value).toLocaleString()'
    for (const file of [
      'packages/emcn/src/components/charts/bar-chart.tsx',
      'apps/extension/src/sidepanel.tsx',
      'apps/desktop/src/renderer/dialog/index.tsx',
    ]) {
      expect(hits(file, source, 'locale-format')).toEqual(['toLocaleString'])
    }
  })

  it('leaves an explicit locale there, and the desktop main process, alone', () => {
    const source = "const a = date.toLocaleDateString('en-US', { timeZone, month: 'short' })"
    expect(
      hits('packages/emcn/src/components/charts/geometry.ts', source, 'locale-format')
    ).toEqual([])
    expect(
      hits('apps/desktop/src/main/updater.ts', 'const a = n.toLocaleString()', 'locale-format')
    ).toEqual([])
    const mixed = "const a = n.toLocaleString()\nconst b = n.toLocaleString('en-US')"
    expect(lines('packages/emcn/src/components/charts/format.ts', mixed, 'locale-format')).toEqual([
      1,
    ])
  })
})

describe('ui-copy product wording', () => {
  const COMPONENT = 'apps/sim/components/ui/notice.tsx'

  it('flags exclamation marks, successfully, Are you sure, Go back, See, Create new and Delete selected', () => {
    const source = [
      "toast.success('Saved!')",
      'toast.success(`Successfully saved ${name}`)',
      "const a = <ChipModal title='Delete selected' />",
      "const b = <Chip aria-label='Go back' />",
      "const c = { label: 'See all', onSelect: open }",
      'const d = <p>Are you sure you want to leave</p>',
      "const e = <Chip label='Welcome!' />",
      'const f = <DropdownMenuItem onSelect={open}>See details</DropdownMenuItem>',
      'const g = <Chip leftIcon={Plus}>Create new table</Chip>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('leaves the documented forms, code, and email templates alone', () => {
    const source = [
      "toast.success('Workflow saved')",
      "const a = <ChipModal title='Delete 3 tables' />",
      "const b = <Chip aria-label='Back' />",
      "const c = { label: 'View all', onSelect: open }",
      'const d = <p>{count !== 1 ? "items" : "item"}</p>',
      'const e = <Info>See the setup guide for scopes</Info>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    expect(
      hits(
        'apps/sim/components/emails/welcome.tsx',
        'const a = <Text>Welcome aboard!</Text>',
        'ui-copy'
      )
    ).toEqual([])
  })

  it('flags a way back that names where it goes, in a copy prop, JSX text or a toast title', () => {
    const source = [
      "const a = <Chip aria-label='Back to settings' />",
      'const b = <ChipLink href={href}>Back to tables</ChipLink>',
      "const c = { label: 'Back to workflows', onSelect: open }",
      "toast.info('Back to the start')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([
      "'Back to settings' → Back",
      "'Back to tables' → Back",
      "'Back to workflows' → Back",
      "'Back to the start' → Back",
    ])
  })

  it('leaves Back, the destinations that leave the app, panel or workspace, and public pages alone', () => {
    const source = [
      "const a = <Chip aria-label='Back' />",
      'const b = <ChipLink href="/">Back to Sim</ChipLink>',
      "const c = <TabStripAction aria-label='Back to chat' />",
      'const d = <SettingsGuardedLink href={href}>Back to organization</SettingsGuardedLink>',
      "const e = <Info description='Backed up to S3' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    const away = 'const a = <ChipLink href="/login">Back to sign in</ChipLink>'
    expect(hits('apps/sim/app/(auth)/reset/reset.tsx', away, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/app/invite/[id]/invite.tsx', away, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/app/workspace/reset.tsx', away, 'ui-copy')).toHaveLength(1)
  })
})

describe('curly-apostrophe', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a curly quote mark in strings, templates and JSX text', () => {
    const source = [
      "const a = 'Couldn\u2019t load files'",
      'const b = `${name}\u2019s files`',
      'const c = <p>Don\u2019t close this tab</p>',
      'const d = <p>Don&rsquo;t close this tab</p>',
      "const e = <Chip aria-label='\u2018Quoted\u2019' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'curly-apostrophe')).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves straight apostrophes and comments alone', () => {
    const source = [
      '// Don\u2019t reorder: the list keeps its order',
      'const a = "Couldn\'t load files"',
      '/** The file\u2019s name. */',
      "const b = <p>Don't close this tab</p>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'curly-apostrophe')).toEqual([])
  })

  it('reads UI modules, emcn and the shells, not the server, lib or tests', () => {
    const copy = "const a = 'Couldn\u2019t load files'"
    expect(hits('packages/emcn/src/components/x/x.tsx', copy, 'curly-apostrophe')).toHaveLength(1)
    expect(hits('apps/extension/src/popup.tsx', copy, 'curly-apostrophe')).toHaveLength(1)
    expect(hits('apps/sim/ee/sso/components/form.tsx', copy, 'curly-apostrophe')).toHaveLength(1)
    expect(hits('apps/sim/app/api/files/route.ts', copy, 'curly-apostrophe')).toEqual([])
    expect(hits('apps/sim/lib/files/upload.ts', copy, 'curly-apostrophe')).toEqual([])
    expect(hits('apps/sim/app/workspace/files.test.tsx', copy, 'curly-apostrophe')).toEqual([])
  })
})

describe('pending-label', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a pending label that is not one -ing verb with an ellipsis', () => {
    const source = [
      "const a = <ChipConfirmModal pendingLabel='Saving' />",
      "const b = <ChipConfirmModal pendingLabel='Saving...' />",
      "const c = { label: 'Delete', pendingLabel: 'Please wait…' }",
      "const d = { pendingLabel: isSelf ? 'Leaving…' : 'Remove…' }",
      "const e = <ChipConfirmModal pendingLabel={'Deleting the workspace…'} />",
      "const f = <ChipConfirmModal pendingLabel='deleting…' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'pending-label')).toEqual([
      'Saving',
      'Saving...',
      'Please wait…',
      'Remove…',
      'Deleting the workspace…',
      'deleting…',
    ])
  })

  it('leaves the -ing form and computed labels alone', () => {
    const source = [
      "const a = <ChipConfirmModal pendingLabel='Deleting…' />",
      "const b = { pendingLabel: isDemotion ? 'Demoting…' : 'Promoting…' }",
      "const c = <ChipConfirmModal pendingLabel='Signing out…' />",
      'const d = <ChipConfirmModal pendingLabel={label} />',
      "const e = { pendingLabel: config.mode === 'create' ? 'Creating…' : undefined }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'pending-label')).toEqual([])
  })
})

describe('optional-marker', () => {
  const COMPONENT = 'apps/sim/ee/data-drains/destinations/registry.tsx'

  it('flags a field title or label that ends in (optional), in every outcome', () => {
    const source = [
      "const a = <SettingsField label='Prefix (optional)' htmlFor='drain-s3-prefix-optional' />",
      "const b = <ChipModalField title={open ? 'Your reason (optional)' : 'Reason'} />",
      'const c = <ChipModalField title={`Note to ${name} (optional)`} />',
      "const d = { label: 'Description (Optional)' }",
      "const e = <SettingsField label={custom ?? 'Ends (optional)'} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'optional-marker')).toEqual([
      'Prefix (optional)',
      'Your reason (optional)',
      ' (optional)',
      'Description (Optional)',
      'Ends (optional)',
    ])
  })

  it('flags an (optional, …) marker that carries a hint inside it', () => {
    const source = [
      "const a = <SettingsField label='Endpoint (optional, S3-compatible stores)' />",
      `const b = <SettingsField label='Column (optional, defaults to "DATA")' />`,
      "const c = { label: 'Tags (Optional, comma-separated)' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'optional-marker')).toEqual([
      'Endpoint (optional, S3-compatible stores)',
      'Column (optional, defaults to "DATA")',
      'Tags (Optional, comma-separated)',
    ])
  })

  it('leaves placeholders, ids, mid-title mentions and computed titles alone', () => {
    const source = [
      "const a = <ChipInput placeholder='Select one or more folders (optional)' />",
      "const b = <SettingsField label='Prefix' htmlFor='drain-s3-prefix-optional' />",
      "const c = <ChipModalField title='Optional (beta) settings' />",
      'const d = <ChipModalField title={label} required />',
      "const e = { description: 'Leave blank to skip (optional)' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'optional-marker')).toEqual([])
  })

  it('reads only UI modules outside the public pages', () => {
    const source = "const a = <AuthField htmlFor='company' label='Company (optional)' />"
    expect(hits('apps/sim/app/marketplace/aws/onboarding.tsx', source, 'optional-marker')).toEqual(
      []
    )
    const block = "const b = { title: 'Monitor ID (optional)' }"
    expect(hits('apps/sim/blocks/blocks/datadog.ts', block, 'optional-marker')).toEqual([])
  })
})

describe('required-mark', () => {
  const COMPONENT = 'apps/sim/ee/workspace-forking/components/fork-sync/fork-sync-view.tsx'

  it('flags a hand-rolled required asterisk, as JSX text or a string child', () => {
    const source = [
      "const a = <Label>Name<span className='ml-0.5'>*</span></Label>",
      "const b = <Label>{title}{required && <span aria-hidden className='ml-0.5'> * </span>}</Label>",
      "const c = <span className='ml-1 text-[var(--text-error)]'>{'*'}</span>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'required-mark')).toEqual([1, 2, 3])
  })

  it('leaves Label required, other glyphs and asterisks inside longer text alone', () => {
    const source = [
      'const a = <Label required>{title}</Label>',
      'const b = <span>Use * as a wildcard</span>',
      'const c = <code>**</code>',
      "const d = <FileUpload acceptedTypes='*' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'required-mark')).toEqual([])
  })

  it('covers UI modules and emcn, except the one marker in emcn Label', () => {
    const mark = "const a = <Label>Name<span className='ml-0.5'>*</span></Label>"
    expect(
      hits('packages/emcn/src/components/chip-modal/chip-modal.tsx', mark, 'required-mark')
    ).toHaveLength(1)
    expect(hits('packages/emcn/src/components/label/label.tsx', mark, 'required-mark')).toEqual([])
    expect(hits('apps/sim/app/workspace/form.test.tsx', mark, 'required-mark')).toEqual([])
  })
})

describe('copy-period', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags one-line copy that ends in a period, in every sink and outcome', () => {
    const source = [
      "const a = <Field hint='Comma-separated. Max 50 domains.' />",
      "const b = { description: ok ? 'Saved' : 'Not saved.' }",
      "const c = getUserFacingErrorMessage(error, 'Try again in a moment.')",
      "setNameError('Name is required.')",
      'const d = <FieldError>Allow clipboard access and try again.</FieldError>',
      "const e = <ChipConfirmModal text={['It stops ', { text: 'now', bold: true }, ' for everyone.']} />",
      'const f = <Banner text={`${name} is waiting for you.`} />',
      "const g = <Notice message={detail ?? 'Refresh to reconnect.'} />",
      'const seatLimitReason = full ? `Only ${n} seats left.` : null',
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('leaves ellipses, abbreviations, mid-body sentences, aria-labels and other strings alone', () => {
    const source = [
      "const a = <ChipInput placeholder='Search tables…' />",
      "const b = { hint: 'Any format, e.g.' }",
      "const c = <ChipConfirmModal text={[{ text: 'It stops.', error: true }, ' This cannot be undone']} />",
      "const d = <Chip aria-label='Opens a menu. Use arrow keys.' />",
      "logger.info('Saved.')",
      "const e = { title: 'Changes can\\'t be saved. Refresh to try again' }",
      "const reason = 'It did not come over.'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'copy-period')).toEqual([])
    const options = [
      "const OPTIONS = [{ label: 'A', text: 'First step.' }, { label: 'B', text: 'Second' }]",
      "const a = <ChipConfirmModal text={[{ text: 'It stops.', error: true }, extra]} />",
    ].join('\n')
    expect(lines(COMPONENT, options, 'copy-period')).toEqual([1])
  })

  it('reads every branch of a copy-named local or key, nested conditionals included', () => {
    const source = [
      'const unavailableMessage = org',
      "  ? plan ? 'Ask your admin to upgrade.' : 'Ask your admin to manage limits.'",
      '  : host ? `Ask your admin to ${action}.` : `Only the owner can ${action}`',
      "const a = { lockReason: locked ? 'Locked by an admin.' : null }",
      "const b = { emptyDescription: 'Nothing here yet.', statusLabel: 'Done' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 1, 1, 4, 5])
  })

  it('leaves multi-line values, aria labels and unshown keys alone', () => {
    const source = [
      'const copilotMessage = `${error}\\n\\nError in ${name}.\\n\\nFix this.`',
      "const a = { ariaLabel: 'Opens a menu.', helpMessage: `Step one.\\nStep two.` }",
      "const b = { href: '/x.', errorCount: 'n.' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'copy-period')).toEqual([])
  })

  it('reads inline error text: an error prop or key, an *Error local and an *Error helper', () => {
    const source = [
      "const a = <ChipModalField error={tooLong ? 'Descriptions must be shorter.' : undefined} />",
      "const b = { status: 'failed', error: 'Connection canceled. You can try again.' }",
      "const creationUrlError = tooLarge ? 'Shorten or remove slash commands.' : null",
      "function getDescriptionError(text) { return text ? null : 'Add a description.' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 2, 3, 4])
    const errors = [
      'const a = <ChipModalField error={loadError} />',
      "const loadError = new Error('Request failed.')",
      "function toConnectionError(cause) { return new Error('Connection lost.', { cause }) }",
      "const b = { error: 'Add a description' }",
    ].join('\n')
    expect(hits(COMPONENT, errors, 'copy-period')).toEqual([])
  })

  it('reads the text a JSX element ends with, past expressions and inline elements', () => {
    const source = [
      'const a = <span>Move without these accounts.</span>',
      'const b = <p>{name} is taken. Rename yours to use it.</p>',
      'const c = <div>\n  Create this link in {organizationName}.\n</div>',
      'const d = <li>Select your workspace, then click <strong>Create</strong>.</li>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 2, 3, 6])
  })

  it('leaves JSX text alone when it is not a line of copy that ends in a period', () => {
    const source = [
      'const x1 = <span>Loading…</span>',
      'const x2 = <p>Any text format, e.g.</p>',
      'const x3 = <p>Tables, files, etc.</p>',
      'const x4 = <code>bun install.</code>',
      'const x5 = <p>{description}</p>',
      'const x6 = <p>Read the <span>guide</span>.</p>',
      'const x7 = <p>Add it to config.yaml.</p>',
      'const x8 = <p>Open sim.ai/settings.</p>',
      'const x9 = <span>1.</span>',
      'const x10 = <ChatMarkdown>Two sentences. Written as prose.</ChatMarkdown>',
      'const x11 = <p>Saved</p>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'copy-period')).toEqual([])
    const jsx = 'const a = <span>Move without these accounts.</span>'
    expect(hits('apps/sim/app/(auth)/login/login-form.tsx', jsx, 'copy-period')).toEqual([])
    expect(hits('apps/sim/app/invite/[id]/invite.tsx', jsx, 'copy-period')).toEqual([])
    const authUi = `import { AuthHeader } from '@sim/auth-ui'\n${jsx}`
    expect(hits('apps/sim/ee/sso/components/sso-auth.tsx', authUi, 'copy-period')).toEqual([])
    expect(hits('apps/sim/components/emails/welcome.tsx', jsx, 'copy-period')).toEqual([])
    expect(hits('apps/sim/lib/x/y.tsx', jsx, 'copy-period')).toEqual([])
  })

  it('reads hooks and stores, and skips public pages, auth-ui modules, emails and the manifest', () => {
    const copy = "setLocalError('Allow pop-ups to connect.')"
    expect(hits('apps/sim/hooks/use-connect.ts', copy, 'copy-period')).toHaveLength(1)
    expect(hits('apps/sim/stores/panel/store.ts', copy, 'copy-period')).toHaveLength(1)
    expect(hits('apps/sim/lib/x/y.ts', copy, 'copy-period')).toEqual([])
    expect(hits('apps/sim/app/(auth)/login/login-form.tsx', copy, 'copy-period')).toEqual([])
    expect(hits('apps/sim/app/f/[token]/public-file.tsx', copy, 'copy-period')).toEqual([])
    const authUi = `import { AuthHeader } from '@sim/auth-ui'\n${copy}`
    expect(hits('apps/sim/ee/sso/components/sso-auth.tsx', authUi, 'copy-period')).toEqual([])
    expect(
      hits(
        'apps/sim/components/emails/welcome.tsx',
        "const a = { title: 'Welcome.' }",
        'copy-period'
      )
    ).toEqual([])
    expect(
      hits('apps/sim/app/manifest.ts', "const a = { description: 'Build agents.' }", 'copy-period')
    ).toEqual([])
  })
})

describe('copy-voice', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags two clauses joined by a semicolon, not a CSS list or a template boundary', () => {
    expect(
      lines(
        COMPONENT,
        "const a = <Field hint='Members are kept; the next sync restores them' />",
        'copy-voice'
      )
    ).toEqual([1])
    const source = [
      "const a = <Banner text='color: red; width: 2px' />",
      'const b = <Field hint={`${count}; ${total}`} />',
      "const c = { label: 'Members are kept. The next sync restores them' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'copy-voice')).toEqual([])
  })

  it('flags a `, so` chain, not `so` inside a clause', () => {
    expect(
      lines(COMPONENT, 'toast.warning("Email isn\'t set up, so no invite was sent")', 'copy-voice')
    ).toEqual([1])
    expect(
      hits(COMPONENT, "const a = { description: 'Sync so far: 3 of 5' }", 'copy-voice')
    ).toEqual([])
    expect(
      hits(COMPONENT, "toast({ message: 'Saved, so it syncs', variant: 'default' })", 'copy-voice')
    ).toHaveLength(1)
  })

  it('flags please, not a word that contains it', () => {
    expect(lines(COMPONENT, 'const a = <p>Please try again</p>', 'copy-voice')).toEqual([1])
    expect(lines(COMPONENT, "const signInReason = 'Sign in again, please'", 'copy-voice')).toEqual([
      1,
    ])
    expect(hits(COMPONENT, "const a = { label: 'Pleased to meet you' }", 'copy-voice')).toEqual([])
  })

  it('flags in order to, not a plain to', () => {
    expect(lines(COMPONENT, "setNameError('Add a name in order to save')", 'copy-voice')).toEqual([
      1,
    ])
    expect(hits(COMPONENT, "setNameError('Add a name to save')", 'copy-voice')).toEqual([])
  })

  it('flags a sentence that opens You can, except You can restore', () => {
    const source = [
      "const a = { title: 'You can close this window' }",
      "const b = { text: 'Sync is running. You can close this window' }",
      "const ITEM_REASONS = { kept: 'You can edit it in Sim' }",
      "function Confirm({ text = 'Access stops. You can reconnect later' }) {}",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-voice')).toEqual([1, 2, 3, 4])
    const allowed = [
      "const a = { text: 'Its documents are deleted too. You can restore it from Recently deleted' }",
      "const b = { text: 'Only admins can invite. Ask one if you can' }",
    ].join('\n')
    expect(hits(COMPONENT, allowed, 'copy-voice')).toEqual([])
  })

  it('flags lets you and This lets you, not lets alone', () => {
    const source = [
      "const a = <Field description='This lets you share a key' />",
      "const b = { hint: 'A group lets you grant access once' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-voice')).toEqual([1, 2])
    expect(hits(COMPONENT, "const a = { hint: 'Lets the whole team in' }", 'copy-voice')).toEqual(
      []
    )
  })

  it('reads only product copy: not public pages, emails, logs, aria-labels or other strings', () => {
    const copy = "const a = { description: 'Please try again' }"
    expect(hits('apps/sim/hooks/use-connect.ts', copy, 'copy-voice')).toHaveLength(1)
    expect(hits('apps/sim/lib/x/y.ts', copy, 'copy-voice')).toEqual([])
    expect(hits('apps/sim/app/(auth)/login/login-form.tsx', copy, 'copy-voice')).toEqual([])
    expect(hits('apps/sim/components/emails/welcome.tsx', copy, 'copy-voice')).toEqual([])
    const other = [
      "logger.info('Please retry; it failed')",
      "const a = <Chip aria-label='Please open the menu' />",
      "const note = 'Please try again'",
      "const url = 'https://example.com/a;b'",
    ].join('\n')
    expect(hits(COMPONENT, other, 'copy-voice')).toEqual([])
  })

  it('reads an error client code throws, whose message getUserFacingErrorMessage shows as written', () => {
    const source = [
      "throw new Error('Response is already stopping; the message was restored')",
      'throw new SSEStreamInterruptedError("Couldn\'t save changes, so nothing was loaded", id)',
    ].join('\n')
    expect(lines('apps/sim/hooks/use-chat.ts', source, 'copy-voice')).toEqual([1, 2])
    expect(
      hits('apps/sim/lib/x/server.ts', "throw new Error('Stopping; restored')", 'copy-voice')
    ).toEqual([])
  })

  it('holds public pages to one thought per sentence, but lets them say You can', () => {
    const page = "import { AuthHeader } from '@sim/auth-ui'\n"
    const joined = [
      "const ERROR_MESSAGES = { taken: 'This account is in an organization, so it can\\'t own another.' }",
      "const a = <AuthStatusContent description='The link expired; ask for a new one.' />",
      "throw new Error('Sign-in was refused, so nothing was connected.')",
    ].join('\n')
    expect(lines('apps/sim/app/offers/claim/[id]/claim.tsx', joined, 'copy-voice')).toEqual([
      1, 2, 3,
    ])
    expect(lines('apps/sim/ee/sso/components/sso-form.tsx', page + joined, 'copy-voice')).toEqual([
      2, 3, 4,
    ])
    const sentences = [
      "const a = <AuthStatusContent description='You can close this tab.' />",
      "const b = { description: 'Please try again.' }",
    ].join('\n')
    expect(hits('apps/sim/app/desktop/done/page.tsx', sentences, 'copy-voice')).toEqual([])
  })
})

describe('ui-copy: fallbacks, re-runs, create starters and search placeholders', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/settings/keys.tsx'

  it("flags an error fallback that ends '. Try again', in each fallback sink", () => {
    const source = [
      'const a = getUserFacingErrorMessage(error, "Couldn\'t save workflow. Try again")',
      'const b = describeTwoFactorError(error, done ? "Couldn\'t verify code. Try again" : "Couldn\'t start setup")',
      'const c = { errorFallback: "Couldn\'t create server. Try again" }',
      'const d = <Panel errorFallback="Couldn\'t load runs. Try again" />',
      'const e = getUserFacingErrorMessage(error, "Couldn\'t verify code. Try again.")',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5])
    expect(
      hits('apps/sim/hooks/use-github-installation-setup.ts', source.split('\n')[0], 'ui-copy')
    ).toHaveLength(1)
  })

  it('leaves a bare fallback, other strings, public pages and server code alone', () => {
    const source = [
      'const a = getUserFacingErrorMessage(error, "Couldn\'t save workflow")',
      "const b = <span>{failed ? \"Couldn't load chats. Try again\" : 'More chats'}</span>",
      "const c = { reason: 'Try again' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    const retry = 'const a = getUserFacingErrorMessage(error, "Couldn\'t save. Try again")'
    expect(hits('apps/sim/app/invite/[id]/invite.tsx', retry, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/lib/invitations/error-messages.ts', retry, 'ui-copy')).toEqual([])
  })

  it('flags Re-run and Rerun in copy, copy-named locals included', () => {
    const source = [
      "const refreshLabel = single ? 'Re-run cell' : `Re-run ${count} cells`",
      "const a = { label: 'Rerun workflow' }",
      'const b = <Chip>Re-run all</Chip>',
      "const c = <Button aria-label='Rerun cell' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 1, 2, 3, 4])
  })

  it('leaves Run again and identifiers alone', () => {
    const source = [
      "const a = { label: 'Run again' }",
      "const rerunId = 'rerun-cell'",
      "logger.info('Rerun requested')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
  })

  it('flags a Plus-led control whose label opens Create', () => {
    const source = [
      'const a = <Chip leftIcon={Plus} onClick={open}>Create sim link</Chip>',
      "const b = { id: 'sim-link', label: 'Create sim link', icon: Plus, onSelect }",
      "const c = <DropdownMenuItem icon={Plus} label='Create folder' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([
      "'Create sim link' → New sim link",
      "'Create sim link' → New sim link",
      "'Create folder' → New folder",
    ])
  })

  it('leaves New with a Plus, and Create without one, alone', () => {
    const source = [
      'const a = <Chip leftIcon={Plus}>New link</Chip>',
      "const b = <Button variant='default' onClick={submit}>Create link</Button>",
      "const c = { label: 'Create link', icon: Link }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
  })

  it("flags a searchPlaceholder that is just 'Search…', but in the generic Dropdown sub-block", () => {
    const source = [
      "const a = <Combobox searchPlaceholder='Search…' />",
      "const b = { searchPlaceholder: 'Search…' }",
      "const c = <Combobox searchPlaceholder='Search tables…' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/dropdown/dropdown.tsx',
        source,
        'ui-copy'
      )
    ).toEqual([])
  })
})

describe('ui-internal-terms', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags an implementation term in product copy, in every copy sink', () => {
    const source = [
      "const a = <Field hint='Runs through the Mothership' />",
      "const b = { description: 'The principal must be an admin' }",
      "setNameError('Use case not allowed')",
      'const c = <EmptyLine>No matches in partial results</EmptyLine>',
      "toast.error('Couldn\\'t hydrate chat')",
      "const ROLE_LABELS = { search: 'Seat class: search' }",
      "const d = <Banner text='Send the payload again' />",
      "const e = { revokeConsequence: 'Its workspace key stops working' }",
      "const f = <Chip aria-label='Open Copilot' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-internal-terms')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it("reads an object segment's text in a segmented body once", () => {
    const source =
      "const a = <ChipConfirmModal text={[{ text: 'The payload', bold: true }, ' is sent']} />"
    expect(lines(COMPONENT, source, 'ui-internal-terms')).toEqual([1])
  })

  it('allows the product names that contain a term, and strings that are not copy', () => {
    const allowed = [
      "const a = { label: 'Service principal' }",
      "const b = { description: 'Sign in to GitHub Copilot' }",
      "const c = { description: 'Principles for review' }",
      "logger.info('Mothership payload hydrated')",
      "const d = <Chip aria-label='GitHub Copilot' />",
      "const url = '/api/copilot/chat'",
    ].join('\n')
    expect(hits(COMPONENT, allowed, 'ui-internal-terms')).toEqual([])
  })

  it("flags an execution in copy, but the deploy API tab's Start execution call", () => {
    const source = [
      "const a = { label: 'View execution' }",
      "const b = <Field hint='Delete execution and job logs after this period' />",
      'const c = <p>Retained executions</p>',
      "const d = { label: 'Start execution', value: 'execute' }",
      "const e = { value: 'execution' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-internal-terms')).toEqual([1, 2, 3])
  })

  it('flags execute, executed, executes and executing in copy, identifiers and keys left alone', () => {
    const source = [
      "const a = { label: 'Execute workflow' }",
      "const b = <Field hint='Runs it executes in the background' />",
      'const c = <p>Executed 3 minutes ago</p>',
      "const d = <Button aria-label='Executing' />",
      "const e = { status: 'executing', value: 'execute' }",
      'const f = isExecuting ? <p>Run</p> : null',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-internal-terms')).toEqual([1, 2, 3, 4])
  })

  it('reads product copy and emcn: not lib, API routes or tests', () => {
    const copy = "const a = { description: 'Routed by the orchestrator' }"
    expect(hits('apps/sim/hooks/use-chat.ts', copy, 'ui-internal-terms')).toHaveLength(1)
    expect(
      hits('packages/emcn/src/components/combobox/combobox.tsx', copy, 'ui-internal-terms')
    ).toHaveLength(1)
    expect(hits('apps/sim/lib/x/y.ts', copy, 'ui-internal-terms')).toEqual([])
    expect(hits('apps/sim/app/api/x/route.ts', copy, 'ui-internal-terms')).toEqual([])
    expect(hits('apps/sim/app/workspace/files.test.tsx', copy, 'ui-internal-terms')).toEqual([])
  })
})

describe('copy-period on a consequence', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('reads a *Consequence prop, key and local', () => {
    const source = [
      "const a = <KeysList revokeConsequence='It stops syncing.' />",
      "const b = { deleteConsequence: 'Its runs stop.' }",
      "const removeConsequence = 'Access ends.'",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 2, 3])
    expect(
      hits(COMPONENT, "const a = <KeysList revokeConsequence='It stops syncing' />", 'copy-period')
    ).toEqual([])
  })
})

describe('copy returned by a copy helper or held in a copy map', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('reads what a *Message/*Reason/*Label/… helper returns and each value of a *_MESSAGES/… map', () => {
    const source = [
      "function lockReason(admin) { if (admin) return 'Admins are fixed.'; return null }",
      'const bannerText = (name) => `Impersonating ${name}. Changes apply.`',
      "const IMPORT_ERROR_MESSAGES = { unknown: 'Couldn\\'t import.', other: (n) => `${n} failed.` }",
      "const ITEM_REASONS = { stale: ok ? 'Fine' : 'Stale.' } as const",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([1, 2, 3, 3, 4])
  })

  it('leaves nested functions, other names, components and prop-keyed values to their own reading', () => {
    const source = [
      "function stepLabel() { const log = () => 'Not copy.'; return 'Step' }",
      "function describe() { return 'A sentence.' }",
      "function StatusText() { return 'Rendered.' }",
      "const ROLE_OPTIONS = { admin: 'Admin.' }",
      "const ROLE_LABELS = { description: 'Shown once.' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'copy-period')).toEqual([5])
  })

  it('flags a returned No … found line as ui-copy, in UI modules and hooks', () => {
    const source = [
      "function emptyMessage(q) { return q ? `No ${q} found` : 'No tables yet' }",
      "const LOOKUP_ERROR_MESSAGES = { missing: 'No site found at that domain' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2])
    expect(lines('apps/sim/hooks/use-lookup.ts', source, 'ui-copy')).toEqual([1, 2])
    expect(hits('apps/sim/lib/lookup/service.ts', source, 'ui-copy')).toEqual([])
  })
})

describe('copy and page-description periods after a trailing interpolation', () => {
  it('reads the value a template ends with, and the text before it when that value is empty', () => {
    const copy = [
      "const a = <Banner text={`Sent to ${email || 'your inbox.'}`} />",
      "const b = <Banner text={`Saved ${name}.${more ? ' Undo' : ''}`} />",
      'const c = <Banner text={`Saved. ${detail}`} />',
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', copy, 'copy-period')
    ).toEqual([1, 2])
    const page = [
      "const a = <AuthHeader title='Check your email' description={`Sent to ${email || 'your email'}`} />",
      "const b = <AuthHeader title='Connected' description={`Connected for ${org}.${more ? '' : ' Close this tab.'}`} />",
    ].join('\n')
    expect(lines('apps/sim/app/f/[token]/auth.tsx', page, 'page-description-period')).toEqual([1])
  })
})

describe('page-description-period', () => {
  it('flags an auth, public or error page description that does not end in a period', () => {
    const source = [
      "const a = <AuthHeader title='Password required' description='This chat is password-protected' />",
      "const b = <PublicFileAuthShell title='SSO required' subtitle={sso ? 'This file requires SSO' : 'Sign in.'} />",
      "const c = <ErrorShell title='Workspace access denied' description='Ask a workspace admin for access' />",
    ].join('\n')
    expect(lines('apps/sim/app/f/[token]/auth.tsx', source, 'page-description-period')).toEqual([
      1, 2, 3,
    ])
  })

  it('leaves sentences, pending descriptions and other components alone, and skips copy-period there', () => {
    const source = [
      "const a = <AuthHeader title='Password required' description='This chat is password-protected.' />",
      "const b = <DesktopHandoffShell title='Finishing up' description='Returning you to Sim…' />",
      "const c = <ChipModalHeader title='Rename' description='Shown to members' />",
    ].join('\n')
    const file = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'
    expect(hits(file, source, 'page-description-period')).toEqual([])
    expect(hits(file, source, 'copy-period')).toEqual([])
  })
})

describe('client-error-copy', () => {
  it('flags failure wording and trailing periods in errors client code throws', () => {
    const source = [
      "throw new Error('Failed to add user')",
      'throw new ExecutionStreamHttpError(body.error || "Could not start", status)',
      "throw new Error('The previous response is still stopping.')",
      'throw err instanceof Error ? err : new Error(`Unable to read ${name}`)',
    ].join('\n')
    expect(lines('apps/sim/hooks/queries/users.ts', source, 'client-error-copy')).toEqual([
      1, 2, 3, 4,
    ])
    expect(
      lines(
        'apps/sim/lib/x/client.ts',
        `'use client'\nthrow new Error('Failed to add user')`,
        'client-error-copy'
      )
    ).toEqual([2])
  })

  it('leaves copy-shaped messages, server code, non-errors and public-page sentences alone', () => {
    const source = [
      'throw new Error("Couldn\'t add user")',
      "throw new Error('Display name is required')",
      "const a = new Map('Failed to x')",
      'throw new Error(message)',
    ].join('\n')
    expect(hits('apps/sim/hooks/queries/users.ts', source, 'client-error-copy')).toEqual([])
    expect(
      hits('apps/sim/lib/x/server.ts', "throw new Error('Failed to add user')", 'client-error-copy')
    ).toEqual([])
    const page = "throw new Error('The link expired. Ask for a new one.')"
    expect(hits('apps/sim/app/invite/[id]/invite.tsx', page, 'client-error-copy')).toEqual([])
    expect(
      hits(
        'apps/sim/app/invite/[id]/invite.tsx',
        "throw new Error('Failed to x')",
        'client-error-copy'
      )
    ).toHaveLength(1)
  })
})

describe('count-label', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it("flags a === 1 ? '' : 's' suffix, a noun(s) and a plural helper", () => {
    const source = [
      "const a = `${n} seat${n === 1 ? '' : 's'}`",
      "const b = `${n} match${1 !== n ? 'es' : ''}`",
      "const c = 'Analyze the attached file(s)'",
      "function plural(count, noun) { return `${count} ${noun}${count === 1 ? '' : 's'}` }",
      "const pluralize = (count, noun) => noun + (count > 1 ? 's' : '')",
    ].join('\n')
    expect(lines(COMPONENT, source, 'count-label')).toEqual([1, 2, 3, 4, 4, 5, 5])
    const helper = 'export function plural(count, noun) { return noun }'
    expect(hits('apps/sim/ee/access-grants/lib/counts.ts', helper, 'count-label')).toHaveLength(1)
  })

  it('leaves countLabel, http(s), logs, a plural local, server copy and emails alone', () => {
    const source = [
      "const a = countLabel(n, 'seat')",
      "const b = 'Use an http(s) URL'",
      "logger.info('Folder(s) deleted', { ids })",
      "const plural = noun === 'repository' ? 'repositories' : `${noun}s`",
      "const c = count === 1 ? 'file' : 'files'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'count-label')).toEqual([])
    const copy = "const a = `${n} seat${n === 1 ? '' : 's'}`"
    expect(hits('apps/sim/lib/x/summary.ts', copy, 'count-label')).toEqual([])
    expect(hits('apps/sim/components/emails/invite.tsx', copy, 'count-label')).toEqual([])
  })

  it('flags a count followed by a noun chosen on that same count, in a template or JSX', () => {
    const source = [
      "const a = `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`",
      "const b = <p>Couldn't download {failed} {failed === 1 ? 'file' : 'files'}</p>",
      "const c = <p>{n}{' '}{n === 1 ? 'entry' : 'entries'}</p>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'count-label')).toEqual([
      "{files.length} {… ? 'file' : 'files'}",
      "{failed} {… ? 'file' : 'files'}",
      "{n} {… ? 'entry' : 'entries'}",
    ])
  })

  it('flags up to two words between the count and the noun', () => {
    const source = [
      "const a = `${tools.length} tool ${tools.length === 1 ? 'call' : 'calls'}`",
      "const b = <Chip>Show {count} unchanged {count === 1 ? 'line' : 'lines'}</Chip>",
      'const e = <span>{n} file(s)</span>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'count-label')).toEqual([
      "{tools.length} tool {… ? 'call' : 'calls'}",
      "{count} unchanged {… ? 'line' : 'lines'}",
      "'file(s)'",
    ])
  })

  it('reads a file whose only plural is a !== 1 or a > 1 test', () => {
    const notOne = "const c = `${n} more open ${n !== 1 ? 'tabs' : 'tab'}`"
    expect(hits(COMPONENT, notOne, 'count-label')).toEqual(["{n} more open {… ? 'tab' : 'tabs'}"])
    const moreThanOne = "const d = <p>{n} {n > 1 ? 'rows' : 'row'}</p>"
    expect(hits(COMPONENT, moreThanOne, 'count-label')).toEqual(["{n} {… ? 'row' : 'rows'}"])
  })

  it('leaves a verb, a phrase, an irregular noun, another count, no space or three words alone', () => {
    const source = [
      "const a = <p>{n} {n === 1 ? 'needs' : 'need'} reconnect</p>",
      "const b = <p>{n} {n === 1 ? 'workflow still uses' : 'workflows still use'} it</p>",
      "const c = `${n} ${n === 1 ? 'person' : 'people'}`",
      "const d = `${a} ${b === 1 ? 'file' : 'files'}`",
      "const e = `${n}${n === 1 ? 'file' : 'files'}`",
      "const f = `${n} of the open ${n === 1 ? 'file' : 'files'}`",
      "const g = <p>{n} selected {n === 2 ? 'file' : 'files'}</p>",
      "const h = <><span>{formatCount(n)}</span> <span>{n === 1 ? 'credit' : 'credits'}</span></>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'count-label')).toEqual([])
  })
})

describe('toast-shape', () => {
  const HOOK = 'apps/sim/app/workspace/[workspaceId]/w/hooks/toast-failed-items.ts'

  it('flags an N of M toast that is not a warning, and a sentence-shaped success title', () => {
    const source = [
      "toast.error(`Couldn't export ${failed} of ${total} items`, { description })",
      'toast.success(`${moved} of ${total} files moved`)',
      "toast.success('Sharing is now on')",
      'toast.success(`${name} has been deleted`)',
    ].join('\n')
    expect(lines(HOOK, source, 'toast-shape')).toEqual([1, 2, 3, 4])
  })

  it('leaves a partial-result warning, past-participle titles and other templates alone', () => {
    const source = [
      "toast.warning(`Couldn't export ${failed} of ${total} items`, { description })",
      "toast.success('Account disconnected')",
      'toast.success(`${count} rows copied`)',
      "toast.error(`Couldn't load ${noun} of type ${kind}x`)",
    ].join('\n')
    expect(hits(HOOK, source, 'toast-shape')).toEqual([])
  })
})

describe('hand-rolled-state', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a muted No … line and a ResourceLoadError rebuilt from one query', () => {
    const source = [
      "const a = <p className='px-2 text-sm text-[var(--text-muted)]'>No workflows use this block</p>",
      "const b = <div className={cn('text-[var(--text-muted)]', inset)}>No files yet</div>",
      'const c = <ResourceLoadError message="Couldn\'t load recents" isRetrying={failed.isFetching} onRetry={() => void failed.refetch()} />',
      'const d = <ResourceLoadError message={msg} isRetrying={q.isFetching} onRetry={q.refetch} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hand-rolled-state')).toEqual([1, 2, 3, 4])
  })

  it('leaves EmptyLine, other text, combined retries and the QueryLoadError module alone', () => {
    const source = [
      'const a = <EmptyLine>No files yet</EmptyLine>',
      "const b = <span className='text-[var(--text-muted)]'>No access</span>",
      "const c = <p className='text-[var(--text-error)]'>No connection</p>",
      'const d = <ResourceLoadError message={msg} isRetrying={a.isFetching || b.isFetching} onRetry={() => { void a.refetch(); void b.refetch() }} />',
      'const e = <ResourceLoadError message={msg} isRetrying={read.isRetrying} onRetry={read.refetch} />',
      'const f = <ResourceLoadError message={msg} isRetrying={other.isFetching} onRetry={q.refetch} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-state')).toEqual([])
    const own =
      'const a = <ResourceLoadError message={m} isRetrying={query.isFetching} onRetry={() => void query.refetch()} />'
    expect(
      hits('apps/sim/components/resource-states/query-load-error.tsx', own, 'hand-rolled-state')
    ).toEqual([])
  })

  it('flags a disabled DropdownMenuItem that only holds text: a menu empty line', () => {
    const source = [
      'const a = <DropdownMenuItem disabled>No workspaces available</DropdownMenuItem>',
      'const b = <DropdownMenuItem disabled={true}>{emptyLabel}</DropdownMenuItem>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hand-rolled-state')).toEqual([1, 2])
  })

  it('leaves a disabled command, a row with a mark, DropdownMenuEmpty and a computed disabled alone', () => {
    const source = [
      "const a = <DropdownMenuItem disabled onSelect={run} disabledReason='Read only'>Run</DropdownMenuItem>",
      'const b = <DropdownMenuItem disabled><OverflowText label={name} /></DropdownMenuItem>',
      'const c = <DropdownMenuItem disabled>{pinned && <PinnedGlyph />}</DropdownMenuItem>',
      'const d = <DropdownMenuEmpty>No workspaces available</DropdownMenuEmpty>',
      'const e = <DropdownMenuItem disabled={busy}>Saving</DropdownMenuItem>',
      'const f = <DropdownMenuItem disabled asChild><a href={url}>Open</a></DropdownMenuItem>',
      'const g = <DropdownMenuItem disabled {...item}>Rename</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-state')).toEqual([])
  })
})

describe('plain toast({ message }) calls', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('holds the message to the toast title rules, by its variant', () => {
    const source = [
      "toast({ message: 'Failed to save', variant: 'error' })",
      "toast({ message: 'Key created.' })",
      "toast({ message: 'Saved!', variant: 'success' })",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3])
    expect(
      hits(COMPONENT, "toast({ message: \"Couldn't save key\", variant: 'error' })", 'ui-copy')
    ).toEqual([])
  })

  it('reads its shape and a hand-rolled error description', () => {
    const shapes = [
      "toast({ message: 'Sharing is now on', variant: 'success' })",
      'toast({ message: `${moved} of ${total} files moved` })',
      'toast({ message: `${moved} of ${total} files moved`, variant: "warning" })',
    ].join('\n')
    expect(lines(COMPONENT, shapes, 'toast-shape')).toEqual([1, 2])
    const helper =
      "toast({ message: \"Couldn't save\", variant: 'error', description: getUserFacingErrorMessage(error, '') })"
    expect(lines(COMPONENT, helper, 'toast-error-helper')).toEqual([1])
  })
})

describe('ui-copy failure articles', () => {
  it("flags Couldn't <verb> the/a/an/that/this/your anywhere in apps/sim outside public pages", () => {
    const source = [
      'toastError("Couldn\'t load the changelog", error)',
      'const a = <QueryLoadError fallback="Couldn\'t open a terminal" />',
      "const b = getUserFacingErrorMessage(error, `Couldn't verify the ${label} connection`)",
      "const c = <p>Couldn't load your workspaces</p>",
      'throw new Error("Couldn\'t show that password")',
      'const d = "Couldn\'t load this run"',
      'const e = "Couldn\'t import from that browser"',
      'setError({ title: "Couldn\'t reconnect to the response" })',
      'const f = "Couldn\'t start syncing your files"',
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', source, 'ui-copy')
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(
      lines(
        'apps/sim/lib/knowledge/service.ts',
        'const m = "Couldn\'t confirm the state"',
        'ui-copy'
      )
    ).toEqual([1])
  })

  it('leaves the bare noun, public pages and tests alone', () => {
    const copy = 'const a = "Couldn\'t load the changelog. Try again."'
    const bare = [
      'toastError("Couldn\'t load changelog", error)',
      'const a = "Couldn\'t import from browser"',
      'const b = "Couldn\'t connect to server in the background"',
    ].join('\n')
    expect(hits('apps/sim/app/workspace/[workspaceId]/files/files.tsx', bare, 'ui-copy')).toEqual(
      []
    )
    expect(hits('apps/sim/app/unsubscribe/unsubscribe.tsx', copy, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/app/workspace/files.test.tsx', copy, 'ui-copy')).toEqual([])
  })
})

describe('ui-copy gate', () => {
  it('opens on any case of the wording it flags case-insensitively', () => {
    const source = 'const a = <p>Saved SUCCESSFULLY</p>'
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', source, 'ui-copy')
    ).toEqual([1])
  })

  it('opens on a JSX apostrophe written as an HTML entity, alone in its source', () => {
    for (const source of [
      'const a = <p>Couldn&apos;t load the changelog</p>',
      'const a = <p>Couldn&#39;t load the changelog</p>',
      'const a = <Hint title="Couldn&#039;t load your runs" />',
      'const a = <p>Couldn&#x27;t load this run</p>',
    ]) {
      expect(
        lines('apps/sim/app/workspace/[workspaceId]/files/files.tsx', source, 'ui-copy')
      ).toEqual([1])
    }
  })
})

describe('hand-rolled-state loading and destructured reads', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a Spinner with an sr-only label as a status, and a load error from destructured fields', () => {
    const source = [
      "const a = <span role='status'><Spinner /><span className='sr-only'>Loading</span></span>",
      "const b = <p role='status' className='mt-2'>",
      '  <Spinner />',
      "  <span className='sr-only'>Loading run…</span>",
      '</p>',
      'const { error, refetch, isFetching } = useThing(id)',
      'const c = <ResourceLoadError message={m} isRetrying={isFetching} onRetry={() => refetch()} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hand-rolled-state')).toEqual([1, 2, 7])
  })

  it('leaves a status with visible text, LoadingStatus itself and fields of two queries alone', () => {
    const source = [
      "const a = <span role='status'><Spinner />Saving</span>",
      "const b = <span role='status'><Spinner /><span className='sr-only'>Loading</span><X /></span>",
      'const { refetch } = useOne(id)',
      'const { isFetching } = useTwo(id)',
      'const c = <ResourceLoadError message={m} isRetrying={isFetching} onRetry={refetch} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-state')).toEqual([])
    const own =
      "export const L = () => <span role='status'><Spinner /><span className='sr-only'>x</span></span>"
    expect(hits('apps/sim/components/ui/loading-status.tsx', own, 'hand-rolled-state')).toEqual([])
  })
  it('flags fields destructured from a variable that holds the query hook', () => {
    const source = [
      'const q = useThing(id)',
      'const { refetch, isFetching } = q',
      'const c = <ResourceLoadError message={m} isRetrying={isFetching} onRetry={() => void refetch()} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hand-rolled-state')).toEqual([3])
  })

  it('leaves fields of two query variables, or of a variable not bound to a call, alone', () => {
    const source = [
      'const one = useOne(id)',
      'const two = useTwo(id)',
      'const { refetch } = one',
      'const { isFetching } = two',
      'const a = <ResourceLoadError message={m} isRetrying={isFetching} onRetry={refetch} />',
      'const { refetch: r, isFetching: f } = props.query',
      'const b = <ResourceLoadError message={m} isRetrying={f} onRetry={r} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-state')).toEqual([])
  })
})

describe('product copy in the extension and desktop shells', () => {
  const SHELLS = [
    'apps/sim/app/extension/sign-in.tsx',
    'apps/extension/src/site-access.tsx',
    'apps/desktop/src/renderer/credential-picker/index.tsx',
  ]

  it('holds the extension pages and both shells to copy-period, client-error-copy and failure articles', () => {
    for (const file of SHELLS) {
      expect(
        hits(
          file,
          "const a = <Notice description='Ask your admin to turn on Links.' />",
          'copy-period'
        )
      ).toHaveLength(1)
      expect(
        hits(file, "throw new Error('The page didn\\'t respond.')", 'client-error-copy')
      ).toHaveLength(1)
      expect(hits(file, 'const a = "Couldn\'t read the selection"', 'ui-copy')).toHaveLength(1)
    }
  })

  it('leaves shell tests and the desktop main process alone', () => {
    const source = "const a = <Notice description='Ask your admin to turn on Links.' />"
    expect(hits('apps/extension/src/site-access.test.tsx', source, 'copy-period')).toEqual([])
    expect(hits('apps/desktop/src/main/updater.ts', source, 'copy-period')).toEqual([])
  })
})

describe('column-header', () => {
  const COLUMNS = 'apps/sim/app/workspace/[workspaceId]/files/file-columns.ts'

  it('flags a shared column id headed differently, in a const or a list', () => {
    const source = [
      "const OWNER = { id: 'owner', header: 'Created by' }",
      'export const COLUMNS = [',
      "  { id: 'name', header: 'Title' },",
      "  { id: 'updated', header: 'Modified', dropOrder: 2 },",
      ']',
    ].join('\n')
    expect(hits(COLUMNS, source, 'column-header')).toEqual([
      "owner 'Created by' → 'Owner'",
      "name 'Title' → 'Name'",
      "updated 'Modified' → 'Last updated'",
    ])
  })

  it('leaves the shared headers, other ids and files outside app/ alone', () => {
    const source = [
      "export const COLUMNS = [{ id: 'name', header: 'Name' }, { id: 'owner', header: 'Owner' }]",
      "const TITLE = { id: 'title', header: 'Name' }",
      "const UPDATED = { id: 'updated', header: 'Last updated' }",
    ].join('\n')
    expect(hits(COLUMNS, source, 'column-header')).toEqual([])
    const renamed = "const A = { id: 'owner', header: 'Created by' }"
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/files/files.tsx', renamed, 'column-header')
    ).toEqual([])
    expect(hits('apps/sim/lib/table/columns.ts', renamed, 'column-header')).toEqual([])
  })
})

describe('empty-line-action', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/components/results.tsx'

  it('flags a control, link or handler inside an EmptyLine', () => {
    const source = [
      'const a = (',
      '  <EmptyLine>',
      "    <span role='status'>No connected apps for this search</span>",
      "    <ChipLink variant='border-shadow' href='/integrations'>Connect apps</ChipLink>",
      '  </EmptyLine>',
      ')',
      'const b = <EmptyLine>No files yet <Chip onClick={upload}>Upload</Chip></EmptyLine>',
      "const c = <EmptyLine>No keys yet. <a href='/docs'>Read the docs</a></EmptyLine>",
      'const d = <EmptyLine>No runs <span onClick={retry}>again</span></EmptyLine>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'empty-line-action')).toEqual([
      '<EmptyLine> holds <ChipLink>',
      '<EmptyLine> holds <Chip>',
      '<EmptyLine> holds <a>',
      '<EmptyLine> holds <span>',
    ])
  })

  it('leaves an EmptyLine of text or a status span alone', () => {
    const source = [
      'const a = <EmptyLine>No files yet</EmptyLine>',
      "const b = <EmptyLine><span role='status'>No matching tables</span></EmptyLine>",
      "const c = <EmptyLine inset='page'>No {noun} yet <strong>{name}</strong></EmptyLine>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'empty-line-action')).toEqual([])
  })
})

describe('busy-reason-literal', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/settings/keys.tsx'
  const CHIP_MODAL = 'packages/emcn/src/components/chip-modal/chip-modal.tsx'

  it('flags the busy reason retyped in a prop, a local const or a template', () => {
    const source = [
      "const BUSY_REASON = 'Wait for the current change to finish'",
      "const a = <Chip disabledReason='Wait for the current change to finish' />",
      'const b = saving ? `Wait for the current change to finish` : undefined',
    ].join('\n')
    expect(lines(COMPONENT, source, 'busy-reason-literal')).toEqual([1, 2, 3])
    expect(hits(CHIP_MODAL, source, 'busy-reason-literal')).toHaveLength(3)
  })

  it('flags a second exported definition, in its module or any other', () => {
    const elsewhere = "export const SAVING_REASON = 'Wait for the current change to finish'"
    expect(lines(COMPONENT, elsewhere, 'busy-reason-literal')).toEqual([1])
    const sameName = "export const BUSY_DISABLED_REASON = 'Wait for the current change to finish'"
    expect(lines(COMPONENT, sameName, 'busy-reason-literal')).toEqual([1])
    expect(lines(CHIP_MODAL, elsewhere, 'busy-reason-literal')).toEqual([1])
  })

  it('leaves its one definition, other reasons and tests alone', () => {
    const source = [
      "export const BUSY_DISABLED_REASON = 'Wait for the current change to finish'",
      "const a = <Chip disabledReason='Wait for the current import to finish' />",
      '// Wait for the current change to finish',
    ].join('\n')
    expect(hits(CHIP_MODAL, source, 'busy-reason-literal')).toEqual([])
    const retyped = "const a = 'Wait for the current change to finish'"
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/settings/keys.test.tsx',
        retyped,
        'busy-reason-literal'
      )
    ).toEqual([])
  })
})

describe('selection-summary', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/tables/[tableId]/components/run.tsx'

  it('flags a count summary handed to a picker trigger, through a local too', () => {
    const source = [
      'const a = <ChipCombobox overlayContent={<span>{deps.length === 0 ? "Pick" : `${deps.length} selected`}</span>} />',
      'const b = <ChipDropdown displayLabel={`${value.length} selected`} />',
      'const label = useMemo(() => (ids.length > 1 ? `${ids.length} selected` : ids[0]), [ids])',
      'const c = <Combobox overlayLabel={label} />',
      'const props = { overlayContent: <span>{count} selected</span> }',
    ].join('\n')
    expect(lines(COMPONENT, source, 'selection-summary')).toEqual([1, 2, 3, 5])
  })

  it('reads the trigger text a name holds where it is used, not a same-named local elsewhere', () => {
    const source = [
      'function Picker() {',
      '  const label = ids.length > 1 ? `${ids.length} selected` : ids[0]',
      '  return <Combobox overlayLabel={label} />',
      '}',
      'function Bar() {',
      '  const label = `${count} selected`',
      '  return <span>{label}</span>',
      '}',
      'function Named({ label }: { label: string }) {',
      '  return <ChipDropdown displayLabel={label} />',
      '}',
      'function Nested() {',
      '  const label = names[0]',
      '  if (open) {',
      '    const label = `${rows.length} selected`',
      '    return <span>{label}</span>',
      '  }',
      '  return <Combobox overlayLabel={label} />',
      '}',
    ].join('\n')
    expect(lines(COMPONENT, source, 'selection-summary')).toEqual([2])
  })

  it('flags a count with a plural noun and selected anywhere in a UI module', () => {
    const source = 'function serversLabel(n: number) { return `${n} servers selected` }'
    expect(hits(COMPONENT, source, 'selection-summary')).toEqual(['<n> servers selected'])
  })

  it('leaves selection bars, other trigger text, emcn and non-UI modules alone', () => {
    const bar = [
      'const label = `${formatCount(selectedCount)} selected`',
      'const el = <span>{formatCount(count)} selected</span>',
      'const chip = <Chip label={`${countLabel(cells, "cell")} selected`} />',
      'const picker = <ChipCombobox overlayContent={selectedNames} overlayLabel="All selected" />',
      'const warning = `${running.length} selected terminals have a running process`',
      'const status = `${name} is selected`',
      'const past = `${name} was selected`',
      'const d = <ChipDropdown displayLabel={`${name} has selected`} />',
    ].join('\n')
    expect(hits(COMPONENT, bar, 'selection-summary')).toEqual([])
    const trigger = 'const d = <ChipDropdown displayLabel={`${value.length} selected`} />'
    expect(
      hits(
        'packages/emcn/src/components/chip-dropdown/chip-dropdown.tsx',
        trigger,
        'selection-summary'
      )
    ).toEqual([])
    const noun = 'const a = `${n} servers selected`'
    expect(hits('apps/sim/lib/mcp/servers.ts', noun, 'selection-summary')).toEqual([])
  })
})
