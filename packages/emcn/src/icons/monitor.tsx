import type { SVGProps } from 'react'

/**
 * Monitor icon component - the computer the desktop app runs on
 * @param props - SVG properties including className, fill, etc.
 */
export function Monitor(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns='http://www.w3.org/2000/svg'
      width='24'
      height='24'
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.55'
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
      {...props}
    >
      <rect x='2' y='3' width='20' height='14' rx='2.5' />
      <path d='M8 21h8M12 17v4' />
    </svg>
  )
}
