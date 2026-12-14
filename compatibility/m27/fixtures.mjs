import { grant, laboratory } from '../m25/lab.mjs';

export function temporaryLab(t, { ttlMs = 20_000, storage = 'tmpfs', enabled = true, now } = {}) {
  const employees = ['tess', 'solo', 'other'].map(subject => ({
    ...grant, subject, name: subject[0].toUpperCase() + subject.slice(1), group: 'employees',
    tenant: subject === 'other' ? 'south' : 'north', persistent: subject !== 'solo', temporary: true,
    grants: [...grant.grants, 'temporary'],
  }));
  return laboratory(t, { employees, temporary: { enabled, storage, ttlMs }, now });
}
