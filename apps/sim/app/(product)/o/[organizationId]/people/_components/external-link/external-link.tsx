import { Button } from '@sim/emcn/button'

interface ExternalLinkProps {
  href: string
  children: string
}

export function ExternalLink({ href, children }: ExternalLinkProps) {
  return (
    <div>
      <Button size='sm' href={href}>
        {children}
      </Button>
    </div>
  )
}
