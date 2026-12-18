import { z } from 'zod'
import { snapshot } from './chat.js'

// The room view is the existing Snapshot with the opaque room identity and
// the absolute lease deadline. No native session id, history or extra fields.
export const temporaryView = snapshot.extend({
  id: z.uuid(),
  expiresAt: z.number().int(),
})
export type TemporaryView = z.infer<typeof temporaryView>

// Strict idempotency key plus bounded, trimmed prompt text.
export const temporarySend = z.strictObject({
  key: z.uuid(),
  text: z.string().trim().min(1).max(4096),
})