'use client'

import { useEffect } from 'react'
import { useSubBlockValue } from '@/app/(product)/_lib/data/workflow-editor'
import { RangeRow } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/slider-input/range-row'

interface SliderInputProps {
  blockId: string
  subBlockId: string
  /** Names the slider for assistive technology. */
  label: string
  min?: number
  max?: number
  /** Shown until a value is stored. */
  defaultValue: number
  step?: number
  integer?: boolean
  isPreview?: boolean
  previewValue?: unknown
  disabled?: boolean
}

/** A bounded number on a range track, with its value read out beside it. */
export function SliderInput({
  blockId,
  subBlockId,
  label,
  min = 0,
  max = 100,
  defaultValue,
  step = 0.1,
  integer = false,
  isPreview = false,
  previewValue,
  disabled = false,
}: SliderInputProps) {
  const [storeValue, setStoreValue] = useSubBlockValue<number>(blockId, subBlockId)
  const raw = isPreview ? previewValue : storeValue
  const value = typeof raw === 'number' ? raw : raw == null || raw === '' ? null : Number(raw)
  const normalizedValue =
    value !== null && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : defaultValue

  useEffect(() => {
    if (!isPreview && value !== null && Number.isFinite(value) && value !== normalizedValue) {
      setStoreValue(normalizedValue)
    }
  }, [normalizedValue, value, setStoreValue, isPreview])

  const isDisabled = isPreview || disabled
  return (
    <RangeRow
      label={label}
      min={min}
      max={max}
      value={Number(normalizedValue)}
      integer={integer}
      step={step}
      disabled={isDisabled}
      onValueChange={setStoreValue}
    />
  )
}
