/**
 * Client-safe schedule validation functions
 * These can be used in both client and server contexts
 */
import { getErrorMessage } from '@sim/utils/errors'
import {
  type BlockState,
  calculateNextRunTime,
  generateCronExpression,
  getScheduleTimeValues,
  getSubBlockValue,
  validateCronExpression,
} from '@/lib/workflows/schedules/utils'

/**
 * Result of schedule validation
 */
export interface ScheduleValidationResult {
  isValid: boolean
  error?: string
  /**
   * Why an invalid schedule is invalid: `missing` when a field its type needs is empty (a draft
   * not filled in yet), `invalid` when the values written cannot schedule (a malformed cron
   * expression, an unknown timezone, an out-of-range interval).
   */
  reason?: 'missing' | 'invalid'
  scheduleType?: string
  cronExpression?: string
  nextRunAt?: Date
  timezone?: string
}

/**
 * Check if a time value is valid (not empty/null/undefined)
 */
function isValidTimeValue(value: string | null | undefined): boolean {
  return !!value && value.trim() !== '' && value.includes(':')
}

/**
 * Check if a schedule type has valid configuration
 * Uses raw block values to avoid false positives from default parsing
 */
export function hasValidScheduleConfig(
  scheduleType: string | undefined,
  block: BlockState
): boolean {
  switch (scheduleType) {
    case 'minutes': {
      const rawValue = getSubBlockValue(block, 'minutesInterval')
      const numValue = Number(rawValue)
      return !!rawValue && !Number.isNaN(numValue) && numValue >= 1 && numValue <= 1440
    }
    case 'hourly': {
      const rawValue = getSubBlockValue(block, 'hourlyMinute')
      const numValue = Number(rawValue)
      return rawValue !== '' && !Number.isNaN(numValue) && numValue >= 0 && numValue <= 59
    }
    case 'daily': {
      const rawTime = getSubBlockValue(block, 'dailyTime')
      return isValidTimeValue(rawTime)
    }
    case 'weekly': {
      const rawDay = getSubBlockValue(block, 'weeklyDay')
      const rawTime = getSubBlockValue(block, 'weeklyDayTime')
      return !!rawDay && isValidTimeValue(rawTime)
    }
    case 'monthly': {
      const rawDay = getSubBlockValue(block, 'monthlyDay')
      const rawTime = getSubBlockValue(block, 'monthlyTime')
      const dayNum = Number(rawDay)
      return (
        !!rawDay &&
        !Number.isNaN(dayNum) &&
        dayNum >= 1 &&
        dayNum <= 31 &&
        isValidTimeValue(rawTime)
      )
    }
    case 'custom':
      return !!getSubBlockValue(block, 'cronExpression')
    default:
      return false
  }
}

/** The fields each schedule type reads its timing from. */
const SCHEDULE_CONFIG_FIELDS: Record<string, string[]> = {
  minutes: ['minutesInterval'],
  hourly: ['hourlyMinute'],
  daily: ['dailyTime'],
  weekly: ['weeklyDay', 'weeklyDayTime'],
  monthly: ['monthlyDay', 'monthlyTime'],
  custom: ['cronExpression'],
}

/**
 * Get human-readable error message for missing schedule configuration
 */
function getMissingConfigError(scheduleType: string): string {
  switch (scheduleType) {
    case 'minutes':
      return 'Minutes interval is required for minute-based schedules'
    case 'hourly':
      return 'Minute value is required for hourly schedules'
    case 'daily':
      return 'Time is required for daily schedules'
    case 'weekly':
      return 'Day and time are required for weekly schedules'
    case 'monthly':
      return 'Day and time are required for monthly schedules'
    case 'custom':
      return 'Cron expression is required for custom schedules'
    default:
      return 'Schedule type is required'
  }
}

/**
 * Get human-readable error message for schedule configuration that is filled in but cannot
 * schedule (an out-of-range number or a time that is not HH:MM)
 */
function getInvalidConfigError(scheduleType: string): string {
  switch (scheduleType) {
    case 'minutes':
      return 'Minutes interval must be between 1 and 1440 for minute-based schedules'
    case 'hourly':
      return 'Minute value must be between 0 and 59 for hourly schedules'
    case 'daily':
      return 'Time must be HH:MM for daily schedules'
    case 'weekly':
      return 'Time must be HH:MM for weekly schedules'
    case 'monthly':
      return 'Day must be between 1 and 31 and time must be HH:MM for monthly schedules'
    default:
      return getMissingConfigError(scheduleType)
  }
}

/**
 * Find schedule blocks in a workflow's blocks
 * Only returns enabled schedule blocks (disabled blocks are skipped)
 */
export function findScheduleBlocks(blocks: Record<string, BlockState>): BlockState[] {
  return Object.values(blocks).filter(
    (block) => block.type === 'schedule' && block.enabled !== false
  )
}

/**
 * Validate a schedule block's configuration
 * Returns validation result with error details if invalid
 */
export function validateScheduleBlock(block: BlockState): ScheduleValidationResult {
  const scheduleType = getSubBlockValue(block, 'scheduleType')

  if (!scheduleType) {
    return {
      isValid: false,
      error: 'Schedule type is required',
      reason: 'missing',
    }
  }

  const hasValidConfig = hasValidScheduleConfig(scheduleType, block)

  if (!hasValidConfig) {
    const fields = SCHEDULE_CONFIG_FIELDS[scheduleType] ?? []
    const missing =
      fields.length === 0 ||
      fields.some((id) => {
        const value: unknown = block.subBlocks[id]?.value
        return value === undefined || value === null || value === ''
      })
    return {
      isValid: false,
      error: missing ? getMissingConfigError(scheduleType) : getInvalidConfigError(scheduleType),
      reason: missing ? 'missing' : 'invalid',
      scheduleType,
    }
  }

  const timezone = getSubBlockValue(block, 'timezone') || 'UTC'

  try {
    // Get parsed schedule values (safe to use after validation passes)
    const scheduleValues = getScheduleTimeValues(block)
    const sanitizedScheduleValues =
      scheduleType !== 'custom' ? { ...scheduleValues, cronExpression: null } : scheduleValues

    const cronExpression = generateCronExpression(scheduleType, sanitizedScheduleValues)

    const validation = validateCronExpression(cronExpression, timezone)
    if (!validation.isValid) {
      return {
        isValid: false,
        error: `Invalid cron expression: ${validation.error}`,
        reason: 'invalid',
        scheduleType,
      }
    }

    const nextRunAt = calculateNextRunTime(scheduleType, sanitizedScheduleValues)

    return {
      isValid: true,
      scheduleType,
      cronExpression,
      nextRunAt,
      timezone,
    }
  } catch (error) {
    return {
      isValid: false,
      error: getErrorMessage(error, 'Failed to generate schedule'),
      reason: 'invalid',
      scheduleType,
    }
  }
}

/**
 * Validate all schedule blocks in a workflow
 * Returns the first validation error found, or success if all are valid
 */
export function validateWorkflowSchedules(
  blocks: Record<string, BlockState>
): ScheduleValidationResult {
  const scheduleBlocks = findScheduleBlocks(blocks)

  for (const block of scheduleBlocks) {
    const result = validateScheduleBlock(block)
    if (!result.isValid) {
      return result
    }
  }

  return { isValid: true }
}
