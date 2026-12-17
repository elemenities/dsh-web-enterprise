import { z } from 'zod'
import { assignment, grants, identifier, role } from './identity.js'

const revision = z.number().int().positive()
const member = assignment.extend({ name: z.string().min(1).max(128) })
const roles = z.array(role).max(128)
const ticket = z.string().regex(/^[\w-]{43}$/)
export const policyView = z.strictObject({
  revision, roles, members: z.array(member).max(4096), grants,
  templates: z.array(z.strictObject({ name: identifier, allow: grants })), rollback: z.boolean(),
})
export const proposal = z.union([
  z.strictObject({ revision, roles, assignments: z.array(assignment).max(4096) }),
  z.strictObject({ revision, rollback: z.literal(true) }),
])
export const previewView = z.strictObject({ ticket, effective: z.array(z.strictObject({
  id: identifier, grants, actions: grants,
})).max(4096) })
export const confirmation = z.strictObject({ revision, ticket, confirm: z.literal(true) })
export const auditView = z.strictObject({ entries: z.array(z.strictObject({
  time: z.number().int(), action: identifier, status: z.number().int(), revision,
})).max(100) })
export { preferences } from './identity.js'
