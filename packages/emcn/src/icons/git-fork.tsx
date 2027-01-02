import type { SVGProps } from 'react'

/**
 * Git fork icon component - one branch splitting from a trunk, for forking a conversation
 * @param props - SVG properties including className, fill, etc.
 */
export function GitFork(props: SVGProps<SVGSVGElement>) {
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
      <circle cx='12' cy='18' r='3' />
      <circle cx='6' cy='6' r='3' />
      <circle cx='18' cy='6' r='3' />
      <path d='M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9' />
      <path d='M12 12v3' />
    </svg>
  )
}
