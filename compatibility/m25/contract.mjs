// Private /api/v1 contract. One verified mode/route; never coerce an
// unsupported feature to personal Chat. Responses never contain native IDs.
import { z } from 'zod';

export const base = '/api/v1';
export const model = Object.freeze({ id: 'local', name: 'Local test model' });
export const id = z.uuid();
export const send = z.strictObject({ key: id, text: z.string().trim().min(1).max(4096), model: z.literal('local'), mode: z.literal('chat') });
export const update = z.union([
  z.strictObject({ title: z.string().trim().min(1).max(96) }),
  z.strictObject({ archived: z.boolean() }),
]);
export const listing = z.strictObject({ q: z.string().max(96).optional(), cursor: id.optional(), archived: z.enum(['true', 'false']).optional() });
export const empty = z.strictObject({});
export const localLogin = z.strictObject({ username: z.string().min(1).max(80), password: z.string().min(1).max(256) });

export class Failure extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export function checked(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Failure(400, 'invalid_request');
  return parsed.data;
}
export function requireThat(condition, status = 403, code = 'denied') {
  if (!condition) throw new Failure(status, code);
}

export const actions = Object.freeze({
  list: 'read', history: 'read', events: 'read', search: 'search', create: 'create',
  send: 'send', cancel: 'send', rename: 'update', archive: 'update', delete: 'delete',
});
export function authorize(principal, action, resource) {
  requireThat(principal?.grants.has('chat') && principal.grants.has('model:local') && principal.grants.has('read') &&
    Object.hasOwn(actions, action) && principal.grants.has(actions[action]));
  if (resource !== undefined) {
    requireThat(resource && resource.tenant === principal.tenant && resource.owner === principal.user &&
      !resource.deleted, 404, 'not_found');
  }
}
export function capabilities(principal) {
  const allowed = ['chat', 'model:local', 'read'].every(key => principal.grants.has(key));
  const can = key => allowed && principal.grants.has(key);
  return { personalChat: allowed, search: can('search'), create: can('create') && can('send'),
    send: can('send'), update: can('update'), delete: can('delete'), models: allowed ? [model] : [],
    modes: allowed ? ['chat'] : [], temporaryChat: false, personalAgent: false, projects: false };
}
