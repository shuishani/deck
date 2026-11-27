import { useEffect, useState } from 'react'
import type { Source } from './api'
// 带扩展名：node 直接跑路由测试时需要。
import { isSource } from './platforms.ts'

export type SettingsTab = 'connections' | 'reminders' | 'ai' | 'access'

export type Route =
  | { name: 'messages'; conversation?: number; anchor?: number; project?: string }
  | { name: 'tasks'; project?: string }
  | { name: 'projects' }
  | { name: 'project'; key: string }
  | { name: 'project-settings'; key: string }
  | { name: 'log' }
  | { name: 'settings'; tab: SettingsTab; source?: Source }

const settingsTabs: SettingsTab[] = ['connections', 'reminders', 'ai', 'access']

export function parse(hash: string): Route {
  const [path, search = ''] = hash.replace(/^#\/?/, '').split('?')
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent)
  const [head, a, ...rest] = parts
  switch (head) {
    case 'messages': {
      const conversation = Number(a)
      const query = new URLSearchParams(search)
      const anchor = Number(query.get('anchor'))
      return {
        name: 'messages',
        conversation: Number.isFinite(conversation) && a ? conversation : undefined,
        anchor: Number.isInteger(anchor) && anchor > 0 ? anchor : undefined,
        ...(query.get('project') ? { project: query.get('project')! } : {}),
      }
    }
    case 'tasks': {
      const project = new URLSearchParams(search).get('project')
      return { name: 'tasks', ...(project ? { project } : {}) }
    }
    case 'projects':
      if (a && rest.length === 1 && rest[0] === 'settings') return { name: 'project-settings', key: a }
      if (rest.length) break
      return a ? { name: 'project', key: a } : { name: 'projects' }
    case 'log':
      return { name: 'log' }
    case 'settings': {
      const query = new URLSearchParams(search)
      const source = query.get('source')
      return {
        name: 'settings',
        tab: settingsTabs.includes(a as SettingsTab) ? (a as SettingsTab) : 'connections',
        source: isSource(source) ? source : undefined,
      }
    }
  }
  return { name: 'messages' }
}

export function href(route: Route): string {
  switch (route.name) {
    case 'messages':
      return `${route.conversation ? `#/messages/${route.conversation}` : '#/messages'}${search({ anchor: route.anchor, project: route.project })}`
    case 'tasks':
      return `#/tasks${search({ project: route.project })}`
    case 'projects':
      return '#/projects'
    case 'project':
      return `#/projects/${encodeURIComponent(route.key)}`
    case 'project-settings':
      return `#/projects/${encodeURIComponent(route.key)}/settings`
    case 'log':
      return '#/log'
    case 'settings':
      return `${route.tab === 'connections' ? '#/settings' : `#/settings/${route.tab}`}${search({ source: route.source })}`
  }
}

function search(params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value))
  const text = query.toString()
  return text ? `?${text}` : ''
}

export function navigate(route: Route) {
  const next = href(route)
  if (window.location.hash !== next) window.location.hash = next
}

const current = () => parse(window.location.hash)

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(current)
  useEffect(() => {
    const onHash = () => setRoute(current())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  return route
}
