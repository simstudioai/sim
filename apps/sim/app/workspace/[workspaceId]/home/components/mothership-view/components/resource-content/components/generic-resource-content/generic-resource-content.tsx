import { EmptyLine } from '@sim/emcn'

/** The panel for a `generic` resource, which carries no content of its own. */
export function GenericResourceContent() {
  return (
    <div className='h-full px-12 py-4'>
      <EmptyLine>No results yet</EmptyLine>
    </div>
  )
}
