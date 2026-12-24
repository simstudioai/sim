import { describe, expect, it } from 'vitest'
import { auditFile, auditPersist } from './check-zustand-v5-selectors'

const FILE = 'apps/sim/components/panel.tsx'

function selectorHits(source: string) {
  return auditFile(FILE, source).map(({ line }) => line)
}

describe('check-zustand-v5-selectors', () => {
  it('flags a whole-store read, a v4 equality argument and selectors that allocate', () => {
    const source = [
      'const a = usePanelStore()',
      'const b = usePanelStore((s) => s.ids, shallow)',
      'const c = usePanelStore((s) => ({ id: s.id }))',
      'const d = usePanelStore((s) => s.items.map((i) => i.id))',
      'const e = useWorkflowRegistry((s) => s.ids ?? [])',
    ].join('\n')
    expect(selectorHits(source)).toEqual([1, 2, 3, 4, 5])
  })

  it('passes field reads, useShallow, primitive-derived returns and annotated exceptions', () => {
    const source = [
      'const a = usePanelStore((s) => s.width)',
      'const b = usePanelStore(useShallow((s) => ({ id: s.id })))',
      'const c = usePanelStore((s) => Object.keys(s.byId).length)',
      '// zustand-v5-safe: the store returns a stable array',
      'const d = usePanelStore((s) => s.items.filter(Boolean))',
    ].join('\n')
    expect(selectorHits(source)).toEqual([])
  })

  it('flags a persist with no partialize, a whole-state one and a deny-list one', () => {
    const header = "import { persist } from 'zustand/middleware'\n"
    const source = [
      "persist((set) => ({}), { name: 'a' })",
      "persist((set) => ({}), { name: 'b', partialize: (state) => ({ ...state }) })",
      "persist((set) => ({}), { name: 'c', partialize: ({ drag, ...rest }) => rest })",
      "persist((set) => ({}), { name: 'd', partialize: (state) => ({ width: state.width }) })",
    ].join('\n')
    expect(auditPersist(FILE, header + source).map(({ line }) => line)).toEqual([2, 3, 4])
  })
})
