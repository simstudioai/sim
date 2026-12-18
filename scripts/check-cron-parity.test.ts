import { describe, expect, it } from 'vitest'
import { parseCronJobs } from './check-cron-parity'

function job(schedule: string, timeout: string, path: string): string {
  return `${schedule} curl -fsS -m ${timeout} -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "$SIM_URL${path}"`
}

const CRONTAB = [
  '# Background jobs.',
  '# A header comment that mentions curl is not a job.',
  'SHELL=/bin/sh',
  '',
  '# schedule-execution: Runs scheduled workflows',
  job('*/1 * * * *', '60', '/api/schedules/execute'),
  '',
  '# run-data-drains: Runs the enterprise data drains that are due',
  job('*/15 * * * *', '300', '/api/cron/run-data-drains'),
].join('\n')

describe('parseCronJobs', () => {
  it('reads each job with its name, description, schedule, path and timeout, in file order', () => {
    expect(parseCronJobs(CRONTAB)).toEqual([
      {
        name: 'schedule-execution',
        description: 'Runs scheduled workflows',
        schedule: '*/1 * * * *',
        path: '/api/schedules/execute',
        requestTimeoutSeconds: 60,
      },
      {
        name: 'run-data-drains',
        description: 'Runs the enterprise data drains that are due',
        schedule: '*/15 * * * *',
        path: '/api/cron/run-data-drains',
        requestTimeoutSeconds: 300,
      },
    ])
  })

  it('refuses a job without its name and description comment instead of shortening the table', () => {
    const undescribed = CRONTAB.replace(
      '# run-data-drains: Runs the enterprise data drains that are due\n',
      ''
    )
    expect(() => parseCronJobs(undescribed)).toThrow('has no "# <name>: <description>" comment')
  })

  it('refuses a job without a request timeout, which would let a hung request hold it forever', () => {
    const untimed = CRONTAB.replace('-m 300 ', '')
    expect(() => parseCronJobs(untimed)).toThrow('has no curl -m <seconds> timeout')
  })

  it('refuses a job listed twice', () => {
    const repeated = `${CRONTAB}\n\n# schedule-execution-again: Runs scheduled workflows\n${job('*/5 * * * *', '60', '/api/schedules/execute')}`
    expect(() => parseCronJobs(repeated)).toThrow('lists the job path /api/schedules/execute twice')
  })
})
