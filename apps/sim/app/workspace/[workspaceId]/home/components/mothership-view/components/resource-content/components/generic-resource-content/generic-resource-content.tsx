import { EmptyLine } from '@sim/emcn'

/** The panel for a `generic` resource, which carries no content of its own. */
export function GenericResourceContent() {
  return (
    <div className='h-full px-4 py-2.5 md:px-page-inline'>
      <EmptyLine>No results yet</EmptyLine>
    </div>
  )
}
