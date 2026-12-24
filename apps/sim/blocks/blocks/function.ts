import { CodeIcon } from '@/components/icons'
import { getDeploymentShape } from '@/lib/core/config/deployment-shape'
import { CodeLanguage, getLanguageDisplayName } from '@/lib/execution/languages'
import { SANDBOX_OUTPUT_DIR } from '@/lib/execution/remote-sandbox/paths'
import type { BlockConfig } from '@/blocks/types'

export const FunctionBlock: BlockConfig = {
  type: 'function',
  name: 'Function',
  description: 'Run custom logic',
  longDescription:
    'This is a core workflow block. Execute custom JavaScript, Python, or Shell code within your workflow. JavaScript without imports runs locally for fast execution, while code with imports, Python, and Shell run in a remote sandbox.',
  bestPractices: `
  - JavaScript code without external imports runs in a local VM for fastest execution.
  - JavaScript code with import/require statements runs in a remote sandbox.
  - Python code always runs in a remote sandbox.
  - Shell code runs CLI commands in a remote sandbox.
  - To import third-party packages or add curated CLI tools, create a sandbox in Settings > Sandboxes and select it under the block's advanced options. Without one, only the default image's packages and commands are available.
  - Can reference workflow variables using <blockName.output> syntax as usual within code. Avoid XML/HTML tags.
  - To read a file from an earlier block, reference its path: <blockName.files[0].path> mounts the file and resolves to its location on the sandbox filesystem, which any language can open. Use <blockName.files[0].base64> instead when you only want the contents inline in JavaScript.
  - Anything the code writes to ${SANDBOX_OUTPUT_DIR} is returned as \`files\`, ready to attach to an email or upload without any extra step.
  - Referencing a file path runs the block in the remote sandbox, so it is slower to start than a plain local JavaScript run.
  `,
  docsLink: 'https://docs.sim.ai/workflows/blocks/function',
  category: 'blocks',
  bgColor: '#FF402F',
  icon: CodeIcon,
  canvasPresentation: {
    defaultTitle: 'Function',
    sentences: { default: [{ text: 'Run', field: 'code', core: true }] },
  },
  subBlocks: [
    {
      id: 'language',
      type: 'dropdown',
      options: () => [
        { label: getLanguageDisplayName(CodeLanguage.JavaScript), id: CodeLanguage.JavaScript },
        { label: getLanguageDisplayName(CodeLanguage.Python), id: CodeLanguage.Python },
        ...(getDeploymentShape().remoteCodeEnabled
          ? [{ label: getLanguageDisplayName(CodeLanguage.Shell), id: CodeLanguage.Shell }]
          : []),
      ],
      placeholder: 'Select language',
      value: () => CodeLanguage.JavaScript,
    },
    {
      id: 'code',
      title: 'Code',
      type: 'code',
    },
    {
      id: 'sandboxId',
      title: 'Sandbox',
      type: 'combobox',
      selectorKey: 'workspace.sandboxes',
      mode: 'advanced',
      searchable: true,
      // Empty means the default image — the picker must never auto-select for us.
      emptyIsValid: true,
      clearOnMissingOption: true,
      createAction: 'sandbox',
      // Refetched whenever `language` changes, so the list is always scoped to
      // sandboxes this block can actually run in.
      dependsOn: ['language'],
      showWhenFeature: 'sandboxes',
      placeholder: 'Default image',
      description:
        'Sim sandbox dependencies, system packages, and managed CLIs available to this block. Shell can use Sim sandboxes from either language. Manage them in Settings > Sandboxes. Leaving this empty runs on the default image.',
    },
    {
      id: 'secretScope',
      title: 'Secret access',
      type: 'dropdown',
      // Only meaningful when an agent calls this block as a tool.
      context: 'tool-input',
      paramVisibility: 'user-only',
      options: [
        { label: 'All secrets', id: 'all' },
        { label: 'Selected secrets', id: 'selected' },
      ],
      value: () => 'all',
      description:
        'Code can read any workspace secret, including ones added later. Narrow this to advertise a specific set to the model.',
    },
    {
      id: 'mountedSecrets',
      title: 'Secrets',
      type: 'dropdown',
      selectorKey: 'workspace.secretNames',
      context: 'tool-input',
      paramVisibility: 'user-only',
      multiSelect: true,
      searchable: true,
      /**
       * Secret names are case-sensitive because code references the exact `{{NAME}}`,
       * so the picker must preserve the displayed casing.
       */
      preserveLabelCase: true,
      condition: { field: 'secretScope', value: 'selected' },
      placeholder: 'Select secrets this tool can read',
    },
  ],
  tools: {
    access: ['function_execute'],
  },
  inputs: {
    code: { type: 'string', description: 'JavaScript, Python, or Shell code to execute' },
    language: { type: 'string', description: 'Language (javascript, python, or shell)' },
    timeout: { type: 'number', description: 'Execution timeout' },
    sandboxId: {
      type: 'string',
      description:
        'Sim sandbox providing dependencies, system packages, and managed CLIs. Selecting or clearing it requires an active Max or Enterprise plan.',
    },
    secretScope: { type: 'string', description: 'Secret access mode: all or selected' },
    mountedSecrets: {
      type: 'json',
      description: 'Workspace secret names this block may read when secretScope is selected',
    },
  },
  outputs: {
    result: {
      type: 'json',
      description: 'Structured result emitted by the executed code',
      mayBeText: true,
    },
    stdout: {
      type: 'string',
      description: 'Console log output and debug messages from function execution',
    },
    files: {
      type: 'file[]',
      description: `Files the code wrote to ${SANDBOX_OUTPUT_DIR}, ready to attach or upload downstream`,
    },
  },
  errorOutputs: {
    errorMessage: {
      type: 'string',
      description:
        'The thrown message alone, without the line and code that error leads with. Use it in a reply to a caller.',
    },
  },
}
