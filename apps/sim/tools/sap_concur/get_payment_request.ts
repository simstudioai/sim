import type { GetPaymentRequestParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig, OutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const stringField = (description: string): OutputProperty => ({
  type: 'string',
  description,
  optional: true,
})

export const getPaymentRequestTool: InternalToolConfig<GetPaymentRequestParams, SapConcurResponse> =
  {
    id: 'sap_concur_get_payment_request',
    name: 'SAP Concur Get Payment Request',
    description:
      'Get an invoice (payment request) by ID (GET /api/v3.0/invoice/paymentrequest/{id}).',
    version: '1.0.0',
    effect: 'read',
    params: {
      ...SAP_CONCUR_AUTH_PARAMS,
      paymentRequestId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Invoice (payment request) ID, e.g. PaymentRequestId from List Payment Requests',
      },
    },
    operation: {
      input: (params) => ({
        ...baseSapConcurInput(params),
        path: `/api/v3.0/invoice/paymentrequest/${safeUrlPathSegment(params.paymentRequestId, 'paymentRequestId')}`,
        method: 'GET',
      }),
    },
    transformResponse: transformSapConcurResponse,
    outputs: {
      status: { type: 'number', description: 'HTTP status code returned by Concur' },
      data: {
        type: 'json',
        description:
          'Invoice (payment request). Amounts are strings. Custom1-Custom24 and OrgUnit1-OrgUnit6 hold configured form fields',
        open: true,
        properties: {
          Name: stringField('Invoice name'),
          Description: stringField('Invoice description'),
          InvoiceNumber: stringField('Vendor invoice number'),
          InvoiceDate: stringField('Date the vendor issued the invoice'),
          InvoiceReceivedDate: stringField('Date the invoice was received'),
          InvoiceAmount: stringField('Total invoice amount entered by the user'),
          AmountWithoutVat: stringField('Net amount excluding VAT'),
          TaxAmount: stringField('Tax amount'),
          ShippingAmount: stringField('Shipping amount'),
          PaymentAmount: stringField('Amount that will be or has been paid'),
          CurrencyCode: stringField('ISO 4217 invoice currency code'),
          CountryCode: stringField('Country code'),
          PaymentDueDate: stringField('Date the vendor must be paid by'),
          PaymentTermsDays: stringField('Payment terms in days'),
          DiscountPercentage: stringField('Supplier discount percentage'),
          DiscountTerms: stringField('Supplier discount terms'),
          PurchaseOrderNumber: stringField('Purchase order the invoice is matched to'),
          LedgerCode: stringField('Company journal code'),
          ExternalPolicyId: stringField('External policy ID'),
          EmployeeLoginId: stringField('Login ID of the assigned employee'),
          EmployeeId: stringField('Company employee ID of the assigned employee'),
          EmployeeEmailAddress: stringField('Email of the assigned employee'),
          BuyerCostCenter: stringField('Buyer cost center'),
          CompanyBillToAddressCode: stringField('Company bill-to address code'),
          CompanyShipToAddressCode: stringField('Company ship-to address code'),
          VendorShipFromAddressCode: stringField('Vendor ship-from address code'),
          VendorTaxId: stringField('Vendor tax ID'),
          ProvincialTaxId: stringField('Vendor provincial tax ID'),
          CheckNumber: stringField('Check number of the vendor payment'),
          DataSource: stringField('Code for how the invoice was created'),
          DeliverySlipNumber: stringField('Delivery slip number'),
          IsEmergencyCheckRun: stringField('Whether an emergency check run is required (Y/N)'),
          IsInvoiceConfirmed: {
            type: 'boolean',
            description: 'Whether the invoice is confirmed',
            optional: true,
          },
          NotesToVendor: stringField('Notes to the vendor'),
          PaymentAdjustmentNotes: stringField('Notes on the amount paid'),
          ReceiptConfirmationType: stringField('Receipt confirmation type code'),
          VatAmountOne: stringField('First VAT amount'),
          VatAmountTwo: stringField('Second VAT amount'),
          VatRateOne: stringField('First VAT rate'),
          VatRateTwo: stringField('Second VAT rate'),
          OB10BuyerId: stringField('OB10 buyer account'),
          OB10TransactionId: stringField('OB10 transaction ID'),
          VendorRemitToIdentifier: {
            type: 'json',
            description: 'Vendor remit-to location',
            optional: true,
            properties: {
              VendorCode: stringField('Vendor code'),
              AddressCode: stringField('Vendor address code'),
              Name: stringField('Vendor name'),
              Address1: stringField('Street address line 1'),
              PostalCode: stringField('Postal code'),
            },
          },
          LineItems: {
            type: 'array',
            description: 'Invoice line items',
            optional: true,
            items: {
              type: 'json',
              open: true,
              properties: {
                Description: stringField('Line item description'),
                ExpenseTypeCode: stringField('Expense type code'),
                ItemCode: stringField('Vendor item code'),
                SupplierPartId: stringField('Supplier part ID'),
                Quantity: stringField('Quantity'),
                UnitPrice: stringField('Unit price'),
                UnitOfMeasure: stringField('Unit of measure code'),
                TotalPrice: stringField('Line total'),
                AmountWithoutVat: stringField('Net line amount excluding VAT'),
                Tax: stringField('Line tax'),
                VatAmount: stringField('Line VAT amount'),
                VatRate: stringField('Line VAT rate'),
                PurchaseOrderNumber: stringField('Purchase order for the line'),
                ShipFromPostalCode: stringField('Ship-from postal code'),
                ShipToPostalCode: stringField('Ship-to postal code'),
                Allocations: {
                  type: 'array',
                  description: 'Allocations (Percentage and Custom1-Custom20)',
                  optional: true,
                  items: { type: 'json' },
                },
                MatchedPurchaseOrderReceipts: {
                  type: 'array',
                  description: 'Matched purchase order receipts (GoodsReceiptNumber)',
                  optional: true,
                  items: { type: 'json' },
                },
              },
            },
          },
        },
      },
    },
  }
