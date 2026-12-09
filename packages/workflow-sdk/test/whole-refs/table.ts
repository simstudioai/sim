// @sim-sdk 1
// Table params written as one whole reference, the way an agent passes a computed row or filter.

import { fn, js, table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Whole refs', {}, () => {
  const start = trigger.start('Start', {})
  const build = fn('Build', { code: js`return { row: { email: 'a@b.co' }, filter: [] }` })
  const insert = table.insertRow('Insert', { tableId: table('leads'), data: build.result.row })
  const upsert = table.upsertRow('Upsert', { tableId: table('leads'), data: build.result.row })
  const batch = table.batchInsertRows('Batch', { tableId: table('leads'), rows: build.result })
  const query = table.queryRows('Query', {
    tableId: table('leads'),
    filterInput: build.result.filter,
  })
  start.to(build).to(insert).to(upsert).to(batch).to(query)
})
