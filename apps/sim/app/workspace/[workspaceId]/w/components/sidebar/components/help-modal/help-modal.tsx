'use client'

import { useEffect, useRef, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  Button,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  smoothScrollBehavior,
  toast,
} from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import imageCompression from 'browser-image-compression'
import Image from 'next/image'
import { Controller, useForm } from 'react-hook-form'
import { z } from 'zod'
import { toastError } from '@/lib/api/client/error-toast'
import { resourceParam } from '@/app/workspace/[workspaceId]/home/search-params'
import { useSubmitHelpRequest } from '@/hooks/queries/help-requests'

const logger = createLogger('HelpModal')

const MAX_FILE_SIZE = 20 * 1024 * 1024
const TARGET_SIZE_MB = 2
const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']

const SCROLL_DELAY_MS = 100

const DEFAULT_REQUEST_TYPE = 'bug'

const REQUEST_TYPE_OPTIONS = [
  { label: 'Bug report', value: 'bug' },
  { label: 'Feedback', value: 'feedback' },
  { label: 'Feature request', value: 'feature_request' },
  { label: 'Other', value: 'other' },
]

const formSchema = z.object({
  subject: z.string().min(1, 'Subject is required'),
  message: z.string().min(1, 'Message is required'),
  type: z.enum(['bug', 'feedback', 'feature_request', 'other'], {
    error: 'Select a request type',
  }),
})

type FormValues = z.infer<typeof formSchema>

interface ImageWithPreview extends File {
  preview: string
}

interface HelpModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workflowId?: string
  workspaceId?: string
}

async function compressImage(file: File): Promise<File> {
  if (file.size < TARGET_SIZE_MB * 1024 * 1024 || file.type === 'image/gif') {
    return file
  }

  try {
    const compressedFile = await imageCompression(file, {
      maxSizeMB: TARGET_SIZE_MB,
      maxWidthOrHeight: 1920,
      useWebWorker: true,
      fileType: file.type,
      initialQuality: 0.8,
      alwaysKeepResolution: true,
    })

    return new File([compressedFile], file.name, {
      type: file.type,
      lastModified: Date.now(),
    })
  } catch (error) {
    logger.warn('Image compression failed, using original file:', { error })
    return file
  }
}

/** The path the form was sent from, plus the open chat tab, so a report names the screen it is about. */
function currentPage(): string {
  const { pathname, search } = window.location
  const resource = new URLSearchParams(search).get(resourceParam.key)
  return resource ? `${pathname}?${resourceParam.key}=${encodeURIComponent(resource)}` : pathname
}

export function HelpModal({ open, onOpenChange, workflowId, workspaceId }: HelpModalProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const imagesRef = useRef<ImageWithPreview[]>([])

  const [images, setImages] = useState<ImageWithPreview[]>([])
  const [isProcessing, setIsProcessing] = useState(false)

  const { control, handleSubmit, reset } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      subject: '',
      message: '',
      type: DEFAULT_REQUEST_TYPE,
    },
    mode: 'onSubmit',
  })

  const helpMutation = useSubmitHelpRequest()

  useEffect(() => {
    imagesRef.current = images
  }, [images])

  useEffect(() => {
    if (open) {
      setIsProcessing(false)
      reset({
        subject: '',
        message: '',
        type: DEFAULT_REQUEST_TYPE,
      })
    } else {
      const previewsToRevoke = imagesRef.current
      if (previewsToRevoke.length > 0) {
        previewsToRevoke.forEach((image) => URL.revokeObjectURL(image.preview))
        setImages([])
      }
    }
  }, [open, reset])

  useEffect(() => {
    return () => {
      imagesRef.current.forEach((image) => URL.revokeObjectURL(image.preview))
    }
  }, [])

  useEffect(() => {
    if (images.length > 0 && scrollContainerRef.current) {
      const scrollContainer = scrollContainerRef.current
      const timer = setTimeout(() => {
        scrollContainer.scrollTo({
          top: scrollContainer.scrollHeight,
          behavior: smoothScrollBehavior(),
        })
      }, SCROLL_DELAY_MS)
      return () => clearTimeout(timer)
    }
  }, [images.length])

  async function processFiles(files: FileList | File[]) {
    if (!files || files.length === 0) return

    setIsProcessing(true)

    try {
      const newImages: ImageWithPreview[] = []
      let rejected = 0

      for (const file of Array.from(files)) {
        if (file.size > MAX_FILE_SIZE || !ACCEPTED_IMAGE_TYPES.includes(file.type)) {
          rejected++
          continue
        }

        const compressedFile = await compressImage(file)
        const imageWithPreview = Object.assign(compressedFile, {
          preview: URL.createObjectURL(compressedFile),
        }) as ImageWithPreview

        newImages.push(imageWithPreview)
      }

      if (newImages.length > 0) setImages((prev) => [...prev, ...newImages])
      if (rejected > 0) {
        toast.error(rejected === 1 ? "Couldn't attach image" : "Couldn't attach images", {
          description: `Use PNG, JPEG, WebP or GIF under ${MAX_FILE_SIZE / 1024 / 1024} MB`,
        })
      }
    } catch (error) {
      logger.error('Error processing images:', { error })
      toast.error("Couldn't attach images")
    } finally {
      setIsProcessing(false)
    }
  }

  function removeImage(index: number) {
    setImages((prev) => {
      URL.revokeObjectURL(prev[index].preview)
      return prev.filter((_, i) => i !== index)
    })
  }

  function onSubmit(data: FormValues) {
    if (helpMutation.isPending) return
    helpMutation.mutate(
      { ...data, images, page: currentPage(), workflowId, workspaceId },
      {
        onSuccess: () => {
          onOpenChange(false)
          toast.success('Request sent')
        },
        onError: (error) => {
          logger.error('Error submitting help request:', { error })
          toastError("Couldn't send request", error)
        },
      }
    )
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle='Contact support'
      size='md'
      dismissDisabled={helpMutation.isPending}
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>Contact support</ChipModalHeader>

      <form onSubmit={handleSubmit(onSubmit)} className='flex min-h-0 flex-1 flex-col'>
        <button type='submit' hidden disabled={helpMutation.isPending || isProcessing} />
        <ChipModalBody ref={scrollContainerRef} className='max-h-[60vh]'>
          <Controller
            name='type'
            control={control}
            render={({ field, fieldState }) => (
              <ChipModalField
                type='dropdown'
                required
                title='Request'
                value={field.value}
                onChange={field.onChange}
                options={REQUEST_TYPE_OPTIONS}
                placeholder='Select request type'
                error={fieldState.error?.message}
              />
            )}
          />
          <Controller
            name='subject'
            control={control}
            render={({ field, fieldState }) => (
              <ChipModalField
                type='input'
                required
                title='Subject'
                value={field.value}
                onChange={field.onChange}
                error={fieldState.error?.message}
              />
            )}
          />
          <Controller
            name='message'
            control={control}
            render={({ field, fieldState }) => (
              <ChipModalField
                type='textarea'
                required
                title='Message'
                value={field.value}
                onChange={field.onChange}
                rows={6}
                error={fieldState.error?.message}
              />
            )}
          />
          <ChipModalField
            type='file'
            title='Attach images'
            label='Drop images here or click to browse'
            description='PNG, JPEG, WebP, GIF (max 20 MB each)'
            accept={ACCEPTED_IMAGE_TYPES.join(',')}
            multiple
            onChange={processFiles}
          />

          {images.length > 0 && (
            <ChipModalField type='custom' title='Uploaded images'>
              <div className='grid grid-cols-2 gap-3'>
                {images.map((image, index) => (
                  <div
                    className='overflow-hidden rounded-md border border-[var(--border)]'
                    key={image.preview}
                  >
                    <div className='relative flex max-h-30 min-h-20 w-full items-center justify-center'>
                      <Image
                        src={image.preview}
                        alt={`Preview ${index + 1}`}
                        fill
                        unoptimized
                        sizes='(max-width: 768px) 100vw, 50vw'
                        className='object-contain'
                      />
                    </div>
                    <div className='flex items-center gap-1 py-1 pr-1 pl-1.5'>
                      <span className='min-w-0 flex-1 truncate text-caption'>{image.name}</span>
                      <Button
                        type='button'
                        variant='quiet'
                        size='icon-sm'
                        aria-label={`Remove ${image.name}`}
                        onClick={() => removeImage(index)}
                      >
                        <X className='size-4' />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </ChipModalField>
          )}
        </ChipModalBody>

        <ChipModalFooter
          onCancel={() => onOpenChange(false)}
          cancelDisabled={helpMutation.isPending}
          primaryAction={{
            label: helpMutation.isPending ? 'Submitting…' : 'Submit',
            onClick: () => void handleSubmit(onSubmit)(),
            disabled: helpMutation.isPending || isProcessing,
          }}
        />
      </form>
    </ChipModal>
  )
}
