import { grant, laboratory } from '../m25/lab.mjs';
import { projectGrants } from '../m25/contract.mjs';

const assigned = ['project.list', 'project.read', 'project.chat'];
const standard = ['agent', 'tool:note'];
const scopes = {
  ava: standard,
  dev: [...standard, ...projectGrants],
  mate: [...assigned, 'project.agent', 'tool:note', 'file.read', 'file.write'],
  reader: assigned,
  guest: assigned,
};
export const employees = Object.entries(scopes).map(([subject, grants]) => ({
  ...grant, subject, name: subject[0].toUpperCase() + subject.slice(1), group: 'employees', tenant: 'north',
  nativeStandard: true, managedProjects: true, grants: [...grant.grants, ...grants],
}));
export const scenario = (t, options) => laboratory(t, { employees, ...options });
