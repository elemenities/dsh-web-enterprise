import { readFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { Authority } from '../auth/authority.js'

const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
}
const html = 'text/html; charset=utf-8'

// Preserve the authentication status. Never reflect the callback URL, issuer
// diagnostics or codes into the document, even for a malformed transaction.
export function loginFailure(res: ServerResponse, status: number) {
  res.writeHead(status, { ...headers, 'Content-Type': html }).end(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Sign-in failed · Stillroom</title><link rel="stylesheet" href="/stillroom.css">' +
    '<main id="login"><div><h1>Sign-in failed</h1><p>Your sign-in could not be verified.</p><a href="/">Return to Stillroom</a></div></main></html>')
}

export function mountShell(ctx: Context, authority: Authority) {
  const index = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const script = readFileSync(new URL('./stillroom.js', import.meta.url))
  const style = readFileSync(new URL('./stillroom.css', import.meta.url))
  const register = (path: string, type: string, content: () => string | Buffer) => {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, auth: 'anonymous', handler(req, res) {
      if (req.url !== path || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(403, headers).end()
        return
      }
      let body
      try { body = content() } catch { res.writeHead(503, headers).end(); return }
      res.writeHead(200, { ...headers, 'Content-Type': type }).end(req.method === 'HEAD' ? undefined : body)
    } }), `enterprise: shell ${path}`)
  }
  register('/', html, () => {
    const { local, oidc } = authority.current()
    return index.replace('<html ', `<html data-local="${local}" data-oidc="${!!oidc}" `)
  })
  register('/stillroom.js', 'text/javascript; charset=utf-8', () => script)
  register('/stillroom.css', 'text/css; charset=utf-8', () => style)
}
