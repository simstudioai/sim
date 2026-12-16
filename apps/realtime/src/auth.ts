import { createVerifyAuth } from '@sim/auth/verify'
import { env, getBaseUrl } from '@/env'

export const auth = createVerifyAuth({
  secret: env.BETTER_AUTH_SECRET,
  baseURL: getBaseUrl(),
})
