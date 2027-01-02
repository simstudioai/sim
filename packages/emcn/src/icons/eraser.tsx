import type { SVGProps } from 'react'

/**
 * Eraser icon component - an eraser tilted over its baseline, for clearing content without deleting it
 * @param props - SVG properties including className, fill, etc.
 */
export function Eraser(props: SVGProps<SVGSVGElement>) {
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
      <path d='M5.63 17.13L1.86 13.36C0.99 12.49 0.99 11.18 1.86 10.39L10.26 1.99C11.14 1.11 12.45 1.11 13.24 1.99L18.14 6.89C19.01 7.76 19.01 9.08 18.14 9.86L10.88 17.13' />
      <path d='M18.75 17.13H5.63' />
      <path d='M3.88 8.38L11.75 16.25' />
    </svg>
  )
}
