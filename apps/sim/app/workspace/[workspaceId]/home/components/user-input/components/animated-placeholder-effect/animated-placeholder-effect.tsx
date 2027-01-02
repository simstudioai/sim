'use client'

import { useEffect, useState } from 'react'
import { useAnimatedPlaceholder } from '@/hooks/use-animated-placeholder'

interface AnimatedPlaceholderEffectProps {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
}

/**
 * Types Home's `Ask Sim to …` placeholder once, holding it when the composer takes focus. It
 * writes the attribute directly so the composer does not re-render on every typed character;
 * mount it only on Home, where the editor's own placeholder is the animation's first frame.
 */
export function AnimatedPlaceholderEffect({ textareaRef }: AnimatedPlaceholderEffectProps) {
  const [wasFocused, setWasFocused] = useState(false)
  const placeholder = useAnimatedPlaceholder(wasFocused)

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
