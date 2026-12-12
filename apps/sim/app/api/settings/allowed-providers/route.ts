import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAllProviderIds } from '@/providers/utils'

export const GET = withRouteHandler(async () => {
  const session = await getSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  return NextResponse.json({
    blacklistedProviders: getAllProviderIds().filter(isModelProviderHidden),
  })
})
