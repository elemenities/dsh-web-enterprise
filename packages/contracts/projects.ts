import { z } from 'zod'
import { snapshot } from './chat.js'

const id = z.uuid()
const version = z.number().int().positive()
const name = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\p{Cs}]+$/u)
const fileName = z.string().min(1).max(80)
const user = z.string().regex(/^[\w-]{43}$/)
export const projectCreate = z.strictObject({ name })
export const projectSummary = z.strictObject({ id, name, version, archived: z.boolean(), retired: z.boolean(), manage: z.boolean() })
export const projectDetail = projectSummary.extend({ members: z.array(user) })
export const projectChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rename'), version, name }),
  z.strictObject({ kind: z.literal('archive'), version, archived: z.boolean() }),
  z.strictObject({ kind: z.literal('member'), version, user, add: z.boolean() }),
  z.strictObject({ kind: z.literal('unregister'), version, confirm: id }),
  z.strictObject({ kind: z.literal('delete'), version, confirm: id }),
])
export const fileEntry = z.strictObject({ id, name: fileName, bytes: z.number().int().positive(), artifact: z.boolean(), canDelete: z.boolean() })
export const download = z.strictObject({ name: fileName, text: z.string() })
export const upload = z.strictObject({ version, name: z.string(), text: z.string() })
export const removeFile = z.strictObject({ version, confirm: id })
export const saveArtifact = z.strictObject({ version, name: z.string(), conversation: id, attempt: id })
const mode = z.enum(['chat', 'standard'])
export const workSend = z.strictObject({ mode, project: id.optional(), key: id, text: z.string().trim().min(1).max(4096) })
export const workReceipt = z.strictObject({ id, attempt: id })
export const workItem = z.strictObject({ id, mode, writer: z.boolean(), status: snapshot.shape.status })
export const pending = z.strictObject({ action: z.enum(['question', 'approval']), request: id })
export const answer = z.discriminatedUnion('action', [
  z.strictObject({ attempt: id, request: id, action: z.literal('question'), value: z.enum(['upper', 'lower']) }),
  z.strictObject({ attempt: id, request: id, action: z.literal('approval'), value: z.enum(['allow', 'deny']) }),
])
export const workView = snapshot.extend({ ...workItem.shape, attempt: id, project: id.nullable(), pending: pending.nullable() })
