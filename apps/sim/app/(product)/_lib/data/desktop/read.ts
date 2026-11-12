'use client'

import { type Dispatch, type SetStateAction, useEffect, useEffectEvent, useState } from 'react'
import { useRouter } from 'next/navigation'
import { getDesktopBridge } from '@/lib/desktop'
import type { DesktopApi } from '@/app/(product)/_lib/data/desktop/model'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface DesktopRead<T> {
  data: T | null
  setData: Dispatch<SetStateAction<T | null>>
  failed: boolean
  retry: () => void
}

/**
 * What a device settings page shows, read from the desktop shell when it opens. Outside a shell that
 * offers the page it sends the viewer to Preferences. A failed read stays apart
 * from a pending one, and `retry` reads again.
 */
export function useDesktopRead<T>(
  read: (bridge: DesktopApi) => Promise<T>,
  offers: (bridge: DesktopApi) => boolean = () => true
): DesktopRead<T> {
  const router = useRouter()
  const generalHref = surfaceHref(useSurfaceScope(), '/settings/general')
  const [data, setData] = useState<T | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const readFrom = useEffectEvent(read)
  const isOffered = useEffectEvent(offers)
  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!bridge || !isOffered(bridge)) {
      router.replace(generalHref)
      return
    }
    let current = true
    readFrom(bridge).then(
      (next) => {
        if (current) setData(next)
      },
      () => {
        if (current) setFailed(true)
      }
    )
    return () => {
      current = false
    }
  }, [router, attempt, generalHref])
  return {
    data,
    setData,
    failed,
    retry: () => {
      setFailed(false)
      setAttempt((value) => value + 1)
    },
  }
}
