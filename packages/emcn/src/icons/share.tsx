import type { SVGProps } from 'react'

/**
 * Share icon component - three linked nodes, for opening a record to someone else
 * @param props - SVG properties including className, fill, etc.
 */
export function Share(props: SVGProps<SVGSVGElement>) {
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
      <circle cx='16' cy='3.5' r='2.75' />
      <circle cx='4' cy='10' r='2.75' />
      <circle cx='16' cy='16.5' r='2.75' />
      <path d='M6.42 11.31L13.58 15.19M13.58 4.81L6.42 8.69' />
    </svg>
  )
}
