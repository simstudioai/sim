import { useEffect } from 'react'

/**
 * Names the browser tab, and so the phone top bar that reads it, after the open record rather
 * than its section ("Q3 pipeline", not "Table"; "Support triage", not "Workflow"). The section's
 * own title comes back when the record closes, unless the next page already set its own.
 */
export function useRecordTitle(name: string | undefined) {
  useEffect(() => {
    if (!name) return
    const previous = document.title
    const title = `${name} | Sim`
    document.title = title
    return () => {
      if (document.title === title) document.title = previous
    }
  }, [name])
}
