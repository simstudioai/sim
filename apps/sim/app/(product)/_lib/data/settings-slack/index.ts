/**
 * Slack Search's organization settings: the app manifest a custom install starts from (read on
 * the server) and the installation types its views draw.
 */

export type {
  SlackSearchInstallationView,
  SlackSearchList,
} from '@/lib/api/contracts/knowledge/slack'
export { readSlackManifest } from '@/app/(product)/_lib/data/settings-slack/manifest'
