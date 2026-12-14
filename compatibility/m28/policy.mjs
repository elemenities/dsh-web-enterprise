// M28.A pure role/policy engine. Tenant-scoped administration contracts only;
// no persistence, routing, lab imports or runtime authority. Failures are
// thrown as Failure(400, 'invalid_policy') for every untrusted input shape.
import { projectGrants, Failure } from '../m25/contract.mjs';

const bad = () => { throw new Failure(400, 'invalid_policy'); };
const name = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(s);
const exact = (value, keys) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
  const given = Object.keys(value);
  if (given.length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) return bad();
  return value;
};
const list = (value, max, item) => {
  if (!Array.isArray(value) || value.length > max) return bad();
  return value.map(item);
};

// Literals mirror m25/lab.mjs grant.grants plus the reviewed note tool.
// Administration, audit and operations never belong to editable roles.
const personal = ['chat', 'create', 'send', 'read', 'search', 'update', 'delete'];
export const available = Object.freeze([...projectGrants, ...personal, 'model:local', 'agent', 'tool:note', 'temporary']);
export const templates = Object.freeze([
  { name: 'chat', allow: [...personal, 'model:local'], deny: [] },
  { name: 'agent', allow: [...personal, 'model:local', 'agent', 'tool:note'], deny: [] },
  { name: 'developer', allow: [...personal, 'model:local', 'agent', 'tool:note', ...projectGrants], deny: [] },
  { name: 'temporary', allow: ['temporary', 'model:local'], deny: [] },
].map(template => Object.freeze({ ...template, allow: Object.freeze(template.allow), deny: Object.freeze(template.deny) })));

// Provisioning grants nothing: chat only when no role maps, none otherwise.
const parseProvision = value => {
  if (value === 'none') return value;
  return value === 'chat' ? value : bad();
};
const parseRole = value => {
  const role = exact(value, ['name', 'allow', 'deny']);
  if (!name(role.name)) return bad();
  const allow = list(role.allow, 32, item => {
    if (!available.includes(item)) return bad();
    return item;
  });
  const deny = list(role.deny, 32, item => {
    if (!available.includes(item)) return bad();
    return item;
  });
  if (new Set(allow).size !== allow.length || new Set(deny).size !== deny.length) return bad();
  return { name: role.name, allow, deny };
};
const parseGroup = value => {
  const group = exact(value, ['name', 'roles', 'members']);
  if (!name(group.name)) return bad();
  return { name: group.name, roles: list(group.roles, 64, item => (name(item) ? item : bad())),
    members: list(group.members, 256, item => (typeof item === 'string' && item.length <= 80 ? item : bad())) };
};
const parseAssignment = value => {
  const row = exact(value, ['subject', 'roles']);
  if (typeof row.subject !== 'string' || row.subject.length === 0 || row.subject.length > 80) return bad();
  return { subject: row.subject, roles: list(row.roles, 64, item => (name(item) ? item : bad())) };
};

export function validatePolicy(value, subjects) {
  const policy = exact(value, ['roles', 'groups', 'assignments', 'provision', 'model', 'connector', 'turnLimit']);
  if (!Number.isSafeInteger(policy.turnLimit) || policy.turnLimit < 1 || policy.turnLimit > 4) return bad();
  if (!Array.isArray(subjects) || subjects.length > 1024 ||
      subjects.some(s => typeof s !== 'string' || !s || s.length > 80)) return bad();
  const roleNames = new Set(templates.map(role => role.name));
  const roles = list(policy.roles, 64, role => {
    const item = parseRole(role);
    if (roleNames.has(item.name)) return bad();
    roleNames.add(item.name);
    return item;
  });
  const groupNames = new Set();
  const groups = list(policy.groups, 32, group => {
    const item = parseGroup(group);
    if (groupNames.has(item.name)) return bad();
    groupNames.add(item.name);
    if (new Set(item.members).size !== item.members.length || new Set(item.roles).size !== item.roles.length) return bad();
    return item;
  });
  const assignments = list(policy.assignments, 1024, parseAssignment);
  if (new Set(assignments.map(item => item.subject)).size !== assignments.length) return bad();
  for (const row of assignments) {
    if (!subjects.includes(row.subject) || new Set(row.roles).size !== row.roles.length) return bad();
  }
  for (const row of [...groups, ...assignments]) if (row.roles.some(ref => !roleNames.has(ref))) return bad();
  for (const group of groups) for (const member of group.members) if (!subjects.includes(member)) return bad();
  const provision = parseProvision(policy.provision);
  const model = policy.model === true || policy.model === false ? policy.model : bad();
  const connector = ['disabled', 'local-note'].includes(policy.connector) ? policy.connector : bad();
  return { roles, groups, assignments, provision, model, connector, turnLimit: policy.turnLimit };
}

// Sorted unique union: explicit assignment plus every local group holding the
// subject. Allowlisted IdP group employees map implicitly via Directory, so no
// employee entry is synthesized here. Deny wins globally; a subject with no
// mapped role receives chat only when provisioning allows it.
export function effective(policy, subject) {
  const mapped = policy.assignments.filter(row => row.subject === subject).flatMap(row => row.roles);
  const inGroups = policy.groups.filter(group => group.members.includes(subject)).flatMap(group => group.roles);
  const roles = new Set(mapped.length > 0 || inGroups.length > 0 ? [...mapped, ...inGroups]
    : policy.provision === 'chat' ? ['chat'] : []);
  const allow = new Set(), deny = new Set();
  for (const role of [...templates, ...policy.roles]) if (roles.has(role.name)) {
    role.allow.forEach(item => allow.add(item));
    role.deny.forEach(item => deny.add(item));
  }
  if (policy.model === false) { allow.delete('model:local'); deny.add('model:local'); }
  if (policy.connector !== 'local-note') { allow.delete('tool:note'); deny.add('tool:note'); }
  for (const item of deny) allow.delete(item);
  return [...allow].sort();
}