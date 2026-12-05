import type Stripe from 'stripe'

export interface PaidTerms {
  id: string
  organizationId: string
  priceId: string
  unitAmount: number
  currency: string
  seats: number
  customerId: string
}

export function providerId(value: string | { id?: string } | null | undefined): string | null {
  return typeof value === 'string' ? value : (value?.id ?? null)
}

/** Every mutation is bound to the transition's dedicated customer and exact provider identity. */
export function assertOwned(
  object: { customer: unknown; metadata: Stripe.Metadata | null },
  terms: PaidTerms
) {
  if (
    providerId(object.customer as string | { id: string } | null) !== terms.customerId ||
    object.metadata?.simPaidContinuationId !== terms.id ||
    object.metadata?.simOrganizationId !== terms.organizationId
  )
    throw new Error('Paid continuation provider ownership mismatch')
}

export function metadata(terms: Pick<PaidTerms, 'id' | 'organizationId'>) {
  return { simPaidContinuationId: terms.id, simOrganizationId: terms.organizationId }
}

/** Fetch the configured price, never an amount or price supplied by the client. */
export async function readMonthlyPrice(stripe: Stripe, priceId: string) {
  const price = await stripe.prices.retrieve(priceId)
  if (
    !price.active ||
    price.type !== 'recurring' ||
    price.recurring?.interval !== 'month' ||
    price.recurring.interval_count !== 1 ||
    price.billing_scheme !== 'per_unit' ||
    !price.unit_amount ||
    price.unit_amount < 1 ||
    price.recurring.usage_type !== 'licensed' ||
    price.transform_quantity
  ) {
    throw new Error('Paid continuation requires an active fixed monthly licensed price')
  }
  return { priceId: price.id, unitAmount: price.unit_amount, currency: price.currency }
}

export async function verifySetup(stripe: Stripe, terms: PaidTerms, setupIntentId: string) {
  const setup = await stripe.setupIntents.retrieve(setupIntentId)
  assertOwned(setup, terms)
  if (setup.status !== 'succeeded' || setup.usage !== 'off_session')
    throw new Error('Complete payment method setup before consenting')
  const paymentMethodId = providerId(setup.payment_method)
  if (!paymentMethodId) throw new Error('SetupIntent has no payment method')
  const method = await stripe.paymentMethods.retrieve(paymentMethodId)
  if (providerId(method.customer) !== terms.customerId)
    throw new Error('Payment method customer mismatch')
  return paymentMethodId
}

export async function createPaidStart(
  stripe: Stripe,
  terms: PaidTerms,
  paymentMethodId: string,
  startsAt: Date,
  operationId: string,
  now = new Date(),
  signal?: AbortSignal
) {
  const price = await readMonthlyPrice(stripe, terms.priceId)
  if (price.unitAmount !== terms.unitAmount || price.currency !== terms.currency)
    throw new Error('Price changed; obtain a new quote and consent')
  const common = metadata(terms)
  signal?.throwIfAborted()
  if (startsAt > now) {
    const schedule = await stripe.subscriptionSchedules.create(
      {
        customer: terms.customerId,
        start_date: Math.ceil(startsAt.getTime() / 1000),
        end_behavior: 'release',
        metadata: common,
        default_settings: {
          default_payment_method: paymentMethodId,
          collection_method: 'charge_automatically',
          automatic_tax: { enabled: false },
        },
        phases: [
          {
            items: [{ price: terms.priceId, quantity: terms.seats }],
            iterations: 1,
            metadata: common,
          },
        ],
      },
      { idempotencyKey: `sponsored-paid:${operationId}:schedule` }
    )
    assertOwned(schedule, terms)
    return { scheduleId: schedule.id, stripeSubscriptionId: providerId(schedule.subscription) }
  }
  const subscription = await stripe.subscriptions.create(
    {
      customer: terms.customerId,
      items: [{ price: terms.priceId, quantity: terms.seats }],
      default_payment_method: paymentMethodId,
      payment_behavior: 'allow_incomplete',
      automatic_tax: { enabled: false },
      collection_method: 'charge_automatically',
      metadata: common,
      payment_settings: { save_default_payment_method: 'on_subscription' },
    },
    { idempotencyKey: `sponsored-paid:${operationId}:subscription` }
  )
  assertOwned(subscription, terms)
  return { scheduleId: null, stripeSubscriptionId: subscription.id }
}

/** Live retrieval rather than event payload ordering is the authority for payment and access. */
export async function inspectPaidStart(
  stripe: Stripe,
  terms: PaidTerms,
  ids: { scheduleId: string | null; stripeSubscriptionId: string | null }
) {
  let subscriptionId = ids.stripeSubscriptionId
  let schedule: Stripe.SubscriptionSchedule | null = null
  if (ids.scheduleId) {
    schedule = await stripe.subscriptionSchedules.retrieve(ids.scheduleId)
    assertOwned(schedule, terms)
    subscriptionId =
      providerId(schedule.subscription) ??
      providerId(schedule.released_subscription) ??
      subscriptionId
  }
  if (!subscriptionId)
    return { schedule, subscription: null, invoice: null, payment: null, paid: false }
  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  assertOwned(subscription, terms)
  const item = subscription.items.data[0]
  if (
    subscription.items.data.length !== 1 ||
    item?.price.id !== terms.priceId ||
    item.quantity !== terms.seats ||
    item.price.unit_amount !== terms.unitAmount ||
    item.price.currency !== terms.currency ||
    subscription.collection_method !== 'charge_automatically' ||
    subscription.discounts.length ||
    subscription.trial_start ||
    subscription.pause_collection
  )
    throw new Error('Subscription differs from owner consent')
  const invoiceId = providerId(subscription.latest_invoice)
  if (!invoiceId) return { schedule, subscription, invoice: null, payment: null, paid: false }
  const invoice = await stripe.invoices.retrieve(invoiceId, {
    expand: ['payments.data.payment.payment_intent'],
  })
  if (
    providerId(invoice.customer) !== terms.customerId ||
    providerId(invoice.parent?.subscription_details?.subscription) !== subscription.id
  )
    throw new Error('Invoice does not belong to the paid replacement')
  if (
    invoice.total !== terms.unitAmount * terms.seats ||
    invoice.currency !== terms.currency ||
    invoice.starting_balance !== 0 ||
    (invoice.ending_balance !== null && invoice.ending_balance !== 0)
  )
    throw new Error('Invoice differs from owner consent; collection refused')
  const payments = invoice.payments?.data ?? []
  if (invoice.payments?.has_more || payments.length > 1)
    throw new Error('Multiple invoice payments require reconciliation')
  const intent = payments[0]?.payment.payment_intent
  const payment =
    typeof intent === 'string' ? await stripe.paymentIntents.retrieve(intent) : (intent ?? null)
  const expected = terms.unitAmount * terms.seats
  const paid =
    invoice.status === 'paid' &&
    invoice.amount_paid === expected &&
    invoice.total === expected &&
    invoice.amount_remaining === 0 &&
    invoice.currency === terms.currency &&
    invoice.starting_balance === 0 &&
    invoice.ending_balance === 0 &&
    payment?.status === 'succeeded' &&
    payment.amount_received === expected &&
    payment.currency === terms.currency &&
    providerId(payment.customer) === terms.customerId &&
    subscription.status === 'active'
  return { schedule, subscription, invoice, payment, paid }
}

/**
 * Stop only this replacement's not-yet-paid collection. Never undo paid or processing money.
 * Hold first, re-read, cancel without invoice/proration, finalize without collection, then void.
 */
export async function stopUnpaidStart(
  stripe: Stripe,
  terms: PaidTerms,
  ids: { scheduleId: string | null; stripeSubscriptionId: string | null },
  operationId: string,
  signal?: AbortSignal
) {
  const resolvedIds = { ...ids }
  let view = await inspectPaidStart(stripe, terms, resolvedIds)
  resolvedIds.stripeSubscriptionId = view.subscription?.id ?? ids.stripeSubscriptionId
  const assertUnpaid = () => {
    if (
      view.invoice?.status === 'paid' ||
      view.payment?.status === 'processing' ||
      view.payment?.status === 'succeeded' ||
      (view.invoice?.amount_paid ?? 0) > 0
    )
      throw new Error('Payment is paid or processing; automatic postponement refused')
  }
  assertUnpaid()
  if (view.invoice && !['void', 'uncollectible'].includes(view.invoice.status ?? '')) {
    signal?.throwIfAborted()
    await stripe.invoices.update(
      view.invoice.id!,
      { auto_advance: false },
      { idempotencyKey: `sponsored-paid:${operationId}:hold` }
    )
    view = await inspectPaidStart(stripe, terms, resolvedIds)
    assertUnpaid()
  }
  if (view.schedule && ['not_started', 'active'].includes(view.schedule.status)) {
    signal?.throwIfAborted()
    await stripe.subscriptionSchedules.cancel(
      view.schedule.id,
      { invoice_now: false, prorate: false },
      { idempotencyKey: `sponsored-paid:${operationId}:cancel-schedule` }
    )
  } else if (view.subscription && view.subscription.status !== 'canceled') {
    signal?.throwIfAborted()
    await stripe.subscriptions.cancel(
      view.subscription.id,
      { invoice_now: false, prorate: false },
      { idempotencyKey: `sponsored-paid:${operationId}:cancel-subscription` }
    )
  }
  view = await inspectPaidStart(stripe, terms, resolvedIds)
  assertUnpaid()
  if (view.invoice?.status === 'draft') {
    signal?.throwIfAborted()
    await stripe.invoices.finalizeInvoice(
      view.invoice.id!,
      { auto_advance: false },
      { idempotencyKey: `sponsored-paid:${operationId}:finalize` }
    )
  }
  if (view.invoice && ['draft', 'open'].includes(view.invoice.status ?? '')) {
    signal?.throwIfAborted()
    await stripe.invoices.voidInvoice(
      view.invoice.id!,
      {},
      { idempotencyKey: `sponsored-paid:${operationId}:void` }
    )
  }
  view = await inspectPaidStart(stripe, terms, resolvedIds)
  assertUnpaid()
  if (view.invoice && view.invoice.status !== 'void')
    throw new Error('Old invoice is not confirmed void')
  if (view.schedule && !['canceled', 'released', 'completed'].includes(view.schedule.status))
    throw new Error('Old schedule remains live')
  if (view.subscription && view.subscription.status !== 'canceled')
    throw new Error('Old subscription remains live')
  return { voidInvoiceId: view.invoice?.id ?? null }
}

/** Recover this subscription's existing invoice; never create a second subscription or invoice. */
export async function recoverPaidInvoice(
  stripe: Stripe,
  terms: PaidTerms,
  ids: { scheduleId: string | null; stripeSubscriptionId: string | null },
  setupIntentId: string,
  operationId: string,
  signal?: AbortSignal
) {
  const paymentMethodId = await verifySetup(stripe, terms, setupIntentId)
  const view = await inspectPaidStart(stripe, terms, ids)
  if (!view.invoice?.id || !view.subscription)
    throw new Error('Existing invoice required for recovery')
  if (view.invoice.status === 'paid') return paymentMethodId
  if (view.invoice.status !== 'open' || view.payment?.status === 'processing')
    throw new Error('Invoice is not recoverable now')
  signal?.throwIfAborted()
  await stripe.subscriptions.update(
    view.subscription.id,
    { default_payment_method: paymentMethodId },
    { idempotencyKey: `sponsored-paid:${operationId}:method` }
  )
  signal?.throwIfAborted()
  try {
    await stripe.invoices.pay(
      view.invoice.id,
      { payment_method: paymentMethodId },
      { idempotencyKey: `sponsored-paid:${operationId}:pay` }
    )
  } catch (error) {
    if (!(error instanceof Error) || !('type' in error) || error.type !== 'StripeCardError')
      throw error
  }
  return paymentMethodId
}
