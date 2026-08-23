/** Sidebar identity summary. */

import { useEffect } from 'react'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { identityCan, type IdentityState } from './identity.ts'
import css from './UserBadge.module.css'

/** Props assembled by the sidebar slot renderer. */
export interface UserBadgeInjected {
  hooks: { identity: HostObservable<IdentityState> }
  loadIdentity: () => Promise<void>
}

/** Props assembled by the sidebar slot renderer. */
export type UserBadgeProps = PropsRuntime<'sidebar.footer.action'> & InjectFace<UserBadgeInjected>

/** Signed-in identity summary; account controls live in Settings. */
export function UserBadge({ wide, useIdentity, loadIdentity }: UserBadgeProps): React.ReactNode {
  const identity = useIdentity(value => value)

  useEffect(() => { void loadIdentity() }, [loadIdentity])

  const name = identity.principal?.displayName || identity.principal?.username || '正在加载'
  const username = identity.principal?.username ?? ''
  const isAdmin = identityCan(identity, 'admin.access')

  return (
    <div
      className={`${css.pill}${wide ? '' : ` ${css.rail}`}`}
      title={name}
      aria-label={wide ? `${name} ${isAdmin ? '管理员' : '成员'}` : name}
    >
      <span className={css.avatar}>{initialOf(name)}</span>
      <span className={css.identity}>
        <span className={css.name}>{name}</span>
        <span className={css.username}>{username}</span>
      </span>
      {wide && <span className={css.role}>{isAdmin ? '管理员' : '成员'}</span>}
    </div>
  )
}

/** First grapheme uppercased for the avatar. */
function initialOf(name: string): string {
  const first = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name),
    part => part.segment,
  )[0]
  return (first ?? '?').toUpperCase()
}
