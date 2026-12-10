// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/**
 * The Session library Remote surface: a member's own group-shared Sessions
 * and the group-scoped library rows. Group scope is fixed when a Session is
 * created. Each call reads the request principal and fails closed without one.
 * @module @duiba/dsh-host-session-access-enterprise/src/remote
 */

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type { Principal } from '@duiba/dsh-auth'
import type { SessionAccessFields, WorkspaceScopeView } from '@duiba/dsh-session-access'
import { EnterpriseSessionAccessService } from './service.ts'
import type { SessionShareView, SharedSessionRow } from './types.ts'
// Type-only: the live Session Context declaration.
import type {} from '@deepseek-ai/dsh-session'

/** Optional read face used when durable Sessions are mounted. */
interface SessionPersistenceList {
  list(): Promise<readonly { id: string; createdAt: string }[]>
}

/** Typed rejection carrying a stable wire code for the client surfaces. */
class ShareError extends Error {
  constructor(code: string, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'ShareError'
  }
}

/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx: Context): Principal {
  const principal = ctx.auth.currentPrincipal()
  if (principal === undefined) throw new ShareError('unauthenticated', 'Sign in first.')
  return principal
}

/** The visibility authority, or a typed rejection when absent. */
function requireAccess(ctx: Context): EnterpriseSessionAccessService {
  const access = ctx.get('sessionAccess')
  if (!(access instanceof EnterpriseSessionAccessService)) {
    throw new ShareError('unavailable', 'The Enterprise Session-access Provider is not mounted in this deployment.')
  }
  return access
}

/** Best-effort display title: the latest title event, else the first user text. */
function sessionTitle(events: ReadonlyArray<{ type: string; data: unknown }>): string {
  let title = ''
  let firstUser = ''
  for (const event of events) {
    if (event.type === 'session/title') {
      const value = (event.data as { title?: unknown } | null)?.title
      if (typeof value === 'string' && value !== '') title = value
    }
    if (firstUser === '' && event.type === 'user/message') {
      const content = (event.data as { content?: unknown } | null)?.content
      if (typeof content === 'string') firstUser = content.slice(0, 48)
      else if (Array.isArray(content)) {
        const text = content.find(part => (part as { type?: string } | null)?.type === 'text') as { text?: string } | undefined
        if (typeof text?.text === 'string') firstUser = text.text.slice(0, 48)
      }
    }
  }
  return title !== '' ? title : firstUser
}

/** The sharing surface. The service key differs from the authority's: one is the RPC namespace, the other the Context service. */
export class SessionAccessGateway extends TypertRemoteService {
  static inject = ['sessionAccess', 'auth', 'authDirectory', 'sessions']

  constructor(ctx: Context) {
    super(ctx, 'sessionAccessRemote')
  }

  /**
   * List the acting user's currently shared sessions.
   * @returns each Session's fixed ownership and group view.
   */
  @Remote('myShares')
  myShares(): SessionShareView[] {
    const principal = requirePrincipal(this.ctx)
    return requireAccess(this.ctx).myShares(principal.userId)
  }

  /**
   * Resolve the acting principal's current access to one visible Session.
   * @param sessionId - target Session.
   * @returns the caller-specific scope and write decision.
   */
  @Remote('sessionAccess')
  sessionAccess(sessionId: string): SessionAccessFields {
    const principal = requirePrincipal(this.ctx)
    const fields = requireAccess(this.ctx).sessionFields(principal, sessionId)
    if (fields === undefined) throw new ShareError('not-found', 'Session not found.')
    return fields
  }

  /**
   * List the group scopes available for a new Workspace.
   * @returns writable group scopes; Personal and administrator audit scopes are excluded.
   */
  @Remote('workspaceCreationScopes')
  workspaceCreationScopes(): WorkspaceScopeView[] {
    const principal = requirePrincipal(this.ctx)
    return requireAccess(this.ctx).workspaceCreationScopes(principal)
  }

  /**
   * Reserve the selected group for the next standard Workspace create request.
   * @param scopeId - target writable group scope.
   */
  @Remote('beginWorkspaceCreation')
  beginWorkspaceCreation(scopeId: string): void {
    const principal = requirePrincipal(this.ctx)
    try {
      requireAccess(this.ctx).beginWorkspaceCreation(principal, scopeId)
    } catch (error) {
      throw new ShareError('workspace-create-rejected', error instanceof Error ? error.message : String(error))
    }
  }

  /** Cancel a reserved Workspace creation after directory selection is dismissed. */
  @Remote('cancelWorkspaceCreation')
  cancelWorkspaceCreation(): void {
    const principal = requirePrincipal(this.ctx)
    requireAccess(this.ctx).cancelWorkspaceCreation(principal)
  }

  /**
   * The library rows the acting user can browse: sessions shared into the
   * user's groups, each with its owner's display name. `feed` supplies the
   * visible summaries the caller already received from `session.list`
   * (titles and update times ride that payload, not a second read here).
   * @returns shared library rows ordered by most recent update.
   */
  @Remote('library')
  async library(): Promise<SharedSessionRow[]> {
    const principal = requirePrincipal(this.ctx)
    const access = requireAccess(this.ctx)
    const persistence = this.ctx.get('sessionPersistence') as SessionPersistenceList | undefined
    const sessions = new Map<string, { title: string; updatedAt: string }>()
    for (const session of this.ctx.sessions.list()) {
      sessions.set(session.id, {
        title: sessionTitle(session.events),
        updatedAt: new Date(session.events.at(-1)?.time ?? session.header.createdAt).toISOString(),
      })
    }
    if (persistence !== undefined) {
      for (const meta of await persistence.list()) {
        if (sessions.has(meta.id)) continue
        sessions.set(meta.id, { title: '', updatedAt: new Date(meta.createdAt).toISOString() })
      }
    }
    const displayNames = new Map<string, string>(
      this.ctx.authDirectory.listUsers()
        .filter(user => user.displayName !== undefined)
        .map(user => [user.userId, user.displayName as string]),
    )
    const nameOf = (ownerId: string): string => {
      if (ownerId === 'system') return 'system'
      return displayNames.get(ownerId) ?? ownerId
    }
    return access.libraryRows(principal, sessions, nameOf)
  }

}
