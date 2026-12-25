import { findViolations, type Rule } from '../check-source-conventions'

/** The `detail` of each hit of one rule, in report order. */
export function hits(file: string, source: string, rule: Rule) {
  return findViolations(file, source)
    .filter((violation) => violation.rule === rule)
    .map(({ detail }) => detail)
}

/** The line of each hit of one rule, in report order. */
export function lines(file: string, source: string, rule: Rule) {
  return findViolations(file, source)
    .filter((violation) => violation.rule === rule)
    .map(({ line }) => line)
}
