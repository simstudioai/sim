import { describe, expect, it } from 'vitest'
import {
  isDeploymentShapeSurface,
  shapeEnvVariables,
} from './check-client-boundary-imports'

describe('isDeploymentShapeSurface', () => {
  it.each([
    'app/(auth)/login/login-form.tsx',
    'app/_shell/providers/query-provider.tsx',
    'app/(site)/extension/_organization-conversation/use-organization-conversation.ts',
    'app/(interfaces)/chat/page.tsx',
    'app/(product)/page.tsx',
    'app/(product)/_lib/shared/rows.ts',
    'components/settings/settings-guarded-link.tsx',
    'ee/access-control/search-params.ts',
  ])('covers %s', (file) => {
    expect(isDeploymentShapeSurface(file)).toBe(true)
  })

  it.each([
    'app/api/auth/route.ts',
    'lib/core/config/env-flags.ts',
    'components/icons.tsx',
    'components/settings-search.tsx',
    'lib/ee/license.ts',
  ])('leaves %s to the other rules', (file) => {
    expect(isDeploymentShapeSurface(file)).toBe(false)
  })
})

describe('shapeEnvVariables', () => {
  it('reads the variables behind shape flags, across lines, and none behind other flags', () => {
    const source = [
      "export const isInviteHidden = isTruthy(getEnv('NEXT_PUBLIC_DISABLE_INVITATIONS'))",
      '',
      'export const isSsoEnabled =',
      "  isTruthy(env.SSO_ENABLED) || isTruthy(getEnv('NEXT_PUBLIC_SSO_ENABLED'))",
      '',
      "export const isPublicApiDisabled = isTruthy(getEnv('NEXT_PUBLIC_DISABLE_PUBLIC_API'))",
    ].join('\n')
    expect(shapeEnvVariables(source, new Set(['isInviteHidden', 'isSsoEnabled']))).toEqual([
      'NEXT_PUBLIC_DISABLE_INVITATIONS',
      'NEXT_PUBLIC_SSO_ENABLED',
    ])
  })
})
