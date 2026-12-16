/**
 * Keep Claude Code's skill links pointed at the canonical skills, and validate
 * the frontmatter of every skill and rule.
 *
 * Skills — canonical source of truth: `.agents/skills/<name>/SKILL.md`, the
 *   cross-agent location Codex and other agents read directly.
 *   frontmatter: `name` (equal to the directory), `description`; then the body.
 *
 *   Projection (generated — do not hand-edit):
 *   - `.claude/skills/<name>` — symlink to the complete canonical skill directory,
 *     so Claude Code also gets the skill's bundled resources.
 *
 * Rules — `.claude/rules/<name>.md`, read by Claude Code directly.
 *   frontmatter: `description`, optional `paths` list; then the body.
 *
 * Usage:
 *   bun run scripts/sync-skills.ts           # write projections
 *   bun run scripts/sync-skills.ts --check   # fail (exit 1) if any projection is stale
 */
import { lstat, mkdir, readdir, readFile, readlink, rm, symlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
const CANONICAL_DIR = resolve(ROOT, '.agents/skills')
const CLAUDE_SKILLS_DIR = resolve(ROOT, '.claude/skills')
const CANONICAL_RULES_DIR = resolve(ROOT, '.claude/rules')

interface Skill {
  name: string
  frontmatter: string[]
}

/** Read the ordered frontmatter lines from a SKILL.md. */
function parseSkill(name: string, raw: string): Skill {
  if (!raw.startsWith('---\n')) {
    throw new Error(`${name}: SKILL.md must start with a '---' frontmatter block`)
  }
  const end = raw.indexOf('\n---\n', 4)
  if (end === -1) throw new Error(`${name}: unterminated frontmatter block`)
  const frontmatter = raw.slice(4, end).split('\n')
  return { name, frontmatter }
}

/** Return the first frontmatter line whose key matches, verbatim, or undefined. */
function line(skill: Skill, key: string): string | undefined {
  return skill.frontmatter.find((l) => l.startsWith(`${key}:`))
}

async function loadCanonicalSkills(): Promise<Skill[]> {
  const entries = await readdir(CANONICAL_DIR, { withFileTypes: true })
  const names = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  const skills: Skill[] = []
  for (const name of names) {
    const raw = await readFile(resolve(CANONICAL_DIR, name, 'SKILL.md'), 'utf8')
    const skill = parseSkill(name, raw)
    const nameLine = line(skill, 'name')
    if (nameLine !== `name: ${name}`) {
      throw new Error(`${name}: frontmatter 'name' must equal the directory name`)
    }
    if (!line(skill, 'description')) {
      throw new Error(`${name}: missing 'description' in frontmatter`)
    }
    skills.push(skill)
  }
  return skills
}

interface Rule {
  name: string
  description: string
  paths: string[]
  body: string
}

/** Parse a canonical rule: `description`, optional `paths` list, then the body. */
export function parseRule(name: string, raw: string): Rule {
  if (!raw.startsWith('---\n')) {
    throw new Error(`${name}: rule must start with a '---' frontmatter block`)
  }
  const end = raw.indexOf('\n---\n', 4)
  if (end === -1) throw new Error(`${name}: unterminated frontmatter block`)
  const frontmatter = raw.slice(4, end).split('\n')
  const body = raw.slice(end + '\n---\n'.length).replace(/^\n+/, '')

  let description: string | undefined
  const paths: string[] = []
  let inPaths = false
  for (const entry of frontmatter) {
    if (entry.startsWith('description:')) {
      description = entry.slice('description:'.length).trim()
      inPaths = false
    } else if (entry === 'paths:') {
      inPaths = true
    } else if (inPaths && /^\s+- /.test(entry)) {
      paths.push(
        entry
          .replace(/^\s+- /, '')
          .trim()
          .replace(/^"(.*)"$/, '$1')
      )
    } else {
      inPaths = false
    }
  }
  if (!description) throw new Error(`${name}: missing 'description' in frontmatter`)
  if (!isPlainYamlScalar(description)) {
    throw new Error(
      `${name}: 'description' must be a plain YAML string (no leading quote or indicator, no ': ' or ' #', and not a bare boolean, null, number, or date) so every YAML reader parses it the same way`
    )
  }
  return { name, description, paths, body }
}

/**
 * Whether a value survives as an unquoted YAML plain scalar. The canonical rule
 * frontmatter is written by hand and read by Claude as-is, so a description that
 * needs quoting would silently break its `paths` there too; refuse it at the
 * source instead of only quoting the projection.
 */
function isPlainYamlScalar(value: string): boolean {
  if (value !== value.trim()) return false
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return false
  if (value.includes(': ') || value.includes(' #')) return false
  if (value.endsWith(':')) return false
  return !IMPLICITLY_TYPED_SCALAR.test(value)
}

/**
 * Plain scalars a YAML 1.1 or 1.2 reader resolves to something other than a
 * string: booleans, null, integers (decimal, hex, octal, binary, underscored),
 * floats (including .inf/.nan), and dates or timestamps.
 */
const IMPLICITLY_TYPED_SCALAR = new RegExp(
  [
    '^(?:',
    '~|null|true|false|yes|no|on|off|y|n',
    '|[-+]?(?:0b[01_]+|0o?[0-7_]+|0x[0-9a-f_]+|[0-9][0-9_]*(?::[0-5]?[0-9])*)',
    '|[-+]?(?:[0-9][0-9_]*)?\\.[0-9_]*(?:e[-+]?[0-9]+)?',
    '|[-+]?[0-9][0-9_]*(?:\\.[0-9_]*)?e[-+]?[0-9]+',
    '|[-+]?\\.(?:inf|nan)',
    '|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[tT ].*)?',
    ')$',
  ].join(''),
  'i'
)

async function loadCanonicalRules(): Promise<Rule[]> {
  const entries = await readdir(CANONICAL_RULES_DIR)
  const rules: Rule[] = []
  for (const file of entries.filter((f) => f.endsWith('.md')).sort()) {
    const raw = await readFile(resolve(CANONICAL_RULES_DIR, file), 'utf8')
    rules.push(parseRule(file.slice(0, -'.md'.length), raw))
  }
  return rules
}

/** Find generated Claude links whose canonical skill no longer exists. */
async function findOrphanedClaudeLinks(expectedPaths: ReadonlySet<string>): Promise<string[]> {
  const entries = await readdir(CLAUDE_SKILLS_DIR, { withFileTypes: true }).catch(
    (error: unknown) => {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') return []
      throw error
    }
  )
  const orphaned: string[] = []

  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue
    const path = resolve(CLAUDE_SKILLS_DIR, entry.name)
    if (expectedPaths.has(path)) continue

    const target = resolve(dirname(path), await readlink(path))
    const canonicalRelative = relative(CANONICAL_DIR, target)
    const targetsCanonicalSkills =
      canonicalRelative === '' ||
      (!isAbsolute(canonicalRelative) &&
        canonicalRelative !== '..' &&
        !canonicalRelative.startsWith(`..${sep}`))
    if (targetsCanonicalSkills) orphaned.push(path)
  }

  return orphaned
}

async function main() {
  const check = process.argv.includes('--check')
  const skills = await loadCanonicalSkills()

  const claudeLinks = skills.map((skill) => {
    const path = resolve(CLAUDE_SKILLS_DIR, skill.name)
    return {
      path,
      target: relative(dirname(path), resolve(CANONICAL_DIR, skill.name)),
    }
  })

  const stale: string[] = []
  const expectedClaudePaths = new Set(claudeLinks.map(({ path }) => path))
  for (const { path, target } of claudeLinks) {
    const current = await readlink(path).catch(() => null)
    if (current === target) continue
    const displayPath = path.replace(`${ROOT}/`, '')
    stale.push(displayPath)
    if (!check) {
      const existing = await lstat(path).catch(() => null)
      if (existing && !existing.isSymbolicLink()) {
        throw new Error(`${displayPath}: expected a generated symlink, found a real directory`)
      }
      if (existing) await rm(path)
      await mkdir(dirname(path), { recursive: true })
      await symlink(target, path, 'dir')
    }
  }

  const orphanedClaudeLinks = await findOrphanedClaudeLinks(expectedClaudePaths)
  for (const path of orphanedClaudeLinks) {
    stale.push(`${path.replace(`${ROOT}/`, '')} (orphaned)`)
    if (!check) await rm(path)
  }

  const rules = await loadCanonicalRules()

  if (check) {
    if (stale.length > 0) {
      console.error(
        `✗ ${stale.length} skill link(s) are stale — run \`bun run skills:sync\`:\n` +
          stale.map((p) => `    ${p}`).join('\n')
      )
      process.exit(1)
    }
    console.log(
      `✓ ${skills.length} canonical skills linked for Claude; ${rules.length} rules valid`
    )
    return
  }

  console.log(
    stale.length === 0
      ? `✓ ${skills.length} skills and ${rules.length} rules already in sync — nothing to write`
      : `✓ updated ${stale.length} skill link(s) from ${skills.length} canonical skills; ${rules.length} rules valid`
  )
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
