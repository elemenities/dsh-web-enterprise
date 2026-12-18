import { z } from 'zod'

// Only the enterprise controller owns sessions. Legacy dsh_session cookies and
// OIDC transactions never cross profiles or survive a controller restart.
// Reauthentication is mandatory; local verifier records are provisioned offline,
// never imported by email or by opening the legacy writable auth domain.
const label = z.string().trim().min(1).max(128)
export const identifier = z.string().min(1).max(255).refine(s => s === s.trim() && !/\p{Cc}/u.test(s))
const https = z.string().refine(value => {
  try { const u = new URL(value); return u.protocol === 'https:' && u.origin === value } catch { return false }
})
const permission = z.enum(['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search',
  'chat.personal.update', 'chat.personal.delete',
  'chat.temporary.create', 'agent.personal.run', 'project.list', 'project.read', 'project.create',
  'project.manage', 'project.chat.run', 'project.agent.run', 'file.read', 'file.write',
  'model.local.use', 'tool.format_note.use', 'settings.personal', 'role.manage', 'audit.read'])
export const grants = z.array(permission).max(64)
export const role = z.strictObject({ group: identifier, allow: grants, deny: grants })
export const assignment = z.strictObject({ id: identifier, groups: z.array(identifier).max(64) })
export const preferences = z.strictObject({ theme: z.enum(['system', 'light', 'dark']), simple: z.boolean() })
const settings = z.array(z.strictObject({ id: identifier, value: preferences })).max(4096)
const account = z.strictObject({
  issuer: z.union([https, z.literal('local')]), subject: identifier, name: label,
  username: identifier.optional(),
  groups: z.array(identifier).max(64), disabled: z.boolean(), adminApproved: z.boolean(),
  passwordHash: z.string().regex(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/).optional(),
}).refine(a => (a.issuer === 'local') === !!a.passwordHash)
const tenant = z.strictObject({
  id: identifier, enabled: grants, roles: z.array(role).max(128), accounts: z.array(account).max(4096),
  settings: settings.optional(),
  previous: z.strictObject({
    revision: z.number().int().positive(), roles: z.array(role).max(128),
    assignments: z.array(assignment).max(4096), settings,
  }).optional(),
})
export const policySchema = z.strictObject({
  version: z.literal(1), revision: z.number().int().positive(), local: z.boolean(),
  oidc: z.strictObject({ issuer: https, clientId: identifier }).optional(),
  lifetimeSeconds: z.number().int().min(1).max(900), tenants: z.array(tenant).min(1).max(128),
}).refine(p => {
  const subjects = new Set<string>()
  const usernames = new Set<string>()
  const ids = new Set<string>()
  for (const t of p.tenants) {
    if (ids.has(t.id)) return false
    ids.add(t.id)
    for (const a of t.accounts) {
      const key = JSON.stringify([a.issuer, a.subject])
      if (subjects.has(key) || (a.issuer !== 'local' && p.oidc?.issuer !== a.issuer)) return false
      if (a.issuer === 'local') {
        const username = a.username ?? a.subject
        if (usernames.has(username)) return false
        usernames.add(username)
      } else if (a.username !== undefined) return false
      subjects.add(key)
    }
  }
  return p.local || !!p.oidc
})
export type Policy = z.infer<typeof policySchema>
export type Permission = z.infer<typeof permission>
export type Identity = { issuer: string; subject: string; groups: readonly string[] }
export type Principal = { readonly kind: 'enterprise'; readonly user: string; readonly tenant: string }
export type Access = { principal: Principal; name: string; grants: ReadonlySet<Permission> }
export type Resource = { tenant: string; owner: string; scope: 'personal' | 'tenant'; retention: 'persistent' | 'temporary' }
export type Availability = { native: ReadonlySet<Permission>; environment: ReadonlySet<Permission>; temporary: boolean }
export type Transaction = { verifier: string; state: string; nonce: string }
