import { redirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

/**
 * Enterprise owner-claim links sent before offers replaced them. The claim became an offer with
 * the same id and the same token, so the link carries straight over. Remove in SIM-941.
 */
export default async function EnterpriseOwnerClaimRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const token = Array.isArray(query.token) ? query.token.at(-1) : query.token
  redirect(
    `/offers/claim/${encodeURIComponent(id)}${token ? `?token=${encodeURIComponent(token)}` : ''}`
  )
}
