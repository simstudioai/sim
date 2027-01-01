import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { TodoistQuickAddTaskParams, TodoistTaskResponse } from '@/tools/todoist/types'
import {
  mapTask,
  optionalText,
  TASK_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistQuickAddTaskTool: ToolConfig<TodoistQuickAddTaskParams, TodoistTaskResponse> = {
  id: 'todoist_quick_add_task',
  name: 'Todoist Quick Add Task',
  description:
    "Create a task from one line of text the way Todoist's Quick Add reads it: due dates in plain words, #Project, /Section, @label, p1 to p4 priority and +assignee.",
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    text: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Task text in Quick Add syntax, such as "Send report tomorrow at 9am #Work @email p1". Write #My\\ Project for a name with spaces',
    },
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comment to add to the new task. Ignored when the plan has no comments',
    },
    reminder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Reminder time in plain words, such as "tomorrow at 8am". Ignored when the plan has no reminders',
    },
    autoReminder: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Add the user's default reminder when the task has a due time (default false)",
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/tasks/quick'),
    body: (params) =>
      filterUndefined({
        text: params.text,
        note: optionalText(params.note),
        reminder: optionalText(params.reminder),
        auto_reminder: toBooleanFromInput(params.autoReminder),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { task: mapTask(await response.json()) },
  }),
  outputs: {
    task: { type: 'object', description: 'The created task', properties: TASK_PROPERTIES },
  },
}
