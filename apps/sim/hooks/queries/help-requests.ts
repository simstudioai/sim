import { useMutation } from '@tanstack/react-query'

interface HelpRequest {
  subject: string
  message: string
  type: 'bug' | 'feedback' | 'feature_request' | 'other'
  images: File[]
  /** The screen the request is about. */
  page: string
  workflowId?: string
  workspaceId?: string
}

async function submitHelpRequest(request: HelpRequest) {
  const formData = new FormData()
  formData.append('subject', request.subject)
  formData.append('message', request.message)
  formData.append('type', request.type)
  if (request.workspaceId) formData.append('workspaceId', request.workspaceId)
  formData.append('userAgent', navigator.userAgent)
  formData.append('page', request.page)
  if (request.workflowId) formData.append('workflowId', request.workflowId)
  request.images.forEach((image, index) => {
    formData.append(`image_${index}`, image)
  })

  // boundary-raw-fetch: multipart/form-data submission with image attachments, requestJson only supports JSON bodies
  const response = await fetch('/api/help', {
    method: 'POST',
    body: formData,
  })

  if (!response.ok) {
    const errorData = await response.json().catch(() => null)
    const detail =
      response.status < 500 && typeof errorData?.error === 'string' ? errorData.error : ''
    throw new Error(detail)
  }
}

/** Sends a support request, with its screenshots, to Sim's team. */
export function useSubmitHelpRequest() {
  return useMutation({ mutationFn: submitHelpRequest })
}
