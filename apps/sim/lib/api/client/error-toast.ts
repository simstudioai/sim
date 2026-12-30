import { toast } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'

type ErrorToastOptions = NonNullable<Parameters<typeof toast.error>[1]>

/**
 * Raises the one error toast: a fixed `Couldn't <verb> <noun>` title, with the failure's detail as
 * the description only when it carries a message written for people (see
 * `getUserFacingErrorMessage`), unless the caller names a more specific detail. Returns the toast's
 * id.
 */
export function toastError(title: string, error: unknown, options?: ErrorToastOptions): string {
  return toast.error(title, {
    ...options,
    description: options?.description || getUserFacingErrorMessage(error, ''),
  })
}
