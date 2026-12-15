import { describe, expect, it } from 'vitest'
import { findParityErrors, parseCronJobs, parseCrontab } from './check-cron-parity'

const VALUES = `cronjobs:
  enabled: true
  jobs:
    scheduleExecution:
      enabled: true
      name: schedule-execution
      description: "Runs scheduled workflows"
      schedule: "*/1 * * * *"
      path: "/api/schedules/execute"

    runDataDrains:
      enabled: true
      name: run-data-drains
      description: "Runs the enterprise data drains that are due"
      schedule: "*/15 * * * *"
      path: "/api/cron/run-data-drains"
      requestTimeoutSeconds: 300
      activeDeadlineSeconds: 360

  image:
    repository: curlimages/curl
`

function crontabLine(schedule: string, timeout: string, path: string): string {
  return `${schedule} curl -fsS -m ${timeout} -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "$SIM_URL${path}"`
}

const MATCHING_CRONTAB = [
  crontabLine('*/1 * * * *', '60', '/api/schedules/execute'),
  crontabLine('*/15 * * * *', '300', '/api/cron/run-data-drains'),
].join('\n')

describe('findParityErrors', () => {
  it('passes when paths, schedules and request timeouts all match', () => {
    expect(findParityErrors(parseCrontab(MATCHING_CRONTAB), parseCronJobs(VALUES))).toEqual([])
  })

  it('fails when a Helm job left at the 60-second default runs longer under Compose', () => {
    const crontab = [
      crontabLine('*/1 * * * *', '120', '/api/schedules/execute'),
      crontabLine('*/15 * * * *', '300', '/api/cron/run-data-drains'),
    ].join('\n')
    expect(findParityErrors(parseCrontab(crontab), parseCronJobs(VALUES))).toEqual([
      '/api/schedules/execute request timeout differs — helm: 60s, crontab: 120s',
    ])
  })

  it('fails when a Helm job sets a timeout Compose does not use', () => {
    const crontab = [
      crontabLine('*/1 * * * *', '60', '/api/schedules/execute'),
      crontabLine('*/15 * * * *', '60', '/api/cron/run-data-drains'),
    ].join('\n')
    expect(findParityErrors(parseCrontab(crontab), parseCronJobs(VALUES))).toEqual([
      '/api/cron/run-data-drains request timeout differs — helm: 300s, crontab: 60s',
    ])
  })
})

describe('parseCrontab', () => {
  it('refuses a curl line without a request timeout, which would hang a Compose job forever', () => {
    const line =
      '*/1 * * * * curl -fsS -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "$SIM_URL/api/schedules/execute"'
    expect(() => parseCrontab(line)).toThrow('has no curl -m <seconds> timeout')
  })
})

describe('parseCronJobs', () => {
  it('refuses a requestTimeoutSeconds that is not a whole number of seconds', () => {
    const invalid = VALUES.replace('requestTimeoutSeconds: 300', 'requestTimeoutSeconds: 5m')
    expect(() => parseCronJobs(invalid)).toThrow(
      'cronjobs.jobs.runDataDrains.requestTimeoutSeconds is not a whole number of seconds'
    )
  })
})
