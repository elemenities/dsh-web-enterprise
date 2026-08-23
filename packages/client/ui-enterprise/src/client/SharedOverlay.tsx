/** Read-only library of group-shared Sessions visible to the current identity. */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button, IconLinkOutline16, IconRefreshOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EnterpriseApi, SharedSessionRow } from './api.ts'
import css from './SharedOverlay.module.css'

/** Group-shared Session library. Group assignment is immutable and has no sharing controls. */
export function SharedSettings({ api, openSession, onOpenSession }: {
  api: Pick<EnterpriseApi, 'sharedSessions'>
  openSession: (sessionId: string) => void
  onOpenSession: () => void
}): ReactNode {
  const [rows, setRows] = useState<SharedSessionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const reload = useCallback(async (): Promise<void> => {
    setLoading(true)
    const library = await api.sharedSessions()
    setLoading(false)
    if (!library.ok) {
      setError(library.error.message)
      return
    }
    setRows(library.value)
    setError('')
  }, [api])

  useEffect(() => { void reload() }, [reload])

  const selectSession = (sessionId: string): void => {
    openSession(sessionId)
    onOpenSession()
  }

  return (
    <section className={css.root} aria-labelledby="enterprise-shared-title">
      <header className={css.header}>
        <div><h2 id="enterprise-shared-title">群组会话</h2><p>当前账号可见的群组历史</p></div>
        <Button size="sm" variant="ghost" icon={<IconRefreshOutline16 />} onClick={() => { void reload() }}>
          刷新
        </Button>
      </header>
      {error !== '' && (
        <div className={css.error} role="alert">
          {error}
          <Button size="sm" variant="ghost" onClick={() => { void reload() }}>重试</Button>
        </div>
      )}
      <div className={css.body}>
        {loading
          ? <div className={css.state}>正在加载群组会话…</div>
          : <Library rows={rows} openSession={selectSession} />}
      </div>
      <footer className={css.footer}>
        <span>只有会话创建者可以继续发送消息</span>
      </footer>
    </section>
  )
}

function Library({ rows, openSession }: {
  rows: SharedSessionRow[]
  openSession: (id: string) => void
}): ReactNode {
  if (rows.length === 0) {
    return <Empty icon={<IconLinkOutline16 />} title="暂无群组会话" description="群组成员创建的会话会按群组显示在这里。" />
  }
  return <div className={css.list}>{rows.map(row => (
    <button
      type="button"
      className={css.sessionRow}
      key={row.sessionId}
      onClick={() => { openSession(row.sessionId) }}
    >
      <span className={css.sessionIcon}><IconLinkOutline16 /></span>
      <span className={css.sessionInfo}>
        <strong>{row.title || '未命名会话'}</strong>
        <small>{row.ownerName} · {formatTime(row.updatedAt)}</small>
      </span>
      <span className={css.group}>{row.groupName}</span>
      <span className={css.readonly}>只读</span>
    </button>
  ))}</div>
}

function Empty({ icon, title, description }: { icon: ReactNode; title: string; description: string }): ReactNode {
  return <div className={css.empty}><span>{icon}</span><h3>{title}</h3><p>{description}</p></div>
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}
