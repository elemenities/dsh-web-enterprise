// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Enterprise browser plugin: administration surfaces and group-scoped Workspace creation. */

import { createElement } from 'react'
import type { ComponentType, ReactNode } from 'react'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
// Type-only: carries the browser Loader Context merge used for permission-based composition below.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@duiba/dsh-api-enterprise-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DirectoryFlowOwnerProps, DirectoryFlowSlotName } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { EnterpriseApi } from './api.ts'
import { IdentityController } from './identity.ts'
import type { UserBadgeInjected } from './UserBadge.tsx'
import { UserBadge } from './UserBadge.tsx'
import type { EnterpriseSettingsInjected } from './EnterpriseSettingsSection.tsx'
import { EnterpriseSettingsSection } from './EnterpriseSettingsSection.tsx'
import type { EnterpriseDirectoryFlowInjected, WorkspaceCreationScope } from './EnterpriseDirectoryFlow.tsx'
import { EnterpriseDirectoryFlow } from './EnterpriseDirectoryFlow.tsx'
import { installComposerAccessGuard } from './composer-access.ts'

/** Lower priorities shadow the standard directory-flow occupant at priority zero. */
const ENTERPRISE_DIRECTORY_FLOW_PRIORITY = -100

/** Standard picker client entries removed when the current principal cannot create Group Workspaces. */
const DIRECTORY_PICKER_SURFACES = new Set([
  '@deepseek-ai/dsh-client-ui-directory-picker-native',
  '@deepseek-ai/dsh-client-ui-directory-picker-browse',
])

/** Services required by the slot registrations, permission-based picker composition, and their callbacks. */
export const inject = [
  'loader', 'slots', 'sessions', 'conversation', 'remote',
  'remote.authAdmin', 'remote.authGroups', 'remote.sessionAccessRemote',
]

/**
 * Remove the standard picker client entry while leaving its Host backend mounted.
 * Loader disposal retracts both directory-flow registrations before the UI settles.
 * @param ctx - client context carrying the root Loader.
 */
async function withdrawDirectoryPickerSurfaces(ctx: ClientContext): Promise<void> {
  const entries = [...ctx.loader.entries()]
    .filter(entry => DIRECTORY_PICKER_SURFACES.has(entry.options.name))
  for (const entry of entries.reverse()) await ctx.loader.remove(entry.id)
}

/** Render the first lower-priority directory-flow occupant through its registered inject face. */
function renderDirectoryDelegate(
  ctx: ClientContext,
  slotName: DirectoryFlowSlotName,
  owner: DirectoryFlowOwnerProps,
): ReactNode | undefined {
  const delegate = ctx.slots.entries(slotName)
    .find(entry => (entry.options.priority ?? 0) > ENTERPRISE_DIRECTORY_FLOW_PRIORITY)
  if (delegate === undefined) return undefined
  if (delegate.children !== undefined || delegate.store !== undefined || delegate.locale !== undefined) {
    throw new Error(`Enterprise directory-flow delegation does not support composed seats in "${slotName}"`)
  }
  const component = delegate.component as ComponentType<Record<string, unknown>>
  return createElement(component, { ...owner, ...(delegate.inject?.() ?? {}) })
}

function apiOf(ctx: ClientContext): EnterpriseApi {
  return {
    users: () => ctx.remote.authAdmin.users(),
    createUser: (username, displayName, password, roles) =>
      ctx.remote.authAdmin.createUser(username, displayName, password, roles),
    updateUser: (userId, patch) => ctx.remote.authAdmin.updateUser(userId, patch),
    setUserPassword: (userId, password) => ctx.remote.authAdmin.setUserPassword(userId, password),
    deleteUser: userId => ctx.remote.authAdmin.deleteUser(userId),
    changeOwnPassword: (current, next) => ctx.remote.authAdmin.changeOwnPassword(current, next),
    roles: () => ctx.remote.authAdmin.roles(),
    permissions: () => ctx.remote.authAdmin.permissions(),
    createRole: (label, permissions) => ctx.remote.authAdmin.createRole(label, permissions),
    updateRole: (roleId, patch) => ctx.remote.authAdmin.updateRole(roleId, patch),
    deleteRole: roleId => ctx.remote.authAdmin.deleteRole(roleId),
    allGroups: () => ctx.remote.authAdmin.allGroups(),
    deleteGroup: groupId => ctx.remote.authAdmin.deleteGroup(groupId),
    createGroup: name => ctx.remote.authGroups.createGroup(name),
    renameGroup: (groupId, name) => ctx.remote.authGroups.renameGroup(groupId, name),
    addMember: (groupId, username) => ctx.remote.authGroups.addMember(groupId, username),
    removeMember: (groupId, username) => ctx.remote.authGroups.removeMember(groupId, username),
    sharedSessions: () => ctx.remote.sessionAccessRemote.library(),
  }
}

/** Contribute the identity badge and Enterprise Settings section. */
export function apply(ctx: ClientContext): void {
  ctx.inject(
    [
      'loader', 'slots', 'sessions', 'conversation',
      'remote.authAdmin', 'remote.authGroups', 'remote.sessionAccessRemote',
    ],
    (scope: ClientContext) => {
      const redirectToLogin = (): void => { globalThis.location.href = '/login' }
      const identity = new IdentityController(globalThis.fetch.bind(globalThis), redirectToLogin)
      const api = apiOf(scope)
      scope.effect(() => installComposerAccessGuard(scope), 'ui-enterprise: composer write access')
      const signOut = async (): Promise<void> => {
        await globalThis.fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
        redirectToLogin()
      }
      const identityInjected = (): UserBadgeInjected => ({
        hooks: { identity: identity.store },
        loadIdentity: () => identity.load(),
      })
      const settingsInjected = (): EnterpriseSettingsInjected => ({
        hooks: { identity: identity.store },
        api,
        loadIdentity: () => identity.load(),
        signOut,
        redirectToLogin,
        openSession: (sessionId) => { scope.sessions.open(sessionId as SessionId) },
      })

      scope.effect(() => scope.slots.inject('sidebar.footer.action', () => scope.slots.register(
        { name: 'sidebar.footer.action', id: 'enterprise-identity', order: 20, inject: identityInjected },
        UserBadge,
      )), 'ui-enterprise: sidebar badge')

      scope.effect(() => scope.slots.inject('settings.section', () => scope.slots.register(
        {
          name: 'settings.section',
          id: 'enterprise',
          order: 30,
          label: '企业管理',
          inject: settingsInjected,
        },
        EnterpriseSettingsSection,
      )), 'ui-enterprise: settings section')

      scope.inject(['remote.sessionAccessRemote'], async (remoteCtx) => {
        const result = await remoteCtx.remote.sessionAccessRemote.workspaceCreationScopes()
        if (!result.ok || result.value.length === 0) {
          await withdrawDirectoryPickerSurfaces(remoteCtx)
          return
        }
        const scopes: readonly WorkspaceCreationScope[] = result.value
        const beginWorkspaceCreation = async (scopeId: string): Promise<void> => {
          const outcome = await remoteCtx.remote.sessionAccessRemote.beginWorkspaceCreation(scopeId)
          if (!outcome.ok) throw new Error(outcome.error.message)
        }
        const cancelWorkspaceCreation = async (): Promise<void> => {
          await remoteCtx.remote.sessionAccessRemote.cancelWorkspaceCreation()
        }
        const injected = (slotName: DirectoryFlowSlotName): (() => EnterpriseDirectoryFlowInjected) => () => ({
          scopes,
          beginWorkspaceCreation,
          cancelWorkspaceCreation,
          renderDelegate: owner => renderDirectoryDelegate(remoteCtx, slotName, owner),
        })
        remoteCtx.slots.inject('conversation.hero.workspace.directoryFlow', () =>
          remoteCtx.slots.inject('sidebar.workspaces.directoryFlow', function* () {
            yield remoteCtx.slots.register({
              name: 'conversation.hero.workspace.directoryFlow',
              priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY,
              inject: injected('conversation.hero.workspace.directoryFlow'),
            }, EnterpriseDirectoryFlow)
            yield remoteCtx.slots.register({
              name: 'sidebar.workspaces.directoryFlow',
              priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY,
              inject: injected('sidebar.workspaces.directoryFlow'),
            }, EnterpriseDirectoryFlow)
          }))
      })
    },
  )
}
