/**
 * The Tests tab's logic seam. The list and a test's results read the legacy workflow-test hooks and
 * contract unchanged; only their views are Platform's.
 */

export type {
  WorkflowTestDetail,
  WorkflowTestRecord,
} from '@/lib/api/contracts/workflow-tests'
export { useWorkflowTestsAccess } from '@/app/(product)/_lib/data/workflow-tests/access'
export {
  testDetailParsers,
  testsParsers,
  testsSortParams,
  testsUrlKeys,
} from '@/app/(product)/_lib/data/workflow-tests/navigation'
export {
  useRefreshWorkflowTest,
  useRunWorkflowTests,
  useWorkflowTest,
  useWorkflowTestRun,
  useWorkflowTests,
} from '@/hooks/queries/workflow-tests'
