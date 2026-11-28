import { useEffect, useState, type ComponentType } from 'react'
import { Button, Dialog } from './ui'

/** 只缓存成功模块和进行中的加载；失败由用户重试，不刷新页面或重放业务请求。 */
export function deferred<P extends object>(load: () => Promise<ComponentType<P>>, title: string) {
  let cached: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null

  function request() {
    if (cached) return Promise.resolve(cached)
    pending ??= load().then((view) => {
      cached = view
      return view
    }).finally(() => { pending = null })
    return pending
  }

  return function Deferred({ when = true, ...props }: P & { when?: boolean; onClose?: () => void }) {
    const [View, setView] = useState(() => cached)
    const [error, setError] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
      if (!when || View) return
      let active = true
      request().then(
        (view) => { if (active) setView(() => view) },
        () => { if (active) setError(true) },
      )
      return () => { active = false }
    }, [when, View, attempt])

    // 首次打开后继续保留面板实例，让关闭和重开不丢失原有输入或回答。
    if (View) return <View {...props as P} />
    if (!when) return null
    const feedback = (
      <div role={error ? 'alert' : 'status'} className="space-y-3 p-4 text-fs13 text-stone-600 dark:text-stone-300">
        <p>{error ? `无法加载${title}。请检查网络后重试；若仍失败，请保留未保存内容后刷新页面。` : `正在加载${title}…`}</p>
        {error && <Button onClick={() => { setError(false); setAttempt((value) => value + 1) }} className="max-md:h-11">重试加载</Button>}
      </div>
    )
    return props.onClose ? <Dialog open trackHistory={false} title={title} onClose={props.onClose}>{feedback}</Dialog> : feedback
  }
}
