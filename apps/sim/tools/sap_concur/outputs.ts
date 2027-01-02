import type { OutputProperty } from '@/tools/types'

/**
 * Output shapes for the Travel Request v4 and Cash Advance v4.1 resources, taken from
 * https://developer.concur.com/api-reference/request/v4.endpoints.schemas.html and the
 * per-resource example payloads.
 */

const amountOutputProperties: Record<string, OutputProperty> = {
  value: { type: 'number', description: 'Amount in the given currency', optional: true },
  currency: {
    type: 'string',
    description: '3-letter ISO 4217 currency code',
    optional: true,
  },
}

function amountOutput(description: string): OutputProperty {
  return { type: 'json', description, optional: true, properties: amountOutputProperties }
}

/** Travel Request v4 `ResourceLink` schema. */
export const resourceLinkOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique identifier of the related object', optional: true },
  href: { type: 'string', description: 'Hyperlink to the resource', optional: true },
  template: { type: 'string', description: 'Hyperlink template to the resource', optional: true },
}

function resourceLinkOutput(description: string): OutputProperty {
  return { type: 'json', description, optional: true, properties: resourceLinkOutputProperties }
}

const employeeOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Employee user UUID', optional: true },
  firstName: { type: 'string', description: 'First name', optional: true },
  lastName: { type: 'string', description: 'Last name', optional: true },
  middleInitial: { type: 'string', description: 'Middle initial', optional: true },
}

const locationOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Location ID', optional: true },
  name: { type: 'string', description: 'Location name', optional: true },
  city: { type: 'string', description: 'City name', optional: true },
  countryCode: { type: 'string', description: 'ISO 3166-1 country code', optional: true },
  countrySubDivisionCode: {
    type: 'string',
    description: 'ISO 3166-2 country sub-division code',
    optional: true,
  },
  iataCode: { type: 'string', description: 'IATA airport code', optional: true },
  locationCode: { type: 'string', description: 'Location code', optional: true },
  locationType: {
    type: 'string',
    description: 'Location type (e.g., a RAIL_xx rail provider or STD)',
    optional: true,
  },
  latitude: { type: 'number', description: 'Latitude', optional: true },
  longitude: { type: 'number', description: 'Longitude', optional: true },
}

const exchangeRateOutput: OutputProperty = {
  type: 'json',
  description: 'Exchange rate that applies',
  optional: true,
  properties: {
    value: { type: 'number', description: 'Exchange rate value', optional: true },
    operation: {
      type: 'string',
      description: 'Exchange rate operation (MULTIPLY or DIVIDE)',
      optional: true,
    },
  },
}

const customFieldOutputProperties: Record<string, OutputProperty> = {
  code: {
    type: 'string',
    description: 'Short code of the list item (blank for non-list fields)',
    optional: true,
  },
  value: {
    type: 'string',
    description: 'Field value; for list fields, the list item ID',
    optional: true,
  },
  href: {
    type: 'string',
    description: 'Link to the list item (empty for non-list fields)',
    optional: true,
  },
  template: {
    type: 'string',
    description: 'Hyperlink template to the list item',
    optional: true,
  },
  isValid: { type: 'boolean', description: 'Whether the field value is valid', optional: true },
}

function customFieldOutputs(count: number): Record<string, OutputProperty> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `custom${index + 1}`,
      {
        type: 'json',
        description: `Custom field ${index + 1} (present only when configured)`,
        optional: true,
        properties: customFieldOutputProperties,
      } satisfies OutputProperty,
    ])
  )
}

/** Operation and pagination link (`rel`, `href`). */
export const linkOutputProperties: Record<string, OutputProperty> = {
  rel: {
    type: 'string',
    description: 'Link relation (a workflow action, or next/prev/first/last for pages)',
    optional: true,
  },
  href: { type: 'string', description: 'Link target', optional: true },
}

/** Travel Request v4 `Request` schema. */
export const travelRequestOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Travel request UUID', optional: true },
  href: { type: 'string', description: 'Hyperlink to the request', optional: true },
  requestId: {
    type: 'string',
    description: 'Public request key (4-6 alphanumeric characters)',
    optional: true,
  },
  name: { type: 'string', description: 'Request name', optional: true },
  businessPurpose: { type: 'string', description: 'Business purpose', optional: true },
  comment: { type: 'string', description: 'Last comment attached to the request', optional: true },
  creationDate: { type: 'string', description: 'Creation timestamp', optional: true },
  lastModified: { type: 'string', description: 'Last modification timestamp', optional: true },
  submitDate: {
    type: 'string',
    description: 'Last submission timestamp (last submit date in case of recall)',
    optional: true,
  },
  authorizedDate: {
    type: 'string',
    description: 'Date the approval process was completed',
    optional: true,
  },
  approvalLimitDate: {
    type: 'string',
    description: 'Date by which the request must be approved (Concur Travel only)',
    optional: true,
  },
  startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)', optional: true },
  endDate: { type: 'string', description: 'End date (YYYY-MM-DD)', optional: true },
  startTime: { type: 'string', description: 'Start time (HH:mm)', optional: true },
  endTime: { type: 'string', description: 'End time (HH:mm)', optional: true },
  approved: { type: 'boolean', description: 'Whether the request is approved', optional: true },
  pendingApproval: {
    type: 'boolean',
    description: 'Whether the request is pending approval',
    optional: true,
  },
  closed: { type: 'boolean', description: 'Whether the request is closed', optional: true },
  everSentBack: {
    type: 'boolean',
    description: 'Whether the request was ever sent back to the employee',
    optional: true,
  },
  canceledPostApproval: {
    type: 'boolean',
    description: 'Whether the request was canceled after approval',
    optional: true,
  },
  highestExceptionLevel: {
    type: 'string',
    description: 'Highest exception level (WARNING, ERROR, or NONE)',
    optional: true,
  },
  approvalStatus: {
    type: 'json',
    description: 'Approval status',
    optional: true,
    properties: {
      code: {
        type: 'string',
        description: 'Status code (NOT_SUBMITTED, SUBMITTED, APPROVED, CANCELED, or SENTBACK)',
        optional: true,
      },
      name: {
        type: 'string',
        description: "Status name in the current user's language",
        optional: true,
      },
    },
  },
  owner: {
    type: 'json',
    description: 'Employee who owns the request',
    optional: true,
    properties: employeeOutputProperties,
  },
  approver: {
    type: 'json',
    description: 'Approver the request was sent to',
    optional: true,
    properties: employeeOutputProperties,
  },
  type: {
    type: 'json',
    description: 'Request type, inherited from the request policy type',
    optional: true,
    properties: {
      code: { type: 'string', description: 'Request type code', optional: true },
      label: { type: 'string', description: 'Request type label', optional: true },
    },
  },
  mainDestination: {
    type: 'json',
    description: 'Main destination of the request',
    optional: true,
    properties: locationOutputProperties,
  },
  policy: resourceLinkOutput('Request policy that applies to the request'),
  expensePolicy: resourceLinkOutput('Expense policy reference'),
  travelAgency: resourceLinkOutput('Travel agency office managing the trip'),
  cashAdvances: resourceLinkOutput('Link to the cash advances of the request'),
  comments: resourceLinkOutput('Link to the comments of the request'),
  exceptions: resourceLinkOutput('Link to the exceptions raised on the request'),
  parentRequest: resourceLinkOutput('Budget request this child request belongs to'),
  eventRequest: resourceLinkOutput('Parent event request of this child request'),
  extensionOf: {
    type: 'json',
    description: 'Request this request extends or is an addendum to',
    optional: true,
    properties: {
      requestId: { type: 'string', description: 'Public request key', optional: true },
      ...resourceLinkOutputProperties,
    },
  },
  expenses: {
    type: 'array',
    description: 'Links to the expected expenses attached to the request',
    optional: true,
    items: { type: 'json', properties: resourceLinkOutputProperties },
  },
  totalApprovedAmount: amountOutput(
    "Total approved expected expenses, in the employee's reimbursement currency"
  ),
  totalPostedAmount: amountOutput(
    "Total amount of the request, in the employee's reimbursement currency"
  ),
  totalRemainingAmount: amountOutput(
    "Total amount not yet in an expense report, in the employee's reimbursement currency"
  ),
  isParentRequest: {
    type: 'boolean',
    description: 'Whether the request is a budget request',
    optional: true,
  },
  parentRequestId: {
    type: 'string',
    description: 'ID of the budget request a child request is linked to',
    optional: true,
  },
  allocationFormId: {
    type: 'string',
    description: 'Allocation form ID',
    optional: true,
  },
  pnr: {
    type: 'string',
    description: 'PNR provided in the travel agency proposals',
    optional: true,
  },
  operations: {
    type: 'array',
    description: 'Workflow actions available for the request in its current status',
    optional: true,
    items: { type: 'json', properties: linkOutputProperties },
  },
  ...customFieldOutputs(20),
}

/** Travel Request v4 `Comments` schema item. */
export const travelRequestCommentOutputProperties: Record<string, OutputProperty> = {
  author: {
    type: 'json',
    description: 'Employee who wrote the comment',
    optional: true,
    properties: employeeOutputProperties,
  },
  creationDateTime: {
    type: 'string',
    description: 'Comment creation timestamp (field name used in the documented examples)',
    optional: true,
  },
  creationDate: {
    type: 'string',
    description: 'Comment creation timestamp (field name used in the schema table)',
    optional: true,
  },
  isLatest: {
    type: 'boolean',
    description: 'Whether the comment was edited since the last workflow transition',
    optional: true,
  },
  value: { type: 'string', description: 'Comment text', optional: true },
}

/** Travel Request v4 `Allocation` schema. */
export const travelRequestAllocationOutputProperties: Record<string, OutputProperty> = {
  allocationId: { type: 'string', description: 'Allocation ID', optional: true },
  expenseId: {
    type: 'string',
    description: 'ID of the expected expense the allocation belongs to',
    optional: true,
  },
  percentage: {
    type: 'number',
    description: 'Percentage of the expected expense this allocation represents',
    optional: true,
  },
  percentEdited: {
    type: 'boolean',
    description: 'Whether the allocation percentage was edited',
    optional: true,
  },
  systemAllocation: {
    type: 'boolean',
    description: 'Whether this is a system allocation (usually hidden and read-only)',
    optional: true,
  },
  allocationAmount: amountOutput(
    'Percentage of the transaction amount, in the transaction currency'
  ),
  approvedAmount: amountOutput("Percentage of the approved amount, in the user's currency"),
  postedAmount: amountOutput("Percentage of the posted amount, in the user's currency"),
  ...customFieldOutputs(20),
}

const segmentLegOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Segment leg ID', optional: true },
  returnLeg: {
    type: 'boolean',
    description: 'Whether this leg is the return leg of a round trip',
    optional: true,
  },
  startDate: { type: 'string', description: 'Leg start date (YYYY-MM-DD)', optional: true },
  startTime: { type: 'string', description: 'Leg start time (HH:mm)', optional: true },
  endDate: { type: 'string', description: 'Leg end date (YYYY-MM-DD)', optional: true },
  endTime: { type: 'string', description: 'Leg end time (HH:mm)', optional: true },
  startLocation: {
    type: 'json',
    description: 'Departure location',
    optional: true,
    properties: locationOutputProperties,
  },
  endLocation: {
    type: 'json',
    description: 'Arrival location',
    optional: true,
    properties: locationOutputProperties,
  },
  startLocationDetail: {
    type: 'string',
    description: 'Details about the start location (e.g., hotel or rental agency)',
    optional: true,
  },
  endLocationDetail: {
    type: 'string',
    description: 'Details about the end location',
    optional: true,
  },
  class: {
    type: 'json',
    description: 'Booking class list item',
    optional: true,
    properties: customFieldOutputProperties,
  },
  classOfService: {
    type: 'string',
    description: 'Class of service (e.g., the one-letter air booking code)',
    optional: true,
  },
  flightNumber: { type: 'string', description: 'Flight number (air legs)', optional: true },
  vendorName: { type: 'string', description: 'Vendor of the segment leg', optional: true },
  serviceName: { type: 'string', description: 'Service name', optional: true },
  cardProgram: { type: 'string', description: 'Card program', optional: true },
  cardValidity: { type: 'string', description: 'Card validity', optional: true },
  comment: { type: 'string', description: 'Last comment saved on the leg', optional: true },
  segmentLocator: {
    type: 'string',
    description: 'Concur Travel segment identifier, if applicable',
    optional: true,
  },
  travelExceptionReasonCodes: {
    type: 'string',
    description: 'Concur Travel exception reason code(s), if applicable',
    optional: true,
  },
  ...customFieldOutputs(40),
}

/** Travel Request v4 `Expected Expense` schema. */
export const expectedExpenseOutputProperties: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Expected expense ID', optional: true },
  href: { type: 'string', description: 'Hyperlink to the expected expense', optional: true },
  expenseType: {
    type: 'json',
    description: 'Expense type of the entry',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Expense type ID', optional: true },
      name: { type: 'string', description: 'Expense type name', optional: true },
    },
  },
  transactionDate: { type: 'string', description: 'Transaction date', optional: true },
  transactionAmount: amountOutput('Amount in the transaction currency paid to the vendor'),
  postedAmount: amountOutput('Posted amount, in the transaction currency of the request'),
  approvedAmount: amountOutput('Approved amount, in the transaction currency of the request'),
  remainingAmount: amountOutput('Remaining amount, in the transaction currency of the request'),
  businessPurpose: { type: 'string', description: 'Business purpose', optional: true },
  lastComment: { type: 'string', description: 'Most recent comment', optional: true },
  lastModifiedDate: { type: 'string', description: 'Last modification timestamp', optional: true },
  budgetAccrualDate: {
    type: 'string',
    description: 'Date used to decide which budgets are affected',
    optional: true,
  },
  isPaymentCardRelated: {
    type: 'boolean',
    description: 'Whether the Is Payment Card Related field is selected',
    optional: true,
  },
  source: {
    type: 'string',
    description: 'What created the expected expense (CASH_ADVANCE or TRAVEL_ALLOWANCE), else empty',
    optional: true,
  },
  location: {
    type: 'json',
    description: 'Location of the expected expense',
    optional: true,
    properties: locationOutputProperties,
  },
  exchangeRate: exchangeRateOutput,
  paymentType: {
    type: 'json',
    description: 'Payment type applied to the expected expense',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Payment type key', optional: true },
      code: { type: 'string', description: 'Payment type code', optional: true },
      name: { type: 'string', description: 'Payment type name', optional: true },
    },
  },
  vendor: {
    type: 'json',
    description: 'Vendor of the expected expense',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Vendor ID', optional: true },
      name: { type: 'string', description: 'Vendor description', optional: true },
    },
  },
  travelAllowance: {
    type: 'json',
    description: 'Travel allowance',
    optional: true,
    properties: {
      dailyTravelAllowanceId: {
        type: 'string',
        description: 'Fixed daily travel allowance ID',
        optional: true,
      },
    },
  },
  allocations: {
    type: 'array',
    description: 'Allocations of the expected expense',
    optional: true,
    items: { type: 'json', properties: travelRequestAllocationOutputProperties },
  },
  tripData: {
    type: 'json',
    description: 'Trip description for segment entries',
    optional: true,
    properties: {
      agencyBooked: {
        type: 'boolean',
        description: 'Whether a travel agency handles (or must handle) the travel',
        optional: true,
      },
      selfBooked: {
        type: 'boolean',
        description: 'Whether Concur Travel reserved or retrieved the trip',
        optional: true,
      },
      tripType: {
        type: 'string',
        description: 'Trip type (ONE_WAY, ROUND_TRIP, or MULTI_STOPS)',
        optional: true,
      },
      segmentType: {
        type: 'json',
        description: 'Segment type',
        optional: true,
        properties: {
          category: {
            type: 'string',
            description: 'Segment category (e.g., REQ_SEG_AIRFR, REQ_SEG_HOTEL)',
            optional: true,
          },
          code: {
            type: 'string',
            description: 'Segment type code (e.g., AIRFR, HOTEL, or a custom code)',
            optional: true,
          },
        },
      },
      legs: {
        type: 'array',
        description: 'Legs of the trip',
        optional: true,
        items: { type: 'json', properties: segmentLegOutputProperties },
      },
    },
  },
  parentRequest: resourceLinkOutput('Parent travel request'),
  comments: resourceLinkOutput('Link to the comments of the expected expense'),
  ...Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [
      `orgUnit${index + 1}`,
      {
        type: 'json',
        description: `Org unit ${index + 1} field (present only when configured)`,
        optional: true,
      } satisfies OutputProperty,
    ])
  ),
  ...customFieldOutputs(40),
}

/** Travel Request v4 `Exceptions` schema item. */
export const travelRequestExceptionOutputProperties: Record<string, OutputProperty> = {
  code: { type: 'string', description: 'System exception code', optional: true },
  level: { type: 'number', description: 'Numeric exception level', optional: true },
  message: { type: 'string', description: 'User-facing exception message', optional: true },
  isBlocking: {
    type: 'boolean',
    description: 'Whether the exception prevents the request from being submitted',
    optional: true,
  },
  source: {
    type: 'json',
    description: 'What raised the exception',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Source ID', optional: true },
      href: { type: 'string', description: 'Hyperlink to the source', optional: true },
      type: {
        type: 'string',
        description: 'Source type (ALLOCATION, CASH_ADVANCE, EXPENSE, or HEADER)',
        optional: true,
      },
    },
  },
  parameters: {
    type: 'json',
    description:
      'Extra values; for missing-field exceptions, missingFields and missingFieldsIds arrays',
    optional: true,
  },
}
