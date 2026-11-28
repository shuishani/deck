import type { ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/** Markdown 排版：管家答复和消息正文共用；不渲染原始 HTML。 */
export const MARKDOWN: Components = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  h1: ({ children }) => <h3 className="mt-3 mb-1.5 text-fs14 font-semibold first:mt-0">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-3 mb-1.5 text-fs14 font-semibold first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-2.5 mb-1 font-semibold first:mt-0">{children}</h4>,
  h4: ({ children }) => <h4 className="mt-2.5 mb-1 font-semibold first:mt-0">{children}</h4>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-0.5 pl-5 marker:text-stone-400">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5 marker:text-stone-400">{children}</ol>,
  strong: ({ children }) => <strong className="font-semibold text-stone-900 dark:text-stone-50">{children}</strong>,
  blockquote: ({ children }) => <blockquote className="my-1.5 border-l-2 border-stone-300 pl-3 text-stone-500 dark:border-stone-600">{children}</blockquote>,
  hr: () => <hr className="my-3 border-stone-200 dark:border-stone-700" />,
  pre: ({ children }) => <pre className="scroll-thin my-1.5 overflow-x-auto rounded-lg bg-stone-100 p-2.5 text-fs12 dark:bg-stone-800 [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
  code: ({ children }) => <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[0.92em] dark:bg-stone-800">{children}</code>,
  table: ({ children }) => <div className="scroll-thin my-1.5 overflow-x-auto"><table className="w-full border-collapse text-fs12">{children}</table></div>,
  th: ({ children }) => <th className="border-b border-stone-200 px-2 py-1 text-left font-medium whitespace-nowrap dark:border-stone-700">{children}</th>,
  td: ({ children }) => <td className="border-b border-stone-100 px-2 py-1 align-top dark:border-stone-800">{children}</td>,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" className="break-all text-accent-600 hover:underline">{children}</a>,
}

/** 消息正文和 agent 说明里的 Markdown：段内换行照原样保留，文字里的 @ 交给 mark 高亮。 */
export default function MessageMarkdown({ text, mark = (s) => s }: { text: string; mark?: (text: string) => ReactNode }) {
  const marked = (children: ReactNode) => (typeof children === 'string' ? mark(children) : Array.isArray(children)
    ? children.map((child, i) => (typeof child === 'string' ? <span key={i}>{mark(child)}</span> : child))
    : children)
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{
        ...MARKDOWN,
        p: ({ children }) => <p className="my-1.5 whitespace-pre-wrap first:mt-0 last:mb-0">{marked(children)}</p>,
        li: ({ children }) => <li className="whitespace-pre-wrap">{marked(children)}</li>,
      }}
    >
      {text}
    </Markdown>
  )
}
