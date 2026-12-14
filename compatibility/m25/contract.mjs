// Private /api/v1 contract. One verified model route; never coerce an
// unsupported feature to personal Chat. Responses never contain native IDs.
import { z } from 'zod';

export const base = '/api/v1';
export const model = Object.freeze({ id: 'local', name: 'Local test model' });
export const id = z.uuid();
export const send = z.strictObject({ key: id, text: z.string().trim().min(1).max(4096), model: z.literal('local'),
  mode: z.enum(['chat', 'standard']), project: id.optional() });
export const answer = z.strictObject({ attempt: id, request: id, kind: z.enum(['approval', 'question']),
  value: z.enum(['allow', 'deny', 'upper', 'lower']) });
export const projectName = z.strictObject({ name: z.string().trim().min(1).max(64) });
export const projectChange = z.union([projectName, z.strictObject({ archived: z.boolean() }),
  z.strictObject({ unregister: z.literal(true) })]);
export const membership = z.strictObject({ member: id, active: z.boolean() });
export const upload = z.strictObject({ name: z.string().max(80), text: z.string().min(1).max(8192) });
export const update = z.union([
  z.strictObject({ title: z.string().trim().min(1).max(96) }),
  z.strictObject({ archived: z.boolean() }),
]);
export const listing = z.strictObject({ q: z.string().max(96).optional(), cursor: id.optional(),
  archived: z.enum(['true', 'false']).optional(), project: id.optional() });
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

// Dropping a capability is not a data migration. No unrecognized grant is
// forwarded to the native runtime, even when an operator supplies it.
export const projectGrants = ['project.list', 'project.read', 'project.chat', 'project.agent',
  'project.create', 'project.manage', 'file.read', 'file.write'];
const modes = ['chat', 'standard'];
const has = (p, ...keys) => keys.every(key => p.grants.has(key));
export function canMode(p, mode, project = false) {
  if (!has(p, 'read', 'model:local')) return false;
  if (project && !has(p, 'project.list', 'project.read')) return false;
  if (mode === 'chat') return has(p, project ? 'project.chat' : 'chat');
  return mode === 'standard' && has(p, 'tool:note', project ? 'project.agent' : 'agent');
}
export function projectRights(p, row) {
  const owner = row.owner === p.user && p.grants.has('project.manage');
  const active = !!row.workspace && !row.archived;
  return { manage: owner, files: p.grants.has('file.read'),
    upload: active && has(p, 'file.read', 'file.write'),
    modes: active ? modes.filter(mode => canMode(p, mode, true)) : [] };
}
export function authorizeProject(p, action, row) {
  requireThat(has(p, 'project.list', 'project.read'));
  if (action === 'list') return;
  if (action === 'create') return requireThat(p.grants.has('project.create'));
  requireThat(row && row.tenant === p.tenant && row.member === p.user, 404, 'not_found');
  const rights = projectRights(p, row);
  requireThat(['read', 'manage', 'files', 'upload'].includes(action) && (action === 'read' || rights[action]));
}
export const actions = Object.freeze({
  list: 'read', history: 'read', events: 'read', search: 'search', create: 'create',
  send: 'send', cancel: 'send', answer: 'send', rename: 'update', archive: 'update', delete: 'delete',
});
export function authorize(p, action, resource) {
  requireThat(Object.hasOwn(actions, action) && has(p, 'read', 'model:local', actions[action]));
  requireThat(resource && resource.tenant === p.tenant && !resource.deleted, 404, 'not_found');
  const viewing = ['list', 'search', 'history', 'events'].includes(action);
  // The catalog has already checked current membership for every project row.
  requireThat(resource.owner === p.user || (viewing && resource.project), 404, 'not_found');
  requireThat(canMode(p, resource.mode, !!resource.project));
  if (action === 'answer') requireThat(resource.mode === 'standard');
}
export function mayUseTemporary(p) {
  return has(p, 'temporary', 'model:local');
}
export function capabilities(p, available = false) {
  const personal = modes.filter(mode => canMode(p, mode));
  const projects = has(p, 'project.list', 'project.read');
  const temporaryChat = available && mayUseTemporary(p);
  const eligible = personal.length > 0 || projects || temporaryChat;
  const can = key => eligible && p.grants.has(key);
  return { personalChat: personal.includes('chat'), search: can('search'), create: can('create') && can('send'),
    send: can('send'), update: can('update'), delete: can('delete'), models: can('model:local') ? [model] : [],
    modes: personal, temporaryChat, personalAgent: personal.includes('standard'), projects,
    createProject: projects && can('project.create') };
}
