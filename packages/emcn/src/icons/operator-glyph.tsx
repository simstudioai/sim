import type { ReactNode, SVGProps } from 'react'

const EQUALS = 'M4.25 7.25H16.25M4.25 12.25H16.25'
const NOT_EQUALS = `${EQUALS}M13.25 3.25L7.25 16.25`
const CONTAINS = 'M4.75 4.25H9.25A5.5 5.5 0 0 1 9.25 15.25H4.75M4.75 9.75H14.75'
const ELEMENT_OF = 'M15.75 4.25H11.25A5.5 5.5 0 0 0 11.25 15.25H15.75M5.75 9.75H15.75'
const GREATER_OR_EQUAL = 'M5.75 2.75L14.75 7.25L5.75 11.75M5.75 15.75H14.75'
const LESS_OR_EQUAL = 'M14.75 2.75L5.75 7.25L14.75 11.75M5.75 15.75H14.75'
const IS_EMPTY = (
  <>
    <circle cx='10.25' cy='9.75' r='5.25' />
    <path d='M14.75 2.75L5.75 16.75' />
  </>
)
const IS_NOT_EMPTY = <path d='M5.75 3.75H14.75V15.75H5.75M7.25 9.75H14.75' />

/**
 * Each filter operator's mathematical notation (=, ≠, ∋, ∌, ⊏, ⊐, >, ≥, <, ≤, ∈, ∉, ∅, ∃, [·]),
 * keyed by both the table filter's and the knowledge base tag filter's operator names.
 */
const OPERATOR_MARKS: Readonly<Record<string, ReactNode>> = {
  eq: <path d={EQUALS} />,
  ne: <path d={NOT_EQUALS} />,
  neq: <path d={NOT_EQUALS} />,
  contains: <path d={CONTAINS} />,
  ncontains: <path d={`${CONTAINS}M13.25 2.25L6.75 17.25`} />,
  not_contains: <path d={`${CONTAINS}M13.25 2.25L6.75 17.25`} />,
  startsWith: <path d='M15.25 4.25H5.75V15.25H15.25' />,
  starts_with: <path d='M15.25 4.25H5.75V15.25H15.25' />,
  endsWith: <path d='M5.25 4.25H14.75V15.25H5.25' />,
  ends_with: <path d='M5.25 4.25H14.75V15.25H5.25' />,
  gt: <path d='M5.75 3.75L14.75 9.75L5.75 15.75' />,
  gte: <path d={GREATER_OR_EQUAL} />,
  lt: <path d='M14.75 3.75L5.75 9.75L14.75 15.75' />,
  lte: <path d={LESS_OR_EQUAL} />,
  in: <path d={ELEMENT_OF} />,
  nin: <path d={`${ELEMENT_OF}M13.75 2.25L7.25 17.25`} />,
  not_in: <path d={`${ELEMENT_OF}M13.75 2.25L7.25 17.25`} />,
  isEmpty: IS_EMPTY,
  empty: IS_EMPTY,
  isNotEmpty: IS_NOT_EMPTY,
  not_empty: IS_NOT_EMPTY,
  between: (
    <>
      <path d='M7.25 3.75H4.75V15.75H7.25M13.25 3.75H15.75V15.75H13.25' />
      <circle cx='10.25' cy='9.75' r='1' fill='currentColor' stroke='none' />
    </>
  ),
}

interface OperatorGlyphProps extends SVGProps<SVGSVGElement> {
  /** A filter operator's value, such as `gte` or `not_contains`; an unknown one draws a filter. */
  operator: string
}

/** The mark a filter's operator picker leads each operator's row with. */
export function OperatorGlyph({ operator, ...props }: OperatorGlyphProps) {
  return (
    <svg
      width='24'
      height='24'
      viewBox='-1 -2 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.55'
      strokeLinecap='round'
      strokeLinejoin='round'
      xmlns='http://www.w3.org/2000/svg'
      aria-hidden='true'
      {...props}
    >
      {OPERATOR_MARKS[operator] ?? <path d='M1.5 4.5H19M5 10.25H15.5M8.25 16H12.25' />}
    </svg>
  )
}
