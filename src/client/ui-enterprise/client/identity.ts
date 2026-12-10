// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Browser identity controller owned by one Enterprise plugin instance. */

import type { Principal } from '@duiba/dsh-api-enterprise-remotes/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'

/** The identity snapshot rendered by Enterprise surfaces. */
export interface IdentityState {
  readonly status: 'loading' | 'authenticated' | 'signed-out'
  readonly principal: Principal | undefined
}

interface SessionProbe {
  readonly authenticated: boolean
  readonly principal?: Principal
}

/** Owns identity polling and publishes stable snapshots to slot-bound hooks. */
export class IdentityController {
  private state: IdentityState = { status: 'loading', principal: undefined }
  private readonly listeners = new Set<() => void>()

  /** Stable observable consumed through the slot renderer's injected hook. */
  readonly store: HostObservable<IdentityState> = {
    getSnapshot: () => this.state,
    subscribe: (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    },
  }

  constructor(
    private readonly request: typeof globalThis.fetch,
    private readonly signedOut: () => void,
  ) {}

  /** Refresh the current account and redirect when the login session is absent. */
  async load(): Promise<void> {
    let next: IdentityState
    try {
      const response = await this.request('/api/auth/session', { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`session probe: ${String(response.status)}`)
      const body = await response.json() as SessionProbe
      next = body.authenticated && body.principal !== undefined
        ? { status: 'authenticated', principal: body.principal }
        : { status: 'signed-out', principal: undefined }
    } catch {
      next = { status: 'signed-out', principal: undefined }
    }
    this.publish(next)
    if (next.status === 'signed-out') this.signedOut()
  }

  private publish(next: IdentityState): void {
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }
}

/**
 * Check whether the current principal has one permission.
 * @param state - current identity snapshot.
 * @param permission - permission key to test.
 * @returns whether the principal carries the permission.
 */
export function identityCan(state: IdentityState, permission: string): boolean {
  return state.principal?.permissions.includes(permission) ?? false
}
