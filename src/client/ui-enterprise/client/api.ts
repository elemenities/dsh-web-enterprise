// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Plain callback face injected into the Enterprise Settings components. */

import type {
  AdminUserView, GroupView, RemoteResult, RoleView, SharedSessionRow,
} from '@duiba/dsh-api-enterprise-remotes/client'

export type { AdminUserView, GroupView, RoleView, SharedSessionRow }

/** Browser operations exposed to presentation components without Cordis services. */
export interface EnterpriseApi {
  users(): Promise<RemoteResult<AdminUserView[]>>
  createUser(username: string, displayName: string, password: string, roles: string[]): Promise<RemoteResult<AdminUserView>>
  updateUser(userId: string, patch: { displayName?: string; roles?: string[]; disabled?: boolean }): Promise<RemoteResult<AdminUserView>>
  setUserPassword(userId: string, password: string): Promise<RemoteResult<void>>
  deleteUser(userId: string): Promise<RemoteResult<void>>
  changeOwnPassword(current: string, next: string): Promise<RemoteResult<void>>
  roles(): Promise<RemoteResult<RoleView[]>>
  permissions(): Promise<RemoteResult<string[]>>
  createRole(label: string, permissions: string[]): Promise<RemoteResult<RoleView>>
  updateRole(roleId: string, patch: { label?: string; permissions?: string[] }): Promise<RemoteResult<RoleView>>
  deleteRole(roleId: string): Promise<RemoteResult<void>>
  allGroups(): Promise<RemoteResult<GroupView[]>>
  deleteGroup(groupId: string): Promise<RemoteResult<void>>
  createGroup(name: string): Promise<RemoteResult<GroupView>>
  renameGroup(groupId: string, name: string): Promise<RemoteResult<GroupView>>
  addMember(groupId: string, username: string): Promise<RemoteResult<GroupView>>
  removeMember(groupId: string, username: string): Promise<RemoteResult<GroupView>>
  sharedSessions(): Promise<RemoteResult<SharedSessionRow[]>>
}
