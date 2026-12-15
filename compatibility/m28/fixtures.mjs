import { grant, laboratory } from '../m25/lab.mjs';

const manager = ['role.manage', 'audit.read', 'operations.read'];
const defaults = { provision: 'chat', model: true, connector: 'local-note', turnLimit: 2 };
export function managedLab(t, { now, requestLimit = 180, workerLimit = 4, ttlMs = 20_000 } = {}) {
  const north = {
    subjects: ['alice', 'dev', 'ava', 'mate'], operators: new Map([['admin', manager], ['auditor', ['audit.read']]]),
    policy: { ...defaults, roles: [{ name: 'assigned', allow: ['project.list', 'project.read', 'project.chat', 'file.read'], deny: [] }],
      groups: [{ name: 'team', members: ['mate'], roles: ['chat', 'assigned'] }],
      assignments: [{ subject: 'dev', roles: ['developer', 'temporary'] }, { subject: 'ava', roles: ['agent'] }] },
  };
  const south = { subjects: ['bob'], operators: new Map([['southadmin', manager]]),
    policy: { ...defaults, roles: [], assignments: [], groups: [] } };
  const employees = ['dev', 'ava', 'mate', 'auditor', 'southadmin'].map(subject => {
    const operator = north.operators.has(subject) || south.operators.has(subject);
    return { ...grant, subject, name: subject[0].toUpperCase() + subject.slice(1), tenant: subject === 'southadmin' ? 'south' : 'north',
      group: operator ? 'admins' : 'employees', adminApproved: operator };
  });
  return laboratory(t, { employees, now, temporary: { enabled: true, storage: 'tmpfs', ttlMs },
    management: { requestLimit, workerLimit, tenants: new Map([['north', north], ['south', south]]) } });
}
