import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  ADOPTION_SURFACES,
  exportOrganizationAdoptionContract,
  type OrganizationAdoptionMember,
} from '@/lib/api/contracts/organization-adoption'
import { getValidationErrorMessage, parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { exportOrganizationAdoption } from '@/lib/billing/application/organization-usage/get-organization-adoption'
import {
  UsageWindowRangeInvertedError,
  UsageWindowRangeTooLargeError,
} from '@/lib/billing/core/usage-analytics'
import { ForbiddenOperationError } from '@/lib/core/application'
import { formatCsvValue, toCsvRow } from '@/lib/core/utils/csv'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { ADOPTION_SURFACE_LABELS } from '@/ee/organization-usage/constants'

const logger = createLogger('OrganizationAdoptionExportAPI')

const CSV_HEADER = toCsvRow([
  'Name',
  'Email',
  'Department',
  'Days active',
  ...ADOPTION_SURFACES.map((surface) => ADOPTION_SURFACE_LABELS[surface]),
  'Last active (UTC)',
])

/** `formatCsvValue` neutralizes formula injection: names and departments are user-controlled. */
function toCsvLine(row: OrganizationAdoptionMember): string {
  return toCsvRow([
    formatCsvValue(row.name),
    formatCsvValue(row.email),
    formatCsvValue(row.department ?? ''),
    formatCsvValue(String(row.daysActive)),
    ...ADOPTION_SURFACES.map((surface) => formatCsvValue(String(row.uses[surface]))),
    formatCsvValue(row.lastActiveAt ?? ''),
  ])
}

/**
 * One CSV row per member over the window. A raw handler rather than a JSON builder: the body is
 * `text/csv`, and `X-Export-Truncated` tells the client when the member list was capped.
 */
export const GET = withRouteHandler(async (request: NextRequest, context) => {
  try {
    const session = await getSession()
    const sessionId = session?.session?.id
    if (!session?.user?.id || !sessionId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const parsed = await parseRequest(exportOrganizationAdoptionContract, request, context, {
      validationErrorResponse: (error) =>
        NextResponse.json(
          { error: getValidationErrorMessage(error, 'Invalid query parameters') },
          { status: 400 }
        ),
    })
    if (!parsed.success) return parsed.response

    const { query, params } = parsed.data
    const result = await exportOrganizationAdoption.execute({
      principal: { kind: 'session', userId: session.user.id, sessionId },
      input: {
        organizationId: params.id,
        preset: query.preset,
        startDate: query.startDate ? new Date(query.startDate) : undefined,
        endDate: query.endDate ? new Date(query.endDate) : undefined,
        timezone: query.timezone,
      },
    })

    const csv = [CSV_HEADER, ...result.rows.map(toCsvLine)].join('\n')
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        // Every member's activity for one organization, behind session auth; never cached.
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="organization-adoption-${params.id}.csv"`,
        ...(result.truncated ? { 'X-Export-Truncated': '1' } : {}),
      },
    })
  } catch (error) {
    if (error instanceof ForbiddenOperationError) {
      return NextResponse.json({ error: error.message }, { status: 403 })
    }
    if (
      error instanceof UsageWindowRangeTooLargeError ||
      error instanceof UsageWindowRangeInvertedError
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    logger.error('Failed to export organization adoption', { error: getErrorMessage(error) })
    return NextResponse.json({ error: 'Failed to export adoption' }, { status: 500 })
  }
})
