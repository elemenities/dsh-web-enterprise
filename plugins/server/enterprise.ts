import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Service, symbols, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-app-boot'

export const name = 'enterprise'
export const inject = ['webServer', 'profileContext', 'appReady', 'appExit']

export function apply(ctx: Context): void {
  const { profileContext: profile, webServer, appReady } = ctx
  const exit = ctx.get('appExit')
  if (!appReady || !exit) throw new Error('enterprise: launcher services unavailable')
  // rc.1 warns on failed third-party rows but leaves siblings running.
  // Ask the launcher to dispose the listener on a rejected composition.
  const refuse = (reason: string) => {
    process.stderr.write(`enterprise: ${reason}\n`)
    exit(1)
  }
  if (profile.name !== 'enterprise' || profile.startedBundles.length !== 1 ||
      profile.startedBundles[0] !== '@duiba/dsh-web-enterprise' || profile.overlayPaths.length) {
    return refuse('requires the standalone enterprise profile without overlays')
  }
  // The launcher and bundle must share one Cordis runtime, not shadow peers.
  const service: unknown = Reflect.get(webServer, symbols.original) ?? webServer
  if (!(service instanceof Service)) return refuse('incompatible Cordis service')
  if (webServer.host !== '127.0.0.1' || webServer.protocol !== 'http:') {
    return refuse('requires the private loopback listener')
  }

  // WebServer enforces deny before dispatch. No upgrade routes or anonymous
  // handlers are mounted in the pre-identity profile.
  ctx.effect(() => webServer.registerFallback({
    auth: 'deny',
    resource: async () => new Response('forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } }),
  }), 'enterprise: fallback refusal')

  const digest = createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex')
  ctx.effect(() => appReady.onReady(() => {
    process.stdout.write(`dsh enterprise: ${webServer.getOrigin()} sha256:${digest}\n`)
  }), 'enterprise: readiness')
}
