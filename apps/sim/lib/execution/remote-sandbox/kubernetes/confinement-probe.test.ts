import { describe, expect, it } from 'vitest'
import { kubeApiPodsUrl } from '@/lib/execution/remote-sandbox/kubernetes/confinement-probe'

describe('kubeApiPodsUrl', () => {
  it('brackets an IPv6 API address, which would otherwise be read as host and port', () => {
    expect(kubeApiPodsUrl('fd00:10:96::1', 443, 'sim-sandboxes')).toBe(
      'https://[fd00:10:96::1]:443/api/v1/namespaces/sim-sandboxes/pods'
    )
  })
})
