/** Account-security controls for every authenticated user. */

import { useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconCheckOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EnterpriseApi } from './api.ts'
import css from './AccountOverlay.module.css'

/** Manage the acting user's password and current login session; password changes revoke every session. */
export function AccountSettings({ api, signOut, redirectToLogin }: {
  api: Pick<EnterpriseApi, 'changeOwnPassword'>
  signOut: () => Promise<void>
  redirectToLogin: () => void
}): ReactNode {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (next !== confirm) { setError('两次输入的新密码不一致。'); return }
    setPending(true)
    setError('')
    const result = await api.changeOwnPassword(current, next)
    setPending(false)
    if (!result.ok) { setError(result.error.message); return }
    setChanged(true)
  }

  const leave = async (): Promise<void> => {
    setSigningOut(true)
    await signOut()
  }

  return (
    <section className={css.root} aria-labelledby="enterprise-account-title">
      <header className={css.header}>
        <h2 id="enterprise-account-title">账户与安全</h2>
        <p>管理密码和当前登录状态</p>
      </header>
      {changed
        ? (
          <div className={css.success}>
            <span className={css.successIcon}><IconCheckOutline16 /></span>
            <div>
              <h3>密码已更新</h3>
              <p>为保护账户，所有登录会话都已退出。请使用新密码重新登录。</p>
            </div>
            <Button variant="primary" onClick={redirectToLogin}>重新登录</Button>
          </div>
        )
        : (
          <div className={css.controls}>
            <form className={css.form} onSubmit={(event) => { void submit(event) }}>
              <label>当前密码
                <input type="password" autoComplete="current-password" value={current} onChange={(e) => { setCurrent(e.target.value) }} required />
              </label>
              <label>新密码
                <input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => { setNext(e.target.value) }} required />
                <small>至少 8 位字符</small>
              </label>
              <label>确认新密码
                <input type="password" autoComplete="new-password" minLength={8} value={confirm} onChange={(e) => { setConfirm(e.target.value) }} required />
              </label>
              {error !== '' && <p className={css.error} role="alert">{error}</p>}
              <div className={css.actions}>
                <Button variant="primary" type="submit" disabled={pending}>{pending ? '正在更新…' : '更新密码'}</Button>
              </div>
            </form>
            <div className={css.signOut}>
              <div>
                <h3>退出登录</h3>
                <p>退出当前设备上的登录状态。</p>
              </div>
              <Button
                variant="outline"
                className={css.signOutButton}
                disabled={signingOut}
                onClick={() => { void leave() }}
              >
                {signingOut ? '正在退出…' : '退出登录'}
              </Button>
            </div>
          </div>
        )}
    </section>
  )
}
