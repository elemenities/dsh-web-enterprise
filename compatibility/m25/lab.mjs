// Integration harness only. No provider discovery or production credential
// path. All application and issuer listeners are ephemeral HTTPS loopback.
import { Context } from '@deepseek-ai/cordis';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { startIssuer } from './issuer.mjs';
import { Directory } from './identity.mjs';
import { Supervisor } from './chat.mjs';
import { apply } from './application.mjs';

export const tls = { key: readFileSync(process.env.M25_KEY), cert: readFileSync(process.env.M25_CERT) };
export const scratch = () => mkdtempSync(join(realpathSync(process.env.M24_ROOT), 'work/personal-'));
export const grant = { environmentEnabled: true, nativeChat: true, persistent: true,
  grants: ['chat', 'model:local', 'create', 'send', 'read', 'search', 'update', 'delete'] };

export async function laboratory(t, { local, now, employees = [], timeoutMs = 15000, temporary, management, ingress } = {}) {
  const path = join(scratch(), 'catalog.sqlite');
  const secret = randomBytes(32).toString('base64url');
  const provider = await startIssuer({ secret, tls, employees: employees.map(item => item.subject),
    operators: employees.filter(item => item.group === 'admins').map(item => item.subject) });
  const { issuer } = provider;
  const entries = [
    ...employees.map(item => ({ ...item, issuer })),
    { ...grant, issuer, subject: 'alice', name: 'Alice', tenant: 'north', group: 'employees' },
    { ...grant, issuer, subject: 'bob', name: 'Bob', tenant: 'south', group: 'employees' },
    { ...grant, issuer, subject: 'admin', name: 'Admin', tenant: 'north', group: 'admins', adminApproved: true },
    ...(local ? [{ ...grant, issuer: 'local', subject: 'alice', name: 'Local user', tenant: 'north', group: 'local' }] : []),
  ];
  const directory = new Directory(management ? entries.map(entry => ({ nativeStandard: true, managedProjects: true,
    temporary: !!temporary, ...entry })) : entries);
  const supervisor = new Supervisor(t, new Map([['north', 41001], ['south', 41002]]));
  let context;
  const lab = { provider, directory, supervisor, path, get stopped() { return !context; },
    // Controller configuration only. TLS material, issuer secrets and browser
    // sessions are neither serialized nor restored from a fixture.
    configuration() {
      return { issuer, temporary, management, directory: directory.configuration(), identities: lab.supervisor.identities };
    } };
  lab.stop = async () => {
    if (context) await context[Context.root].fiber.dispose();
    context = undefined;
  };
  lab.restart = async (extended = employees.length > 0) => {
    await lab.stop();
    context = new Context();
    await context.plugin(apply, { path: lab.path, provider, secret, tls, local, directory, supervisor: lab.supervisor,
      now, extended, timeoutMs, temporary, ingress,
      management: management && { ...management, issuer }, ready: result => Object.assign(lab, result) });
  };
  t.after(async () => { await lab.stop(); await provider.close(); });
  await lab.restart();
  return lab;
}
