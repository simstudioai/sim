import type { SVGProps } from 'react'

interface BF16IconProps extends SVGProps<SVGSVGElement> {}

export function BF16Icon(props: BF16IconProps) {
  return (
    <svg {...props} viewBox='0 0 24 24' fill='none' xmlns='http://www.w3.org/2000/svg'>
      <rect width='24' height='24' rx='5' fill='#111111' />
      <text
        x='12'
        y='15.5'
        textAnchor='middle'
        fill='#FFFFFF'
        fontFamily='ui-monospace, SFMono-Regular, Menlo, monospace'
        fontSize='9.5'
        fontWeight='700'
        letterSpacing='-0.4'
      >
        bf16
      </text>
    </svg>
  )
}
