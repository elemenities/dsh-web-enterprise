import { createHash } from 'node:crypto'
import type { Access, Availability, Identity, Permission, Policy, Resource } from '../../../packages/contracts/identity.js'

export function userKey(issuer: string, subject: string): string {
  return createHash('sha256').update(JSON.stringify([issuer, subject])).digest('base64url')
}

// Resolve a live signed identity into effective access, or deny. Grant
// resolution order: trusted live account groups intersect signed claims,
// mapped tenant roles contribute union(allow) minus deny, tenant.enabled
// intersects everything, and administrative permissions additionally
// require the separately approved adminApproved flag. Roles never grant
// implicit content access: every grant must be explicitly listed.
export function resolve(policy: Policy, identity: Identity): Access | undefined {
  if (identity.issuer === 'local' && !policy.local) return undefined
  const claims = new Set(identity.groups)
  for (const tenant of policy.tenants) {
    const account = tenant.accounts.find(a => a.issuer === identity.issuer && a.subject === identity.subject)
    if (!account) continue
    if (account.disabled) return undefined
    const roles = tenant.roles.filter(r => claims.has(r.group) && account.groups.includes(r.group))
    if (!roles.length) return undefined
    const grants = new Set<Permission>()
    for (const role of roles) {
      for (const action of role.allow) if (tenant.enabled.includes(action)) grants.add(action)
    }
    for (const role of roles) for (const action of role.deny) grants.delete(action)
    // The restricted Standard preset always exposes the note tool. An
    // incomplete grant must not admit that preset, even on a direct resume.
    if (!grants.has('model.local.use')) {
      grants.delete('project.chat.run')
      grants.delete('chat.temporary.create')
    }
    if (!grants.has('model.local.use') || !grants.has('tool.format_note.use')) {
      grants.delete('agent.personal.run')
      grants.delete('project.agent.run')
    }
    if (!account.adminApproved) {
      grants.delete('role.manage')
      grants.delete('audit.read')
    }
    return {
      principal: { kind: 'enterprise', user: userKey(identity.issuer, identity.subject), tenant: tenant.id },
      name: account.name,
      grants,
    }
  }
  return undefined
}

// One resource decision. Enforces tenant match, personal-scope ownership,
// native and environment capability, and retention support. Personal
// resources owned by another principal are denied even when the action and
// grant are present; tenant resources belong to the owning tenant. Project
// actions remain denied until explicit membership exists.
export function permits(access: Access, action: string, resource: Resource, available: Availability): boolean {
  if (resource.tenant !== access.principal.tenant) return false
  const permission = action as Permission
  if (!access.grants.has(permission) || !available.native.has(permission) || !available.environment.has(permission)) return false
  switch (action) {
    case 'role.manage':
    case 'audit.read':
      return resource.scope === 'tenant' && resource.retention === 'persistent'
    case 'chat.temporary.create':
      return resource.scope === 'personal' && resource.owner === access.principal.user &&
        resource.retention === 'temporary' && available.temporary
    case 'chat.personal.create':
    case 'chat.personal.read':
    case 'chat.personal.send':
    case 'chat.personal.update':
    case 'chat.personal.delete':
    case 'chat.search':
    case 'settings.personal':
    case 'agent.personal.run':
      return resource.scope === 'personal' && resource.owner === access.principal.user && resource.retention === 'persistent'
    default:
      return false
  }
}

export function capabilities(access: Access, available: Availability): Permission[] {
  const result: Permission[] = []
  for (const action of access.grants) {
    const resource: Resource = {
      tenant: access.principal.tenant, owner: access.principal.user,
      scope: action === 'role.manage' || action === 'audit.read' ? 'tenant' : 'personal',
      retention: action === 'chat.temporary.create' ? 'temporary' : 'persistent',
    }
    // Navigation eligibility only. Projects.require checks the actual membership
    // and requested operation; no project grant authorizes a tenant resource.
    if (action.startsWith('project.') || action.startsWith('file.')) {
      if (available.native.has(action) && available.environment.has(action) &&
          access.grants.has('project.read') && access.grants.has('project.list')) result.push(action)
    } else if (permits(access, action, resource, available)) result.push(action)
  }
  return result.sort()
}
