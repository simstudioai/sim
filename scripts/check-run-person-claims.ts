#!/usr/bin/env bun
/**
 * Keeps the evidence of who a run acts for coming only from where the run enters Sim.
 *
 * A run's person is its principal's own Sim user, or someone Sim knows without their sign-in: the
 * member who asked a customer's Slack bot, or the signed-in visitor of an SSO chat. Those two are
 * recorded as a `RunPersonClaim` on the run, and an operation that accepts the claim acts with that
 * person's organization access. A claim written from API input, workflow input or a delegation
 * token would let a caller name whoever they like, so only the two ingress files may mint one, each
 * through its own constructor in `lib/internal/principals/run-person-claim.ts`.
 *
 * It asserts, over `apps/sim` (test, spec and type-declaration files excluded):
 *
 *   A  run-person-claim.ts still exports both constructors, so a rename cannot turn this into a no-op.
 *   B  each constructor is named only in run-person-claim.ts and its own ingress file. Naming it is
 *      enough: an import alias or a re-export still names it.
 *   C  no file outside run-person-claim.ts writes a claim by hand (`proof: 'slack_ask'` or
 *      `proof: 'chat_sso'`).
 *   D  `personClaim`, and the `slackAsk` / `chatVisitorUserId` fields it replaced (still read as a
 *      claim), are named only in the files that carry a claim from ingress to the resolver. A new
 *      file that sets one is either a new ingress, which belongs in this audit, or a forged one.
 *   E  each ingress file still calls its constructor, so moving an ingress is noticed.
 *
 * ## What this cannot see
 *
 * It matches source text and has no type information, so a claim that reaches a run through an
 * untyped spread of caller input (`{ ...body }` into run metadata) is invisible to it.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceFiles } from './check-audit-coverage'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_ROOT = 'apps/sim'
const CLAIMS = 'apps/sim/lib/internal/principals/run-person-claim.ts'

/** Each constructor and the one file that may call it. */
const INGRESS: Record<string, string> = {
  slackAskClaim: 'apps/sim/background/webhook-execution.ts',
  chatSsoClaim: 'apps/sim/app/api/chat/[identifier]/route.ts',
}

/** Files that carry a claim from ingress to the resolver, besides the ingress files themselves. */
const CARRIERS = new Set([
  CLAIMS,
  'apps/sim/lib/internal/principals/run-person.ts',
  'apps/sim/executor/types.ts',
  'apps/sim/executor/execution/types.ts',
  'apps/sim/executor/execution/snapshot-serializer.ts',
  'apps/sim/lib/workflows/executor/execute-workflow.ts',
  'apps/sim/lib/workflows/executor/execution-core.ts',
  ...Object.values(INGRESS),
])

/** The claim's field, and the two it replaced, which `readRunPersonClaim` still reads as a claim. */
const CLAIM_FIELD = /\b(personClaim|slackAsk|chatVisitorUserId)\b/
/** A `proof` key, bare or quoted, set to a borrowed proof, on one line or wrapped across several. */
const HAND_BUILT_CLAIM = /(?:\bproof|['"`]proof['"`])\s*:\s*['"`](slack_ask|chat_sso)['"`]/g
const NAMED = Object.fromEntries(
  Object.keys(INGRESS).map((constructor) => [constructor, new RegExp(`\\b${constructor}\\b`)])
)
const CALLED = Object.fromEntries(
  Object.keys(INGRESS).map((constructor) => [constructor, new RegExp(`\\b${constructor}\\s*\\(`)])
)

interface Finding {
  file: string
  line: number
  message: string
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length
}

/** One source file's findings (assertions B, C and D), testable without a tree on disk. */
export function auditSource(file: string, source: string): Finding[] {
  if (file === CLAIMS) return []
  const findings: Finding[] = []
  for (const [constructor, ingress] of Object.entries(INGRESS)) {
    if (file === ingress) continue
    const match = NAMED[constructor].exec(source)
    if (!match) continue
    findings.push({
      file,
      line: lineOf(source, match.index),
      message:
        `names ${constructor}, which only ${ingress} may call. A claim says who a run acts for, ` +
        'so one minted anywhere else lets a caller choose whose organization access the run uses.',
    })
  }
  for (const match of source.matchAll(HAND_BUILT_CLAIM)) {
    findings.push({
      file,
      line: lineOf(source, match.index),
      message:
        `builds a ${match[1]} claim by hand. Claims come only from the constructors in ` +
        `${CLAIMS}, called at the run's ingress.`,
    })
  }
  if (!CARRIERS.has(file)) {
    const match = CLAIM_FIELD.exec(source)
    if (match)
      findings.push({
        file,
        line: lineOf(source, match.index),
        message:
          `names ${match[1]} outside the files that carry a claim from ingress to the resolver. ` +
          'A new ingress belongs in this audit; anything else would let a caller name the person.',
      })
  }
  return findings
}

/** Assertions A and E: the constructors exist and each ingress still calls its own. */
export function auditLiveness(readSource: (file: string) => string): Finding[] {
  const findings: Finding[] = []
  const claims = readSource(CLAIMS)
  for (const [constructor, ingress] of Object.entries(INGRESS)) {
    if (!new RegExp(`export function ${constructor}\\s*\\(`).test(claims))
      findings.push({
        file: CLAIMS,
        line: 1,
        message: `no longer exports ${constructor}. Rename it here and in this audit together.`,
      })
    if (!CALLED[constructor].test(readSource(ingress)))
      findings.push({
        file: ingress,
        line: 1,
        message: `no longer calls ${constructor}. Move the ingress in this audit too.`,
      })
  }
  return findings
}

function main(): void {
  const files = sourceFiles(join(ROOT, SCAN_ROOT))
  const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')
  const findings = auditLiveness(read)
  if (files.length === 0)
    findings.push({
      file: SCAN_ROOT,
      line: 1,
      message: 'found no source files to check, so the audit would pass without checking anything.',
    })
  for (const file of files.map((full) => relative(ROOT, full).split(sep).join('/')).sort()) {
    findings.push(...auditSource(file, read(file)))
  }
  if (findings.length > 0) {
    console.error(
      `check:run-person-claims — ${findings.length} finding${findings.length === 1 ? '' : 's'}:\n`
    )
    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}\n    ${finding.message}\n`)
    }
    process.exit(1)
  }
  console.log(
    `check:run-person-claims — ${files.length} files; claims are minted only at their ingress.`
  )
}

if (import.meta.main) main()
