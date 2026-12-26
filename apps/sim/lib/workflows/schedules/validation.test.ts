import { describe, expect, it } from 'vitest'
import { validateScheduleBlock } from '@/lib/workflows/schedules/validation'

describe('validateScheduleBlock reason', () => {
  it('classifies a written but out-of-range numeric zero as invalid, not missing', () => {
    const result = validateScheduleBlock({
      type: 'schedule',
      subBlocks: {
        scheduleType: { value: 'minutes' },
        minutesInterval: { value: 0 },
      },
    })
    expect(result.isValid).toBe(false)
    expect(result.reason).toBe('invalid')
  })
})

describe('validateScheduleBlock weekly day', () => {
  it('schedules a Sunday run for Sunday instead of falling back to Monday', () => {
    const result = validateScheduleBlock({
      type: 'schedule',
      subBlocks: {
        scheduleType: { value: 'weekly' },
        weeklyDay: { value: 'SUN' },
        weeklyDayTime: { value: '09:00' },
        timezone: { value: 'UTC' },
      },
    })
    expect(result.cronExpression).toBe('0 9 * * 0')
    expect(result.nextRunAt?.getUTCDay()).toBe(0)
  })
})
