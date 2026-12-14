// Test overlay only, never a profile dependency or a distributed entry.
import assert from 'node:assert/strict';
import { Service, symbols } from '@deepseek-ai/cordis';

export const inject = ['webServer', 'appReady'];

export function apply(ctx, { expectAuth }) {
  const service = key => {
    const value = ctx.get(key);
    if (!value) return undefined;
    const original = value[symbols.original] ?? value;
    assert.ok(original instanceof Service, `distinct Cordis identity: ${key}`);
    return original;
  };
  const rows = () => [...ctx.loader.entries()];
  const access = () => rows().find(entry => entry.options.name === '@duiba/dsh-web-enterprise/host/session-access.js');
  let previous;
  const report = phase => {
    const current = service('sessionAccess');
    if (phase === 'off') assert.equal(current, undefined);
    if (phase === 'on') assert.ok(current && current !== previous);
    if (phase === 'ready') previous = current;
    process.send({ phase, origin: ctx.webServer.getOrigin(),
      rows: rows().filter(e => e.options.name?.startsWith('@duiba/')).map(e => e.options.name),
      providers: ['connection', 'auth', 'authDirectory', 'sessionAccess'].filter(key => service(key)),
      storage: !!ctx.get('storageDomain'),
    });
  };
  const update = async phase => {
    assert.ok(phase === 'on' || phase === 'off');
    const entry = access();
    await ctx.loader.update(entry.id, { disabled: phase === 'off' });
    if (phase === 'on') await access().fiber.await();
    report(phase);
  };
  ctx.effect(() => {
    // appReady commits the entry tree, not the asynchronous bootstrap hash.
    // Directory publication follows auth.whenReady(); never assume a delay.
    const dispose = ctx.appReady.onReady(() => {
      if (expectAuth) ctx.inject(['authDirectory'], () => report('ready'));
      else queueMicrotask(() => report('ready'));
    });
    process.on('message', update);
    return () => {
      process.off('message', update);
      dispose();
    };
  }, 'M23: loopback profile observer');
}
