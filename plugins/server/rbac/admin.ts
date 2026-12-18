import { existsSync, lstatSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import { auditView, policyView, previewView, type confirmation, type preferences, type proposal } from '../../../packages/contracts/admin.js'
import type { Access, Availability, Permission, Policy } from '../../../packages/contracts/identity.js'
import { ApiError } from '../../../packages/contracts/chat.js'
import { Authority, opaque } from '../auth/authority.js'
import type { Caller } from '../conversation/chat.js'
import { capabilities, permits, resolve, userKey } from './policy.js'

type Tenant = Policy['tenants'][number]
type Draft = z.infer<typeof proposal>
type Preference = z.infer<typeof preferences>
const deny = () => new ApiError(403, 'denied')
const conflict = () => new ApiError(409, 'conflict')
const privileged = (grant: Permission) => grant === 'role.manage' || grant === 'audit.read'
const key = (account: Tenant['accounts'][number]) => userKey(account.issuer, account.subject)
const templates: { name: string; allow: Permission[] }[] = [
  { name: 'Chat user', allow: ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search',
    'chat.personal.update', 'chat.personal.delete', 'settings.personal'] },
  { name: 'Personal agent', allow: ['agent.personal.run', 'model.local.use', 'tool.format_note.use'] },
  { name: 'Project member', allow: ['project.list', 'project.read'] },
]

// The offline roster owns privileged groups, all groups of approved
// operators (including denies), identity binding, and the tenant ceiling.
function scope(tenant: Tenant) {
  const reserved = new Set(tenant.accounts.filter(a => a.adminApproved).flatMap(a => a.groups))
  for (const role of tenant.roles) if (role.allow.some(privileged) || role.deny.some(privileged)) reserved.add(role.group)
  const members = tenant.accounts.filter(a => !a.adminApproved && !a.disabled && !a.groups.some(g => reserved.has(g)))
    .map(a => ({ id: key(a), name: a.name, groups: a.groups }))
  const roles = tenant.roles.filter(r => !reserved.has(r.group))
  const grants: Permission[] = tenant.enabled.filter(p => !privileged(p))
  return { reserved, members, roles, grants }
}

function candidate(base: Policy, tenant: Tenant, draft: Draft): Policy {
  if (draft.revision !== base.revision) throw conflict()
  const { reserved, members, roles, grants } = scope(tenant)
  const rollback = 'rollback' in draft
  const change = rollback ? tenant.previous : draft
  if (!change || change.revision !== base.revision) throw conflict()
  const groups = new Set(change.roles.map(r => r.group))
  if (groups.size !== change.roles.length || change.roles.some(r => reserved.has(r.group) ||
      r.allow.some(p => !grants.includes(p)) || r.deny.some(p => !grants.includes(p)))) throw deny()
  const assignments = new Map(change.assignments.map(a => [a.id, a.groups]))
  if (assignments.size !== members.length || change.assignments.length !== members.length) throw deny()
  for (const { id } of members) {
    const list = assignments.get(id)
    if (!list || new Set(list).size !== list.length || list.some(g => !groups.has(g))) throw deny()
  }
  const revision = base.revision + 1
  const updated: Tenant = {
    ...tenant, roles: [...tenant.roles.filter(r => reserved.has(r.group)), ...change.roles],
    accounts: tenant.accounts.map(a => ({ ...a, groups: assignments.get(key(a)) ?? a.groups })),
    settings: rollback ? tenant.previous!.settings : tenant.settings,
    previous: rollback ? undefined : { revision, roles, assignments: members.map(({ id, groups }) => ({ id, groups })),
      settings: tenant.settings ?? [] },
  }
  if (updated.roles.length > 128) throw new ApiError(400, 'invalid_request')
  return { ...base, revision, tenants: base.tenants.map(t => t === tenant ? updated : t) }
}

export class Administration {
  readonly available: Availability
  readonly #lease: DatabaseSync
  readonly #tickets = new WeakMap<Access, { ticket: string; draft: Draft; expires: number }>()

  constructor(private authority: Authority, path: string, chat: Availability) {
    const actions = new Set<Permission>([...chat.native, 'role.manage', 'audit.read', 'settings.personal'])
    this.available = { native: actions, environment: actions, get temporary() { return chat.temporary } }
    const lock = path + '.writer'
    if (existsSync(lock) && !lstatSync(lock).isFile()) throw deny()
    this.#lease = new DatabaseSync(lock, { timeout: 0 })
    try { this.#lease.exec('BEGIN EXCLUSIVE') }
    catch (error) { this.#lease.close(); throw error }
  }

  close() { this.#lease.close() }

  #check(who: Caller, action: Permission) {
    const base = this.authority.current()
    const access = who.access()
    const { tenant: id, user } = access.principal
    const tenant = base.tenants.find(t => t.id === id)
    if (!tenant || !permits(access, action, { tenant: id, owner: user, scope: privileged(action) ? 'tenant' : 'personal',
      retention: 'persistent' }, this.available)) throw deny()
    return { base, tenant, user, access }
  }

  view(who: Caller) {
    const { base, tenant } = this.#check(who, 'role.manage')
    const { roles, members, grants } = scope(tenant)
    return policyView.parse({ revision: base.revision, roles, members, grants,
      templates: templates.map(t => ({ name: t.name, allow: t.allow.filter(p => grants.includes(p)) })),
      rollback: tenant.previous?.revision === base.revision })
  }

  preview(who: Caller, draft: Draft) {
    const { base, tenant, access } = this.#check(who, 'role.manage')
    this.#tickets.delete(access)
    const next = candidate(base, tenant, draft)
    const ticket = opaque()
    const updated = next.tenants.find(t => t.id === tenant.id)!
    const editable = new Set(scope(tenant).members.map(m => m.id))
    // Simulation with all assigned groups asserted. Real OIDC login still
    // requires signed claims; a preview never confers a session or a grant.
    const effective = updated.accounts.filter(a => editable.has(key(a))).map(a => {
      const resolved = resolve(next, a)
      return { id: key(a), grants: resolved ? [...resolved.grants].sort() : [],
        actions: resolved ? capabilities(resolved, this.available) : [] }
    })
    this.#tickets.set(access, { ticket, draft, expires: Date.now() + 120_000 })
    return previewView.parse({ ticket, effective })
  }

  apply(who: Caller, input: z.infer<typeof confirmation>) {
    const { base, tenant, access } = this.#check(who, 'role.manage')
    const entry = this.#tickets.get(access)
    this.#tickets.delete(access)
    if (!entry || input.revision !== base.revision || entry.ticket !== input.ticket || entry.expires <= Date.now()) throw conflict()
    const next = candidate(base, tenant, entry.draft)
    const action = 'rollback' in entry.draft ? 'admin.rollback' : 'admin.apply'
    who.audit(action, 202, '')
    this.authority.replace(base, next, false)
    who.audit(action, 204, '')
  }

  audit(who: Caller) {
    const { tenant } = this.#check(who, 'audit.read')
    return auditView.parse({ entries: this.authority.changes(tenant.id) })
  }

  settings(who: Caller, value?: Preference) {
    const { base, tenant, user } = this.#check(who, 'settings.personal')
    const settings = tenant.settings ?? []
    if (!value) return settings.find(s => s.id === user)?.value ?? { theme: 'system', simple: false }
    const updated = { ...tenant, settings: [...settings.filter(s => s.id !== user), { id: user, value }] }
    who.audit('preferences.update', 202, '')
    this.authority.replace(base, { ...base, tenants: base.tenants.map(t => t === tenant ? updated : t) }, true)
    return value
  }
}
