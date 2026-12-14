import { stripe } from '@better-auth/stripe'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import Stripe from 'stripe'
import { beforeEach, describe, expect, it } from 'vitest'

const BASE_URL = 'https://sim.test'
const OWN_CUSTOMER_ID = 'cus_own'
const OTHER_CUSTOMER_ID = 'cus_other'
const EMAIL = 'stripe-customer-binding@example.com'

type Database = Record<string, Record<string, unknown>[]>

/** Answers the plugin's customer search with no match, and every other request with Sim's customer. */
async function answerStripeRequest(input: RequestInfo | URL) {
  return String(input).includes('/customers/search')
    ? Response.json({ object: 'search_result', data: [], has_more: false })
    : Response.json({ object: 'customer', id: OWN_CUSTOMER_ID, email: EMAIL })
}

function createAuth(database: Database) {
  const stripeClient = new Stripe('sk_test_isolated', {
    httpClient: Stripe.createFetchHttpClient(answerStripeRequest),
  })
  return betterAuth({
    baseURL: BASE_URL,
    secret: 'isolated-stripe-customer-binding-secret-123456789',
    database: memoryAdapter(database),
    emailAndPassword: { enabled: true },
    logger: { disabled: true },
    plugins: [
      stripe({
        stripeClient,
        stripeWebhookSecret: 'whsec_isolated',
        createCustomerOnSignUp: true,
        subscription: { enabled: true, plans: [] },
      }),
    ],
  })
}

describe('Stripe customer binding with the installed Stripe plugin', () => {
  let database: Database
  let auth: ReturnType<typeof createAuth>

  beforeEach(() => {
    database = { user: [], session: [], account: [], verification: [], subscription: [] }
    auth = createAuth(database)
  })

  function post(path: string, body: object, cookie = '') {
    return auth.handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE_URL, Cookie: cookie },
        body: JSON.stringify(body),
      })
    )
  }

  function signUp(extra: object = {}) {
    return post('/sign-up/email', {
      email: EMAIL,
      name: 'Stripe customer binding',
      password: 'isolated-user-password-123456789',
      ...extra,
    })
  }

  it('refuses a customer named in a profile update and keeps the one Sim assigned', async () => {
    const signedUp = await signUp()
    const cookie = signedUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    expect(database.user[0]).toMatchObject({ stripeCustomerId: OWN_CUSTOMER_ID })

    const refused = await post('/update-user', { stripeCustomerId: OTHER_CUSTOMER_ID }, cookie)
    expect(refused.status).toBe(400)

    const renamed = await post('/update-user', { name: 'Renamed', stripeCustomerId: null }, cookie)
    expect(renamed.status).toBe(200)
    expect(database.user[0]).toMatchObject({ name: 'Renamed', stripeCustomerId: OWN_CUSTOMER_ID })
  })

  it('refuses a sign-up that names a customer', async () => {
    const response = await signUp({ stripeCustomerId: OTHER_CUSTOMER_ID })

    expect(response.status).toBe(400)
    expect(database.user).toEqual([])
  })
})
