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

  it('covers UI modules only: not app/api, lib, ee server folders or tests', () => {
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

  it('leaves the shared formatters, number formats and non-UI modules alone', () => {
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
})
