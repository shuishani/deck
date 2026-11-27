/** 会话转任务时预填的项目：明确筛选了其中一个项目，或只关联一个项目；否则留给用户选，不替用户默选。 */
export function taskProject(conversation: { projects: string[] } | undefined, filter?: string): string | null {
  if (!conversation) return null
  if (filter && conversation.projects.includes(filter)) return filter
  return conversation.projects.length === 1 ? conversation.projects[0] : null
}
