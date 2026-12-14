import { randomBytes, timingSafeEqual } from 'node:crypto';

const operations = new Set(['stat', 'page', 'create', 'resume', 'prompt', 'cancel', 'flush',
  'answer', 'register', 'rename', 'unregister', 'workspace']);
const coordinates = ['tenant', 'user', 'conversation', 'store', 'session'];

// Controller-only: never return the driver handle, a raw pipe, launch options
// or the bootstrap capability to a caller. An assignment lasts one boot.
export function openBroker(worker, assignment) {
  if (!worker.ready || worker.session !== assignment.session || worker.store !== assignment.store ||
      coordinates.some(key => typeof assignment[key] !== 'string' || !assignment[key])) throw new Error('invalid assignment');
  const scope = { ...assignment };
  const secret = randomBytes(32);
  const audit = [];
  const record = (method, outcome) => audit.push({ operation: operations.has(method) ? method : 'unknown', outcome });
  worker.closed.then(() => secret.fill(0));
  const grant = Object.freeze({ ...scope, proof: secret.toString('hex') });

  async function call(caller, method, params = {}) {
    if (!worker.ready) throw new Error('not ready');
    if (!operations.has(method) || coordinates.some(key => caller?.[key] !== scope[key]) ||
        typeof caller.proof !== 'string' || !/^[0-9a-f]{64}$/.test(caller.proof) ||
        !timingSafeEqual(Buffer.from(caller.proof, 'hex'), secret)) {
      record(method, 'denied');
      throw new Error('access denied');
    }
    try {
      const result = await worker.call(method, params);
      record(method, 'ok');
      return result;
    } catch (error) {
      record(method, 'failed');
      throw error;
    }
  }
  return { grant, call, audit: () => structuredClone(audit) };
}
