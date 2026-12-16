/** What a manager reference can name a person by. */
interface ManagerKeys {
  externalId: string
  employeeNumber: string | null
  email: string | null
  login: string | null
}

/**
 * Finds the person a manager reference names, by the rule a directory sync publishes with
 * (`publishStagedSnapshot`): their exact account ID, else their employee number, email or login in
 * any case, tried in that order. The first key with a match decides; more than one person there,
 * or nobody, finds no one.
 */
export function managerFinder<T extends ManagerKeys>(people: readonly T[]) {
  const steps = [new Map<string, T[]>(), new Map<string, T[]>(), new Map<string, T[]>()]
  const byId = new Map(people.map((person) => [person.externalId, person]))
  for (const person of people)
    [person.employeeNumber, person.email, person.login].forEach((key, step) => {
      const folded = key?.trim().toLowerCase()
      if (!folded) return
      const named = steps[step].get(folded)
      if (named) named.push(person)
      else steps[step].set(folded, [person])
    })
  return (reference: string): T | null => {
    const exact = reference.trim()
    const direct = byId.get(exact)
    if (direct) return direct
    for (const step of steps) {
      const matches = step.get(exact.toLowerCase())
      if (matches) return matches.length === 1 ? matches[0] : null
    }
    return null
  }
}
