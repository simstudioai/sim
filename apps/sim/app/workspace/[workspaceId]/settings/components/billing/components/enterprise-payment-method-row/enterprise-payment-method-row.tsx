'use client'

import { Chip } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useQueryState } from 'nuqs'
import { SettingsRow } from '@/components/settings/settings-row'
import { toastError } from '@/lib/api/client/error-toast'
import { AUTO_PAY_RETURN_PARAM } from '@/lib/api/contracts/organization'
import { autoPayReturnParam } from '@/app/workspace/[workspaceId]/settings/components/billing/search-params'
import {
  useOrganizationPaymentMethod,
  useStartOrganizationAutoPay,
} from '@/hooks/queries/organization-payment-method'

const logger = createLogger('EnterprisePaymentMethodRow')

interface EnterprisePaymentMethodRowProps {
  organizationId: string
  canManage: boolean
}

/**
 * How a self-serve Enterprise contract pays. Saving a card or US bank account on Stripe's page
 * switches renewals, seat true-ups, and overage from emailed invoices to automatic payment; on
 * the way back the row keeps checking until Stripe's webhook has made the switch.
 */
export function EnterprisePaymentMethodRow({
  organizationId,
  canManage,
}: EnterprisePaymentMethodRowProps) {
  const [returnedFromSetup] = useQueryState(autoPayReturnParam.key, autoPayReturnParam.parser)
  const { data, isPending, isError, isConfirmingAutoPay } = useOrganizationPaymentMethod(
    organizationId,
    {
      enabled: canManage,
      confirmingAutoPay: returnedFromSetup,
    }
  )
  const startAutoPay = useStartOrganizationAutoPay()

  const autoPay = data?.collectionMethod === 'charge_automatically'

  const describe = () => {
    if (!canManage) return 'Managed by organization admins'
    if (isError) return 'Unavailable'
    if (isPending) return undefined
    if (autoPay) return `Auto-pay · ${data?.paymentMethod?.label ?? 'payment method on file'}`
    if (isConfirmingAutoPay) return 'Confirming payment method…'
    return 'Paid by invoice; add a card or US bank account to pay automatically'
  }

  const handleSetUp = () => {
    const returnUrl = new URL(window.location.href)
    returnUrl.searchParams.delete(AUTO_PAY_RETURN_PARAM)
    startAutoPay.mutate(
      { organizationId, returnUrl: returnUrl.toString() },
      {
        onSuccess: ({ url }) => {
          window.location.href = url
        },
        onError: (error) => {
          logger.error('Failed to start auto-pay setup', { error })
          toastError("Couldn't open payment setup", error)
        },
      }
    )
  }

  const loaded = !isPending && !isError

  return (
    <SettingsRow label='Payment method' description={describe()}>
      {canManage && (
        <Chip
          variant='border-shadow'
          disabled={!loaded || startAutoPay.isPending}
          disabledReason={loaded ? 'Opening payment setup' : 'Loading payment method'}
          onClick={handleSetUp}
        >
          {autoPay ? 'Update' : 'Set up auto-pay'}
        </Chip>
      )}
    </SettingsRow>
  )
}
