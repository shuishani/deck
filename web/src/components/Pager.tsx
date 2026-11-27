import clsx from 'clsx'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Button } from './ui'

const PAGE_SIZE = 7

/** 列表分页：每页 7 个；页码越界（筛选后变少）时停在最后一页。 */
export function usePaged<T>(rows: T[]) {
  const [page, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)
  return {
    shown: rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE),
    pager: { current, pages, total: rows.length, onPage: setPage },
    reset: () => setPage(0),
  }
}

/** 分页栏：有内容就显示，只有一页时按钮不可点。 */
export function Pager({ label, current, pages, total, onPage, className }: {
  label: string
  current: number
  pages: number
  total: number
  onPage: (page: number) => void
  className?: string
}) {
  if (total === 0) return null
  return (
    <nav aria-label={label} className={clsx('flex items-center justify-end gap-1 py-2 text-fs12 text-stone-500', className)}>
      <span className="mr-2 tabular-nums">
        第 {current + 1} / {pages} 页 · 共 {total} 个
      </span>
      <Button size="sm" variant="ghost" disabled={current === 0} onClick={() => onPage(current - 1)} aria-label="上一页">
        <ChevronLeft className="size-4" />
      </Button>
      <Button size="sm" variant="ghost" disabled={current === pages - 1} onClick={() => onPage(current + 1)} aria-label="下一页">
        <ChevronRight className="size-4" />
      </Button>
    </nav>
  )
}
