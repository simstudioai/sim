import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  ADOPTION_SURFACE_LABELS,
  ADOPTION_SURFACES,
  exportOrganizationAdoptionContract,
  type OrganizationAdoptionMember,
} from '@/lib/api/contracts/organization-adoption'
import { getValidationErrorMessage, parseRequest } from '@/lib/api/server'
import { projectInternalError } from '@/lib/api/server/routes'
import { getSession } from '@/lib/auth'
import { exportOrganizationAdoption } from '@/lib/billing/application/organization-usage/get-organization-adoption'
import { enforceUserRateLimit } from '@/lib/core/rate-limiter/route-helpers'
import { formatCsvValue, toCsvRow } from '@/lib/core/utils/csv'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { adoptionStateOf, type GleanAdoptionMember } from '@/lib/glean/import/adoption'
import type { GleanAdoptionState } from '@/lib/glean/import/ledger'
import { organizationUsageErrorPolicy } from '@/app/api/organizations/[id]/usage/error-policy'

const logger = createLogger('OrganizationAdoptionExportAPI')

const CSV_HEADER = [
  'Name',
  'Email',
  'Department',
  'Days active',
  ...ADOPTION_SURFACES.map((surface) => ADOPTION_SURFACE_LABELS[surface]),
  'Last active in period (UTC)',
]

const GLEAN_IMPORT_CSV_HEADER = [
  'Glean import',
  'Last Glean import (UTC)',
  'Imported from Glean',
  'Failed to import from Glean',
]
const GLEAN_IMPORT_STATE_LABELS: Record<GleanAdoptionState, string> = {
  not_started: 'Not started',
  connected: 'Started',
  imported: 'Imported',
}

/** Empty for someone who left since the members were read. */
function toGleanImportCells(row: GleanAdoptionMember | undefined): string[] {
  if (!row) return GLEAN_IMPORT_CSV_HEADER.map(() => '')
  return [
    GLEAN_IMPORT_STATE_LABELS[adoptionStateOf(row)],
    row.lastImportAt?.toISOString() ?? '',
    String(row.importedCount),
    String(row.failedCount),
  ]
}

/** `formatCsvValue` neutralizes formula injection: names and departments are user-controlled. */
function toCsvLine(row: OrganizationAdoptionMember, extra: string[]): string {
  return toCsvRow([
    formatCsvValue(row.name),
    formatCsvValue(row.email),
    formatCsvValue(row.department ?? ''),
    formatCsvValue(String(row.daysActive)),
    ...ADOPTION_SURFACES.map((surface) => formatCsvValue(String(row.uses[surface]))),
    formatCsvValue(row.lastActiveAt ?? ''),
    ...extra.map((cell) => formatCsvValue(cell)),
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
    const limited = await enforceUserRateLimit('organization-adoption-export', session.user.id)
    if (limited) return limited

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

    const { gleanImports } = result
    const csv = [
      toCsvRow([...CSV_HEADER, ...(gleanImports ? GLEAN_IMPORT_CSV_HEADER : [])]),
      ...result.rows.map((row) =>
        toCsvLine(row, gleanImports ? toGleanImportCells(gleanImports[row.userId]) : [])
      ),
    ].join('\n')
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
    const refusal = projectInternalError(organizationUsageErrorPolicy, error)
    if (refusal) {
      return NextResponse.json(refusal.body, { status: refusal.status, headers: refusal.headers })
    }
    logger.error('Failed to export organization adoption', { error: getErrorMessage(error) })
    return NextResponse.json({ error: 'Failed to export adoption' }, { status: 500 })
  }
})
