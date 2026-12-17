import { z } from 'zod'

export const submission = z.strictObject({
  key: z.uuid(), text: z.string().trim().min(1).max(4096), mode: z.literal('chat'), model: z.literal('local'),
})
export type Submission = z.infer<typeof submission>
export const snapshot = z.strictObject({
  cursor: z.number().int().min(0).max(4096),
  messages: z.array(z.strictObject({ id: z.string().regex(/^\d+$/), role: z.enum(['user', 'assistant']), text: z.string().max(8192) })).max(128),
  draft: z.string().max(8192), status: z.enum(['running', 'completed', 'aborted', 'failed']),
})
export type Snapshot = z.infer<typeof snapshot>
export type Operation = 'create' | 'resume' | 'history'
export class ApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503,
    readonly code: 'invalid_request' | 'unauthenticated' | 'denied' | 'not_found' | 'conflict' | 'stale_cursor' |
      'too_large' | 'busy' | 'runtime_unavailable' | 'unavailable') { super(code) }
}
