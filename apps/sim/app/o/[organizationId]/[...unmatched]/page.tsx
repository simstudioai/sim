import { notFound } from 'next/navigation'

/**
 * Unmatched organization paths render the organization's own not-found inside its shell; without
 * this route Next.js falls through to the root not-found, which drops the sidebar.
 */
export default function UnmatchedOrganizationPath() {
  notFound()
}
