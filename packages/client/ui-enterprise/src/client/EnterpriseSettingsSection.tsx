/** Enterprise account, sharing, and administration controls inside Settings. */

import { useEffect, useState, type ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  IconChecklistOutline14, IconLinkOutline16, IconUserOutline16,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { AccountSettings } from './AccountOverlay.tsx'
import { AdminSettings } from './AdminOverlay.tsx'
import { SharedSettings } from './SharedOverlay.tsx'
import type { EnterpriseApi } from './api.ts'
import { identityCan, type IdentityState } from './identity.ts'
import css from './EnterpriseSettingsSection.module.css'

type Tab = 'account' | 'shared' | 'admin'

/** Services injected by the enterprise browser plugin. */
export interface EnterpriseSettingsInjected {
  hooks: { identity: HostObservable<IdentityState> }
  api: EnterpriseApi
  loadIdentity: () => Promise<void>
  signOut: () => Promise<void>
  redirectToLogin: () => void
  openSession: (sessionId: string) => void
}

/** Settings owner props plus the enterprise services. */
export type EnterpriseSettingsSectionProps = PropsRuntime<'settings.section'> & InjectFace<EnterpriseSettingsInjected>

/** One Settings page that owns every enterprise control. */
export function EnterpriseSettingsSection({
  api, close, loadIdentity, openSession, redirectToLogin, signOut, useIdentity,
}: EnterpriseSettingsSectionProps): ReactNode {
  const identity = useIdentity(value => value)
  const isAdmin = identityCan(identity, 'admin.access')
  const [tab, setTab] = useState<Tab>('account')

  useEffect(() => { void loadIdentity() }, [loadIdentity])

  useEffect(() => {
    if (!isAdmin && tab === 'admin') setTab('account')
  }, [isAdmin, tab])

  const principal = identity.principal
  const name = principal?.displayName || principal?.username || '正在加载'
  const username = principal?.username ?? ''
  const tabs: Array<{ id: Tab; label: string; icon: ReactNode }> = [
    { id: 'account', label: '当前账户', icon: <IconUserOutline16 /> },
    { id: 'shared', label: '群组会话', icon: <IconLinkOutline16 /> },
    ...(isAdmin ? [{ id: 'admin' as const, label: '管理后台', icon: <IconChecklistOutline14 /> }] : []),
  ]

  return (
    <section className={css.root}>
      <header className={css.identity}>
        <span className={css.avatar}>{initialOf(name)}</span>
        <span className={css.account}>
          <strong>{name}</strong>
          <small>{username === '' ? '' : `@${username}`}</small>
        </span>
        <span className={css.role}>{isAdmin ? '管理员' : '成员'}</span>
      </header>
      <nav className={css.tabs} aria-label="企业管理导航">
        {tabs.map(item => (
          <button
            key={item.id}
            type="button"
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => { setTab(item.id) }}
          >
            {item.icon}<span>{item.label}</span>
          </button>
        ))}
      </nav>
      <div className={css.content}>
        {tab === 'account' && <AccountSettings api={api} signOut={signOut} redirectToLogin={redirectToLogin} />}
        {tab === 'shared' && <SharedSettings api={api} openSession={openSession} onOpenSession={close} />}
        {tab === 'admin' && isAdmin && <AdminSettings api={api} selfUsername={username} />}
      </div>
    </section>
  )
}

function initialOf(name: string): string {
  const first = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name),
    part => part.segment,
  )[0]
  return (first ?? '?').toUpperCase()
}
