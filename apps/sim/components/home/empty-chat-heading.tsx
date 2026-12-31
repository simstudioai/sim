import { sectionTitleClassName } from '@sim/emcn'

/** A narrow chat's empty state: "How can I help?" above the composer, at the section title size. */
export function EmptyChatHeading() {
  return (
    <div className='flex flex-1 items-center justify-center px-5'>
      <h1 className={sectionTitleClassName}>How can I help?</h1>
    </div>
  )
}
