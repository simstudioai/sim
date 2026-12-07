'use client'

import { Meter as BaseMeter } from '@base-ui/react/meter'
import styles from '#emcn/components/meter/meter.module.css'

interface MeterProps {
  /** What the bar measures, such as Seats or Credits, shown above it. */
  label: string
  value: number
  max: number
}

/** The tables' locale, so the server's reading and the browser's match. */
const count = new Intl.NumberFormat('en-US')

/**
 * A quantity against its limit: the label and its reading ("12 of 20") above one bar. Past the
 * limit the bar fills and turns to warning on its own, so no caller states it.
 */
export function Meter({ label, value, max }: MeterProps) {
  const reading = `${count.format(value)} of ${count.format(max)}`
  return (
    <BaseMeter.Root
      className={styles.root}
      value={Math.min(value, max)}
      max={max}
      getAriaValueText={() => reading}
      data-over={value > max || undefined}
    >
      <BaseMeter.Label className={styles.label} data-type='T043'>
        {label}
      </BaseMeter.Label>
      <span className={styles.reading} data-type='T043'>
        {reading}
      </span>
      <BaseMeter.Track className={styles.track}>
        <BaseMeter.Indicator className={styles.indicator} />
      </BaseMeter.Track>
    </BaseMeter.Root>
  )
}
