import type { paypalPageTotals } from '@/tools/paypal/utils'
import type { ToolResponse } from '@/tools/types'

export interface PaypalMoney {
  currency_code: string
  value: string
}

export interface PaypalAuthParams {
  accessToken: string
  /** The credential's environment, `live` or `sandbox`. */
  domain: string
}

interface PaypalIdempotentParams {
  requestId?: string
}

interface PaypalPageParams {
  page?: number | string
  pageSize?: number | string
  totalRequired?: boolean | string
}

type PaypalRecord = Record<string, unknown>

type PaypalPageTotals = ReturnType<typeof paypalPageTotals>

export interface PaypalCreateOrderParams extends PaypalAuthParams, PaypalIdempotentParams {
  intent: string
  amount?: string
  currencyCode?: string
  description?: string
  referenceId?: string
  customId?: string
  invoiceId?: string
  purchaseUnits?: unknown
  paymentSource?: unknown
  returnUrl?: string
  cancelUrl?: string
  brandName?: string
}

interface PaypalOrderIdParams extends PaypalAuthParams {
  orderId: string
}

export interface PaypalGetOrderParams extends PaypalOrderIdParams {
  fields?: string
}

export interface PaypalUpdateOrderParams extends PaypalOrderIdParams {
  operations: unknown
}

export interface PaypalOrderActionParams extends PaypalOrderIdParams, PaypalIdempotentParams {
  paymentSource?: unknown
}

export interface PaypalAddOrderTrackingParams extends PaypalOrderIdParams {
  captureId: string
  trackingNumber: string
  carrier: string
  carrierNameOther?: string
  notifyPayer?: boolean | string
  items?: unknown
}

export interface PaypalOrderResponse extends ToolResponse {
  output: { order: PaypalRecord }
}

export interface PaypalCreateOrderResponse extends ToolResponse {
  output: { order: PaypalRecord; approveUrl: string | null }
}

export interface PaypalUpdateOrderResponse extends ToolResponse {
  output: { orderId: string; updated: boolean }
}

export interface PaypalAuthorizationIdParams extends PaypalAuthParams {
  authorizationId: string
}

export interface PaypalCaptureAuthorizationParams
  extends PaypalAuthorizationIdParams, PaypalIdempotentParams {
  amount?: string
  currencyCode?: string
  invoiceId?: string
  noteToPayer?: string
  finalCapture?: boolean | string
  softDescriptor?: string
}

export interface PaypalReauthorizeAuthorizationParams
  extends PaypalAuthorizationIdParams, PaypalIdempotentParams {
  amount?: string
  currencyCode?: string
}

export interface PaypalVoidAuthorizationParams
  extends PaypalAuthorizationIdParams, PaypalIdempotentParams {}

export interface PaypalCaptureIdParams extends PaypalAuthParams {
  captureId: string
}

export interface PaypalRefundCaptureParams extends PaypalCaptureIdParams, PaypalIdempotentParams {
  amount?: string
  currencyCode?: string
  invoiceId?: string
  customId?: string
  noteToPayer?: string
}

export interface PaypalRefundIdParams extends PaypalAuthParams {
  refundId: string
}

export interface PaypalAuthorizationResponse extends ToolResponse {
  output: { authorization: PaypalRecord }
}

export interface PaypalVoidAuthorizationResponse extends ToolResponse {
  output: { authorizationId: string; authorization: PaypalRecord | null }
}

export interface PaypalCaptureResponse extends ToolResponse {
  output: { capture: PaypalRecord }
}

export interface PaypalRefundResponse extends ToolResponse {
  output: { refund: PaypalRecord }
}

export interface PaypalListInvoicesParams extends PaypalAuthParams, PaypalPageParams {
  fields?: string
}

export interface PaypalSearchInvoicesParams extends PaypalAuthParams, PaypalPageParams {
  recipientEmail?: string
  invoiceNumber?: string
  status?: string
  currencyCode?: string
  filters?: unknown
}

export interface PaypalInvoiceIdParams extends PaypalAuthParams {
  invoiceId: string
}

export interface PaypalCreateDraftInvoiceParams extends PaypalAuthParams {
  currencyCode: string
  items: unknown
  recipientEmail?: string
  recipientGivenName?: string
  recipientSurname?: string
  invoiceNumber?: string
  invoiceDate?: string
  termType?: string
  dueDate?: string
  reference?: string
  note?: string
  termsAndConditions?: string
  memo?: string
  invoicer?: unknown
}

export interface PaypalInvoiceNotificationParams extends PaypalInvoiceIdParams {
  sendToInvoicer?: boolean | string
  sendToRecipient?: boolean | string
  additionalRecipients?: string
}

export interface PaypalRecordInvoicePaymentParams extends PaypalInvoiceIdParams {
  paymentMethod: string
  paymentId?: string
  paymentDate?: string
  amount?: string
  currencyCode?: string
  note?: string
}

export interface PaypalInvoiceListResponse extends ToolResponse {
  output: { invoices: PaypalRecord[] } & PaypalPageTotals
}

export interface PaypalInvoiceResponse extends ToolResponse {
  output: { invoice: PaypalRecord }
}

export interface PaypalSendInvoiceResponse extends ToolResponse {
  output: { invoiceId: string; scheduled: boolean; link: PaypalRecord | null }
}

export interface PaypalInvoiceActionResponse extends ToolResponse {
  output: { invoiceId: string; success: boolean }
}

export interface PaypalRecordInvoicePaymentResponse extends ToolResponse {
  output: { paymentId: string | null }
}

export interface PaypalGenerateInvoiceNumberResponse extends ToolResponse {
  output: { invoiceNumber: string | null }
}

export interface PaypalCreatePayoutParams extends PaypalAuthParams, PaypalIdempotentParams {
  senderBatchId?: string
  emailSubject?: string
  emailMessage?: string
  recipientType?: string
  items?: unknown
  receiver?: string
  amount?: string
  currencyCode?: string
  note?: string
}

export interface PaypalGetPayoutBatchParams extends PaypalAuthParams, PaypalPageParams {
  payoutBatchId: string
  fields?: string
}

export interface PaypalPayoutItemIdParams extends PaypalAuthParams {
  payoutItemId: string
}

export interface PaypalCreatePayoutResponse extends ToolResponse {
  output: { batchHeader: PaypalRecord }
}

export interface PaypalPayoutBatchResponse extends ToolResponse {
  output: { batchHeader: PaypalRecord; items: PaypalRecord[] } & PaypalPageTotals
}

export interface PaypalPayoutItemResponse extends ToolResponse {
  output: { payoutItem: PaypalRecord }
}

export interface PaypalListTransactionsParams extends PaypalAuthParams {
  startDate: string
  endDate: string
  transactionId?: string
  transactionType?: string
  transactionStatus?: string
  transactionAmount?: string
  transactionCurrency?: string
  paymentInstrumentType?: string
  storeId?: string
  terminalId?: string
  fields?: string
  balanceAffectingRecordsOnly?: string
  page?: number | string
  pageSize?: number | string
}

export interface PaypalListBalancesParams extends PaypalAuthParams {
  asOfTime?: string
  currencyCode?: string
}

export interface PaypalListTransactionsResponse extends ToolResponse {
  output: {
    transactions: PaypalRecord[]
    accountNumber: string | null
    startDate: string | null
    endDate: string | null
    lastRefreshedDatetime: string | null
    page: number | null
  } & PaypalPageTotals
}

export interface PaypalListBalancesResponse extends ToolResponse {
  output: {
    balances: PaypalRecord[]
    accountId: string | null
    asOfTime: string | null
    lastRefreshTime: string | null
  }
}

export interface PaypalListProductsParams extends PaypalAuthParams, PaypalPageParams {}

export interface PaypalProductIdParams extends PaypalAuthParams {
  productId: string
}

export interface PaypalCreateProductParams extends PaypalAuthParams, PaypalIdempotentParams {
  name: string
  productType: string
  productId?: string
  description?: string
  category?: string
  imageUrl?: string
  homeUrl?: string
}

export interface PaypalProductListResponse extends ToolResponse {
  output: { products: PaypalRecord[] } & PaypalPageTotals
}

export interface PaypalProductResponse extends ToolResponse {
  output: { product: PaypalRecord }
}

export interface PaypalListPlansParams extends PaypalAuthParams, PaypalPageParams {
  productId?: string
}

export interface PaypalPlanIdParams extends PaypalAuthParams {
  planId: string
}

export interface PaypalCreatePlanParams extends PaypalAuthParams, PaypalIdempotentParams {
  productId: string
  name: string
  billingCycles: unknown
  paymentPreferences: unknown
  status?: string
  description?: string
  taxes?: unknown
  quantitySupported?: boolean | string
}

export interface PaypalPlanListResponse extends ToolResponse {
  output: { plans: PaypalRecord[] } & PaypalPageTotals
}

export interface PaypalPlanResponse extends ToolResponse {
  output: { plan: PaypalRecord }
}

export interface PaypalPlanActionResponse extends ToolResponse {
  output: { planId: string; success: boolean }
}

export interface PaypalCreateSubscriptionParams extends PaypalAuthParams, PaypalIdempotentParams {
  planId: string
  quantity?: string
  startTime?: string
  customId?: string
  subscriber?: unknown
  returnUrl?: string
  cancelUrl?: string
  brandName?: string
}

interface PaypalSubscriptionIdParams extends PaypalAuthParams {
  subscriptionId: string
}

export interface PaypalGetSubscriptionParams extends PaypalSubscriptionIdParams {
  fields?: string
}

export interface PaypalSubscriptionReasonParams extends PaypalSubscriptionIdParams {
  reason?: string
}

export interface PaypalListSubscriptionTransactionsParams extends PaypalSubscriptionIdParams {
  startTime: string
  endTime: string
}

export interface PaypalCreateSubscriptionResponse extends ToolResponse {
  output: { subscription: PaypalRecord; approveUrl: string | null }
}

export interface PaypalSubscriptionResponse extends ToolResponse {
  output: { subscription: PaypalRecord }
}

export interface PaypalSubscriptionActionResponse extends ToolResponse {
  output: { subscriptionId: string; success: boolean }
}

export interface PaypalSubscriptionTransactionsResponse extends ToolResponse {
  output: { transactions: PaypalRecord[] } & PaypalPageTotals
}

export interface PaypalListDisputesParams extends PaypalAuthParams {
  startTime?: string
  disputedTransactionId?: string
  disputeState?: string
  updateTimeBefore?: string
  updateTimeAfter?: string
  createTimeAfter?: string
  createTimeBefore?: string
  page?: number | string
  pageSize?: number | string
  nextPageToken?: string
}

export interface PaypalDisputeIdParams extends PaypalAuthParams {
  disputeId: string
}

export interface PaypalDisputeListResponse extends ToolResponse {
  output: { disputes: PaypalRecord[]; nextPageToken: string | null; hasMore: boolean }
}

export interface PaypalDisputeResponse extends ToolResponse {
  output: { dispute: PaypalRecord }
}

export interface PaypalAcceptDisputeClaimParams extends PaypalDisputeIdParams {
  note: string
  acceptClaimType?: string
  acceptClaimReason?: string
  refundAmount?: string
  currencyCode?: string
  invoiceId?: string
  returnShippingAddress?: unknown
}

export interface PaypalMakeDisputeOfferParams extends PaypalDisputeIdParams {
  note: string
  offerType: string
  offerAmount?: string
  currencyCode?: string
  invoiceId?: string
  returnShippingAddress?: unknown
}

export interface PaypalSendDisputeMessageParams extends PaypalDisputeIdParams {
  message: string
}

export interface PaypalEscalateDisputeParams extends PaypalDisputeIdParams {
  note?: string
}

export interface PaypalAcknowledgeDisputeReturnParams extends PaypalDisputeIdParams {
  acknowledgementType?: string
  note?: string
}

export interface PaypalDisputeEvidenceParams extends PaypalDisputeIdParams {
  evidences: unknown
  returnShippingAddress?: unknown
}

export interface PaypalProvideDisputeSupportingInfoParams extends PaypalDisputeIdParams {
  notes: string
}

export interface PaypalDisputeActionResponse extends ToolResponse {
  output: { disputeId: string; links: PaypalRecord[]; warnings?: PaypalRecord[] }
}
