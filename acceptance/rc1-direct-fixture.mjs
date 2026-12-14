import { symbols } from '@deepseek-ai/cordis';
import { directCases, validateDirectCases } from './rc1-direct-cases.mjs';
import { compareDirect } from './rc1-direct-registry.mjs';

export const inject = ['webServer', 'appReady'];

function snapshot(ctx) {
  const expected = validateDirectCases(directCases);
  // Check providers at settled readiness, not only an idle listener count.
  // A newly mounted manager can create temporary listeners after startup.
  for (const service of ['deepseekAccount', 'mcpManager', 'mcpAccounts', 'connectorAccounts',
    'sessionLogDeepSeek', 'sessionTelemetry', 'messageFeedback', 'sessionFeedback', 'pluginRecommendations']) {
    if (ctx.get(service) !== undefined) return 'provider-drift';
  }
  if (!ctx.get('deepseekAuth') || !ctx.get('llm') || !ctx.get('auth') || !ctx.get('sessionAccess')) return 'provider-drift';
  const receiver = ctx.get('webServer');
  const server = receiver[symbols.original] ?? receiver;
  const label = server.ctx[symbols.isolate].webServer;
  if (server.name !== 'webServer' || typeof label !== 'symbol' || label !== ctx[symbols.isolate].webServer) return 'observer';
  const events = server.ctx.events;
  return compareDirect(server, events[symbols.original] ?? events, symbols.isolate, expected);
}

function report(difference) {
  process.stdout.write(difference ? `rc1: direct fixture failed ${difference}\n` : 'rc1: direct fixture ready\n');
}

export function apply(ctx) {
  let cancelled = false;
  try {
    ctx.effect(() => {
      // The gateway may register its upgrade in a later synchronous ready
      // callback. The entry URL alone doesn't imply that this has happened.
      const unsubscribe = ctx.appReady.onReady(() => queueMicrotask(() => {
        if (cancelled) return;
        let difference;
        try {
          difference = snapshot(ctx);
        } catch {
          difference = 'observer';
        }
        report(difference);
      }));
      return () => {
        cancelled = true;
        unsubscribe();
      };
    }, 'rc1: WebServer snapshot');
  } catch {
    cancelled = true;
    report('observer');
  }
}
