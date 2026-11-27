import type { Level } from './api'
import type { Tone } from './components/Tags'

/** 任务优先级，从高到低。颜色只用来表示优先级。 */
export const levels: { id: Level; label: string; dot: string; tone: Tone }[] = [
  { id: 'urgent', label: '紧急', dot: 'bg-red-500', tone: 'red' },
  { id: 'high', label: '高', dot: 'bg-amber-500', tone: 'amber' },
  { id: 'medium', label: '中', dot: 'bg-sky-400', tone: 'sky' },
  { id: 'low', label: '低', dot: 'bg-stone-300 dark:bg-stone-600', tone: 'stone' },
]

export function levelOf(id: Level) {
  return levels.find((level) => level.id === id)!
}
