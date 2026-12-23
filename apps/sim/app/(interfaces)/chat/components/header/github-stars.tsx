import { GithubIcon } from '@/components/icons'
import { getGitHubStars } from '@/lib/github/stars'

/**
 * The open-source link in a deployed chat's header. Rendered on the server from the process-wide
 * cached count, so a page view costs no request of its own; stream it in under a Suspense boundary.
 */
export async function GitHubStarsLink() {
  const starCount = await getGitHubStars()
  return (
    <a
      href='https://github.com/simstudioai/sim'
      target='_blank'
      rel='noopener noreferrer'
      className='hidden items-center gap-2 text-sm text-[var(--text-muted)] transition-colors md:flex hover-hover:text-[var(--text-primary)]'
      aria-label={`GitHub repository - ${starCount} stars`}
    >
      <GithubIcon className='size-4' aria-hidden='true' />
      <span>{starCount}</span>
    </a>
  )
}
