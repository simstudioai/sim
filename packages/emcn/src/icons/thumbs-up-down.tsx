import type { SVGProps } from 'react'

/**
 * ThumbsUpDown icon component: an up and a down thumb, for an unrated "Rate" control.
 * @param props - SVG properties including className, fill, etc.
 */
export function ThumbsUpDown(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width='24'
      height='24'
      viewBox='-2.02 -2.03 28.05 28.05'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.8'
      strokeLinecap='round'
      strokeLinejoin='round'
      xmlns='http://www.w3.org/2000/svg'
      aria-hidden='true'
      {...props}
    >
      <path d='M2 7h3v9H2zM5 8l3-6c.5-1 2-.5 2 1v4h3a1.4 1.4 0 0 1 1.4 1.7l-1 5A2 2 0 0 1 11.4 16H5M22 17h-3V8h3zM19 16l-3 6c-.5 1-2 .5-2-1v-3M18 8h-1' />
    </svg>
  )
}
