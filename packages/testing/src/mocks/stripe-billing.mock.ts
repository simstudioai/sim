import { vi } from 'vitest'

/**
 * An in-memory Stripe for billing integration suites: customers, the sponsorship coupon,
 * products and prices, subscriptions with their schedules, invoices, Checkout sessions and webhook
 * event parsing. It keeps the behaviors production depends on as test-mode Stripe showed them on
 * December 8, 2026:
 *
 * - a subscription's discounts come back as `di_…` ids unless the call expands `discounts`
 *   (`data.discounts` on a list);
 * - a subscription's invoice cannot be deleted, only voided once finalized;
 * - a schedule releases or cancels only while `not_started` or `active`, and a release drops the
 *   subscription's `cancel_at` unless `preserve_cancel_date` is set;
 * - a subscription a schedule manages refuses direct cancelation and item changes;
 * - ids are unique per run, so rows a suite leaves behind never collide with a later test's.
 *
 * Load it from the `vi.mock` factory and import the same singleton in the suite:
 *
 * @example
 * ```ts
 * vi.mock('@/lib/billing/stripe-client', async () => {
 *   const { stripeBillingFake } = await import('@sim/testing/mocks/stripe-billing.mock')
 *   return { requireStripeClient: () => stripeBillingFake, getStripeClient: () => stripeBillingFake }
 * })
 * import { stripeBillingFake as stripeFake } from '@sim/testing/mocks/stripe-billing.mock'
 * beforeEach(() => stripeFake.reset())
 * ```
 */

interface FakeStripeDiscount {
  id: string
  coupon: { id: string } & Record<string, unknown>
}

interface FakeStripeItem {
  id: string
  quantity: number
  current_period_start: number
  current_period_end: number
  price: { id: string; product: string; recurring: { interval: string } }
}

interface FakeStripeSubscription {
  id: string
  object: 'subscription'
  status: string
  customer: string
  metadata: Record<string, string>
  cancel_at: number | null
  cancel_at_period_end: boolean
  canceled_at: number | null
  ended_at: number | null
  trial_end: null
  schedule: string | null
  discounts: FakeStripeDiscount[]
  collection_method: string
  default_payment_method: string | null
  days_until_due: number | null
  items: { data: FakeStripeItem[] }
}

interface FakeStripePhase {
  start_date: number
  end_date?: number
  items: Array<{ price: string; quantity: number }>
  discounts?: Array<{ coupon: string }>
  metadata?: Record<string, string>
  collection_method?: string
  default_payment_method?: string
  billing_cycle_anchor?: string
}

interface FakeStripeSchedule {
  id: string
  subscription: string
  status: 'not_started' | 'active' | 'released' | 'canceled' | 'completed'
  end_behavior: string
  phases: FakeStripePhase[]
  current_phase: { start_date: number; end_date: number | null }
}

interface FakeStripeInvoice {
  id: string
  subscription: string | null
  status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void'
  total: number
  auto_advance?: boolean
  lines: { data: Array<{ period: { start: number; end: number } }> }
}

interface FakeStripePrice {
  id: string
  product: string
  unit_amount: number
  currency?: string
  recurring?: { interval: string; interval_count: number }
  metadata?: Record<string, string>
}

interface FakeStripeSession {
  id: string
  mode: string
  status: string
  customer: string
  metadata: Record<string, string>
  url: string
  success_url?: string
  setup_intent: null | {
    id: string
    status: string
    payment_method: { id: string; type: string; card: { brand: string; last4: string } }
  }
}

interface ExpandParams {
  expand?: string[]
}

const DAY_SECONDS = 86_400

function createStripeBillingFake() {
  const state = {
    customers: [] as Array<{ id: string; email: string; metadata: Record<string, string> }>,
    coupon: null as null | Record<string, unknown>,
    products: [] as Array<Record<string, unknown> & { id: string }>,
    prices: [] as FakeStripePrice[],
    priceKeys: new Map<string, string>(),
    subscriptions: [] as FakeStripeSubscription[],
    schedules: [] as FakeStripeSchedule[],
    invoices: [] as FakeStripeInvoice[],
    sessions: [] as FakeStripeSession[],
  }

  const resets: Array<() => void> = []
  /** A mock whose implementation `reset()` restores, dropping any queued `*Once` behavior. */
  const fake = <A extends unknown[], R>(impl: (...args: A) => R) => {
    const fn = vi.fn(impl)
    resets.push(() => {
      fn.mockReset()
      fn.mockImplementation(impl)
    })
    return fn
  }

  const run = `${Date.now().toString(36)}${process.pid.toString(36)}`
  let sequence = 0
  const nextId = (prefix: string) => `${prefix}_${run}_${++sequence}`
  const now = () => Math.floor(Date.now() / 1000)
  const page = <T>(data: T[]) => ({ data, has_more: false })
  const stripeError = (message: string, code?: string) =>
    Object.assign(new Error(message), code ? { code } : {})

  const findSubscription = (id: string) => {
    const found = state.subscriptions.find((sub) => sub.id === id)
    if (!found) throw stripeError(`No such subscription: ${id}`, 'resource_missing')
    return found
  }
  const findSchedule = (id: string) => {
    const found = state.schedules.find((schedule) => schedule.id === id)
    if (!found) throw stripeError(`No such subscription_schedule: ${id}`, 'resource_missing')
    return found
  }
  const findInvoice = (id: string) => {
    const found = state.invoices.find((invoice) => invoice.id === id)
    if (!found) throw stripeError(`No such invoice: ${id}`, 'resource_missing')
    return found
  }
  /** The subscription as Stripe returns it: discounts are ids unless expanded. */
  const view = (sub: FakeStripeSubscription, expanded: boolean) =>
    expanded ? sub : { ...sub, discounts: sub.discounts.map((discount) => discount.id) }
  /** Stripe unsets a metadata key written as an empty string. */
  const mergeMetadata = (current: Record<string, string>, patch: Record<string, string>) => {
    const next = { ...current }
    for (const [key, value] of Object.entries(patch)) {
      if (value === '') delete next[key]
      else next[key] = value
    }
    return next
  }
  const assertSchedulePending = (schedule: FakeStripeSchedule, action: string) => {
    if (schedule.status !== 'active' && schedule.status !== 'not_started') {
      throw stripeError(
        `You cannot ${action} a subscription schedule that is ${schedule.status}.`,
        'subscription_schedule_invalid_status'
      )
    }
  }

  const stripeBillingFake = {
    state,
    /** Empties every store and restores every method, so nothing one test queued leaks. */
    reset() {
      state.customers = []
      state.coupon = null
      state.products = []
      state.prices = []
      state.priceKeys = new Map()
      state.subscriptions = []
      state.schedules = []
      state.invoices = []
      state.sessions = []
      for (const restore of resets) restore()
    },
    customers: {
      list: fake(async (params: { email: string }) =>
        page(state.customers.filter((customer) => customer.email === params.email))
      ),
      create: fake(async (params: { email: string; metadata: Record<string, string> }) => {
        const customer = { id: nextId('cus'), ...params }
        state.customers.push(customer)
        return customer
      }),
    },
    coupons: {
      retrieve: fake(async () => {
        if (!state.coupon) throw stripeError('No such coupon', 'resource_missing')
        return state.coupon
      }),
      create: fake(async (params: Record<string, unknown>) => {
        state.coupon = { ...params, valid: true }
        return state.coupon
      }),
    },
    products: {
      retrieve: fake(async (id: string) => {
        const found = state.products.find((product) => product.id === id)
        if (!found) throw stripeError(`No such product: ${id}`, 'resource_missing')
        return found
      }),
      create: fake(
        async (params: {
          id: string
          metadata: Record<string, string>
          default_price_data: {
            currency: string
            unit_amount: number
            recurring: { interval: string }
            metadata: Record<string, string>
          }
        }) => {
          const price: FakeStripePrice = {
            id: nextId('price'),
            product: params.id,
            currency: params.default_price_data.currency,
            unit_amount: params.default_price_data.unit_amount,
            recurring: { ...params.default_price_data.recurring, interval_count: 1 },
            metadata: params.default_price_data.metadata,
          }
          state.prices.push(price)
          const product = { id: params.id, metadata: params.metadata, default_price: price }
          state.products.push(product)
          return product
        }
      ),
    },
    prices: {
      list: fake(async (params: { product: string }) =>
        page(state.prices.filter((price) => price.product === params.product))
      ),
      retrieve: fake(async (id: string) => {
        const found = state.prices.find((price) => price.id === id)
        if (!found) throw stripeError(`No such price: ${id}`, 'resource_missing')
        return found
      }),
      create: fake(
        async (
          params: {
            product: string
            unit_amount: number
            currency?: string
            recurring?: { interval: string; interval_count?: number }
          },
          options?: { idempotencyKey?: string }
        ) => {
          const key = options?.idempotencyKey
          const existing = key ? state.prices.find((p) => p.id === state.priceKeys.get(key)) : null
          if (existing) return existing
          const price: FakeStripePrice = {
            id: nextId('price'),
            product: params.product,
            unit_amount: params.unit_amount,
            currency: params.currency,
            ...(params.recurring
              ? {
                  recurring: {
                    interval: params.recurring.interval,
                    interval_count: params.recurring.interval_count ?? 1,
                  },
                }
              : {}),
          }
          state.prices.push(price)
          if (key) state.priceKeys.set(key, price.id)
          return price
        }
      ),
    },
    subscriptions: {
      list: fake(async (params: { customer: string } & ExpandParams) =>
        page(
          state.subscriptions
            .filter((sub) => sub.customer === params.customer)
            .map((sub) => view(sub, params.expand?.includes('data.discounts') ?? false))
        )
      ),
      create: fake(
        async (
          params: {
            customer: string
            items: Array<{ price: string; quantity: number }>
            discounts?: Array<{ coupon: string }>
            cancel_at?: number
            collection_method?: string
            days_until_due?: number
            metadata: Record<string, string>
          } & ExpandParams
        ) => {
          const start = now()
          const item = params.items[0]
          const created: FakeStripeSubscription = {
            id: nextId('sub'),
            object: 'subscription',
            status: 'active',
            customer: params.customer,
            metadata: params.metadata,
            cancel_at: params.cancel_at ?? null,
            cancel_at_period_end: false,
            canceled_at: null,
            ended_at: null,
            trial_end: null,
            schedule: null,
            discounts: (params.discounts ?? []).map((discount) => ({
              id: nextId('di'),
              // An expanded discount carries the whole coupon, as Stripe returns it.
              coupon:
                state.coupon?.id === discount.coupon
                  ? { ...state.coupon, id: discount.coupon }
                  : { id: discount.coupon },
            })),
            collection_method: params.collection_method ?? 'charge_automatically',
            default_payment_method: null,
            days_until_due: params.days_until_due ?? null,
            items: {
              data: [
                {
                  id: nextId('si'),
                  quantity: item.quantity,
                  current_period_start: start,
                  current_period_end: start + 30 * DAY_SECONDS,
                  price: {
                    id: item.price,
                    product:
                      state.prices.find((price) => price.id === item.price)?.product ??
                      'prod_sponsored',
                    recurring: { interval: 'month' },
                  },
                },
              ],
            },
          }
          state.subscriptions.push(created)
          return view(created, params.expand?.includes('discounts') ?? false)
        }
      ),
      retrieve: fake(async (id: string, params?: ExpandParams) =>
        view(findSubscription(id), params?.expand?.includes('discounts') ?? false)
      ),
      update: fake(
        async (
          id: string,
          params: {
            metadata?: Record<string, string>
            cancel_at?: number | null
            cancel_at_period_end?: boolean
            proration_behavior?: string
            items?: Array<{ id: string; quantity?: number }>
          } & ExpandParams
        ) => {
          const sub = findSubscription(id)
          if (
            (params.cancel_at !== undefined || params.cancel_at_period_end !== undefined) &&
            sub.schedule
          ) {
            throw stripeError(
              'You cannot update cancelation behavior on a subscription managed by a subscription schedule.'
            )
          }
          // A schedule owns a managed subscription's items; they change through its phases.
          if (params.items && sub.schedule) {
            throw stripeError(
              'You cannot update items on a subscription managed by a subscription schedule.'
            )
          }
          for (const item of params.items ?? []) {
            if (item.quantity !== undefined) sub.items.data[0].quantity = item.quantity
          }
          if (params.metadata) sub.metadata = mergeMetadata(sub.metadata, params.metadata)
          if (params.cancel_at !== undefined) sub.cancel_at = params.cancel_at
          if (params.cancel_at_period_end !== undefined) {
            sub.cancel_at_period_end = params.cancel_at_period_end
          }
          return view(sub, params.expand?.includes('discounts') ?? false)
        }
      ),
      cancel: fake(async (id: string, _params?: Record<string, unknown>, _options?: unknown) => {
        const sub = findSubscription(id)
        sub.status = 'canceled'
        sub.ended_at = now()
        return view(sub, false)
      }),
    },
    subscriptionSchedules: {
      create: fake(async (params: { from_subscription: string }) => {
        const sub = findSubscription(params.from_subscription)
        if (sub.schedule) throw stripeError('Subscription already has a schedule')
        const start = sub.items.data[0].current_period_start
        const schedule: FakeStripeSchedule = {
          id: nextId('sub_sched'),
          subscription: sub.id,
          status: 'active',
          end_behavior: sub.cancel_at ? 'cancel' : 'release',
          phases: [
            {
              start_date: start,
              ...(sub.cancel_at ? { end_date: sub.cancel_at } : {}),
              items: [{ price: sub.items.data[0].price.id, quantity: sub.items.data[0].quantity }],
              discounts: sub.discounts.map((discount) => ({ coupon: discount.coupon.id })),
            },
          ],
          current_phase: { start_date: start, end_date: sub.cancel_at },
        }
        state.schedules.push(schedule)
        sub.schedule = schedule.id
        return schedule
      }),
      retrieve: fake(async (id: string) => findSchedule(id)),
      update: fake(
        async (id: string, params: { end_behavior: string; phases: FakeStripePhase[] }) => {
          const schedule = findSchedule(id)
          if (schedule.status !== 'active') throw stripeError('Schedule is not active')
          if (params.phases[0]?.start_date !== schedule.current_phase.start_date) {
            throw stripeError('The current phase start date cannot be changed')
          }
          schedule.end_behavior = params.end_behavior
          schedule.phases = params.phases
          schedule.current_phase.end_date = params.phases[0].end_date ?? null
          const sub = findSubscription(schedule.subscription)
          // A schedule that cancels after its last phase ends the subscription then; one that
          // releases leaves it running.
          sub.cancel_at =
            params.end_behavior === 'cancel' ? (params.phases.at(-1)?.end_date ?? null) : null
          return schedule
        }
      ),
      release: fake(async (id: string, params?: { preserve_cancel_date?: boolean }) => {
        const schedule = findSchedule(id)
        assertSchedulePending(schedule, 'release')
        schedule.status = 'released'
        const sub = findSubscription(schedule.subscription)
        sub.schedule = null
        // Without `preserve_cancel_date`, releasing drops the cancellation the schedule had set.
        if (!params?.preserve_cancel_date) sub.cancel_at = null
        return schedule
      }),
      cancel: fake(async (id: string, _params?: Record<string, unknown>) => {
        const schedule = findSchedule(id)
        assertSchedulePending(schedule, 'cancel')
        schedule.status = 'canceled'
        const sub = findSubscription(schedule.subscription)
        sub.schedule = null
        sub.status = 'canceled'
        sub.ended_at = now()
        return schedule
      }),
    },
    invoices: {
      list: fake(async (params: { subscription: string }) =>
        page(state.invoices.filter((invoice) => invoice.subscription === params.subscription))
      ),
      retrieve: fake(async (id: string) => findInvoice(id)),
      finalizeInvoice: fake(async (id: string, params?: { auto_advance?: boolean }) => {
        const invoice = findInvoice(id)
        if (invoice.status !== 'draft') throw stripeError('Only a draft invoice can be finalized')
        invoice.status = invoice.total > 0 ? 'open' : 'paid'
        invoice.auto_advance = params?.auto_advance ?? true
        return invoice
      }),
      voidInvoice: fake(async (id: string) => {
        const invoice = findInvoice(id)
        if (invoice.status !== 'open' && invoice.status !== 'uncollectible') {
          throw stripeError('Only an open or uncollectible invoice can be voided')
        }
        invoice.status = 'void'
        return invoice
      }),
      // Stripe deletes only one-off drafts: a subscription's invoice must be voided.
      del: fake(async (id: string) => {
        const invoice = findInvoice(id)
        if (invoice.status !== 'draft' || invoice.subscription) {
          throw stripeError('Only a one-off draft invoice can be deleted')
        }
        state.invoices = state.invoices.filter((candidate) => candidate.id !== id)
        return { id, deleted: true }
      }),
    },
    /** The Stripe plugin's webhook endpoint reads the event from the body; no signature check. */
    webhooks: {
      constructEventAsync: fake(async (payload: string) => JSON.parse(payload) as unknown),
    },
    checkout: {
      sessions: {
        create: fake(
          async (params: {
            mode: string
            customer: string
            metadata: Record<string, string>
            success_url?: string
          }) => {
            const id = nextId('cs_test')
            const session: FakeStripeSession = {
              id,
              mode: params.mode,
              status: 'open',
              customer: params.customer,
              metadata: params.metadata,
              url: `https://checkout.stripe.test/${id}`,
              success_url: params.success_url,
              setup_intent: null,
            }
            state.sessions.push(session)
            return session
          }
        ),
        retrieve: fake(async (id: string, _params?: ExpandParams) => {
          const found = state.sessions.find((session) => session.id === id)
          if (!found) throw stripeError(`No such checkout.session: ${id}`, 'resource_missing')
          return found
        }),
      },
    },
  }
  return stripeBillingFake
}

/** The fake a suite's `vi.mock` factory and its tests share. */
export const stripeBillingFake = createStripeBillingFake()
