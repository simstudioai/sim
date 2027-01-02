'use client'

import { useEffect, useState } from 'react'
import { useAnimatedPlaceholder } from '@/hooks/use-animated-placeholder'

interface AnimatedPlaceholderEffectProps {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  isInitialView: boolean
}

export function AnimatedPlaceholderEffect({
  textareaRef,
  isInitialView,
}: AnimatedPlaceholderEffectProps) {
  const [wasFocused, setWasFocused] = useState(false)
  const animatedPlaceholder = useAnimatedPlaceholder(isInitialView, wasFocused)
  const placeholder = isInitialView ? animatedPlaceholder : 'Ask a follow-up…'

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea || wasFocused) return
    if (textarea.ownerDocument.activeElement === textarea) {
      setWasFocused(true)
      return
    }
    const hold = () => setWasFocused(true)
    textarea.addEventListener('focus', hold)
    return () => textarea.removeEventListener('focus', hold)
  }, [textareaRef, wasFocused])

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.placeholder = placeholder
    }
  }, [placeholder, textareaRef])

  return null
}
