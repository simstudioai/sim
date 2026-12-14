import { describe, expect, it } from 'vitest'
import { createBunKubernetesTransport } from '@/lib/execution/remote-sandbox/kubernetes/bun-tls'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'

describe('createBunKubernetesTransport', () => {
  it('refuses a proxy Bun cannot use without repeating its credentials', async () => {
    const client = await import('@kubernetes/client-node')
    const config = new client.KubeConfig()
    config.loadFromOptions({
      clusters: [
        {
          name: 'cluster',
          server: 'https://kubernetes.example:6443',
          proxyUrl: 'socks5://sim:proxy-password@proxy.example:1080',
        },
      ],
      users: [{ name: 'sim', token: 'service-account-token' }],
      contexts: [{ name: 'sim', cluster: 'cluster', user: 'sim' }],
      currentContext: 'sim',
    })
    const create = () => createBunKubernetesTransport(config, client)
    expect(create).toThrow(KubernetesSandboxConfigError)
    expect(create).toThrow('"socks5" scheme')
    expect(create).not.toThrow('proxy-password')
  })
})
