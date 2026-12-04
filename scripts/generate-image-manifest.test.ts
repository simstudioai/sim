import { describe, expect, it } from 'vitest'
import {
  collectImages,
  mergeImageEntries,
  pairSources,
  parseSandboxImageReferences,
  sandboxImageEntries,
} from './generate-image-manifest'

describe('collectImages', () => {
  it('finds images across every container key a pod spec can use', () => {
    const images = collectImages([
      {
        kind: 'Deployment',
        spec: {
          template: {
            spec: {
              initContainers: [{ image: 'ghcr.io/simstudioai/migrations:v1' }],
              containers: [{ image: 'ghcr.io/simstudioai/simstudio:v1' }],
              ephemeralContainers: [{ image: 'busybox:1.36' }],
            },
          },
        },
      },
    ])

    expect(images).toEqual([
      'busybox:1.36',
      'ghcr.io/simstudioai/migrations:v1',
      'ghcr.io/simstudioai/simstudio:v1',
    ])
  })

  it('reaches containers nested below a workload wrapper', () => {
    const images = collectImages([
      {
        kind: 'CronJob',
        spec: {
          jobTemplate: {
            spec: { template: { spec: { containers: [{ image: 'curlimages/curl:8.5.0' }] } } },
          },
        },
      },
    ])

    expect(images).toEqual(['curlimages/curl:8.5.0'])
  })
})

describe('collectImages sandbox references', () => {
  it('reads the sandbox images the chart hands the app, as it resolves their registry', () => {
    const images = collectImages([
      {
        kind: 'Deployment',
        spec: {
          template: {
            spec: {
              containers: [
                {
                  image: 'ghcr.io/simstudioai/simstudio:v1',
                  env: [
                    { name: 'SANDBOX_K8S_IMAGE_REGISTRY', value: 'ghcr.io' },
                    {
                      name: 'SANDBOX_K8S_MOTHERSHIP_IMAGE',
                      value: 'ghcr.io/simstudioai/copilot-sandbox-shell:main-REPLACE',
                    },
                    { name: 'SANDBOX_K8S_DOC_IMAGE', valueFrom: { secretKeyRef: {} } },
                  ],
                },
              ],
            },
          },
        },
      },
    ])

    expect(images).toEqual([
      'ghcr.io/simstudioai/copilot-sandbox-shell:main-REPLACE',
      'ghcr.io/simstudioai/simstudio:v1',
    ])
  })
})

describe('pairSources', () => {
  it('strips the sentinel registry so the mirror path is what the chart resolves to', () => {
    const paired = pairSources(
      ['ghcr.io/simstudioai/simstudio:v1', 'redis:7-alpine'],
      ['mirror.invalid/simstudioai/simstudio:v1', 'mirror.invalid/redis:7-alpine']
    )

    // ghcr.io is the default registry and is replaced, so it must not survive.
    expect(paired).toEqual([
      { source: 'ghcr.io/simstudioai/simstudio:v1', mirror: 'simstudioai/simstudio:v1' },
      { source: 'redis:7-alpine', mirror: 'redis:7-alpine' },
    ])
  })

  it('fails when a source has no mirrored counterpart', () => {
    expect(() => pairSources(['redis:7-alpine'], [])).toThrow(/renders disagree/)
  })

  it('refuses to guess when two images share a name and tag', () => {
    // Last-write-wins would hand one image the other's mirror path — the silent
    // mis-mirror this inventory exists to prevent.
    expect(() =>
      pairSources(
        ['ghcr.io/simstudioai/redis:7-alpine', 'redis:7-alpine'],
        ['mirror.invalid/simstudioai/redis:7-alpine', 'mirror.invalid/redis:7-alpine']
      )
    ).toThrow(/share the name and tag/)
  })
})

describe('sandboxImageEntries', () => {
  it('mirrors a run-time sandbox image under its path without the registry host, as the app moves it', () => {
    expect(
      sandboxImageEntries([
        'ghcr.io/simstudioai/sandbox-function:d605a15fb5b0a189',
        'docker.io/simstudioai/copilot-sandbox-shell:main-REPLACE',
      ])
    ).toEqual([
      {
        source: 'ghcr.io/simstudioai/sandbox-function:d605a15fb5b0a189',
        mirror: 'simstudioai/sandbox-function:d605a15fb5b0a189',
      },
      {
        source: 'docker.io/simstudioai/copilot-sandbox-shell:main-REPLACE',
        mirror: 'simstudioai/copilot-sandbox-shell:main-REPLACE',
      },
    ])
  })

  it('refuses a reference without a registry host rather than dropping its namespace', () => {
    expect(() => sandboxImageEntries(['simstudioai/sandbox-agent:abc'])).toThrow(/registry host/)
  })
})

describe('mergeImageEntries', () => {
  it('sorts rendered and run-time images into one list by source', () => {
    const merged = mergeImageEntries(
      [{ source: 'redis:7-alpine', mirror: 'redis:7-alpine' }],
      [{ source: 'ghcr.io/simstudioai/sandbox-pi:1', mirror: 'simstudioai/sandbox-pi:1' }]
    )
    expect(merged.map((entry) => entry.source)).toEqual([
      'ghcr.io/simstudioai/sandbox-pi:1',
      'redis:7-alpine',
    ])
  })

  it('refuses an image listed by both the chart and the sandbox inventory', () => {
    const entry = { source: 'ghcr.io/simstudioai/sandbox-pi:1', mirror: 'simstudioai/sandbox-pi:1' }
    expect(() => mergeImageEntries([entry], [entry])).toThrow(/listed twice/)
  })
})

describe('parseSandboxImageReferences', () => {
  it('reads every reference the app pins', () => {
    expect(
      parseSandboxImageReferences(
        '{"function": "ghcr.io/simstudioai/sandbox-function:a", "agent": "ghcr.io/simstudioai/sandbox-agent:b"}'
      )
    ).toEqual(['ghcr.io/simstudioai/sandbox-function:a', 'ghcr.io/simstudioai/sandbox-agent:b'])
  })

  it.each([
    ['an empty map', '{}'],
    ['a non-string reference', '{"function": 1}'],
    ['an array', '["ghcr.io/simstudioai/sandbox-function:a"]'],
  ])('refuses %s rather than publishing an inventory without the sandbox images', (_, json) => {
    expect(() => parseSandboxImageReferences(json)).toThrow(/images.generated.json/)
  })
})
