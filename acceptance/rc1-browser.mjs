import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from 'playwright'
import { createDirectBrowser } from './rc1-direct-browser.mjs'
import { checkNoticeResult, noticeArgs, noticeNamespace } from './rc1-fetch.mjs'
import { cardSample, pluginMethods } from './rc1-plugin-cases.mjs'
import { captureNames } from './rc1-release-gate.mjs'
import { browserMinimums, roleCases, unaryCases } from './rc1-unary-cases.mjs'
import { auditPost, checkBrowserMinimums, validateCases } from './rc1-unary.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const add = page => button(page, /^(添加工作区|Add workspace)$/)
const picker = page => dialog(page, /^(选择工作区目录|Select Workspace Directory)$/)
const editPath = /^(编辑路径|Edit path)$/
const access = 'sessionAccessRemote/'
const editableComposer = page => page.locator('[data-composer-input]:visible[contenteditable="true"]:not([aria-disabled="true"])')
const groupSession = state => state.sessions.find(session => session.id === state.groupSessionId)
const pluginPrefixes = Object.keys(pluginMethods).map(namespace => `/api/${namespace}/`)
const selectedSession = (page, id) => page.locator(`[data-row-key="session:${id}"][aria-selected="true"]`)
const referenceChip = page => page.locator('[data-composer-chip="reference"]')
const plugins = /^(插件|Plugins)$/
const globalPanels = page => page.getByRole('navigation', { name: /^(全局面板|Global panels)$/ })
const pageTimeout = 6000

function directResponse(response, mime) {
  const headers = response.headers()
  return response.status() === 200 && !response.request().redirectedFrom() && !Object.hasOwn(headers, 'location')
    && headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === mime
}

// Enroll at request start: a late response from an earlier document cannot
// establish a witness for this one, even when both requests have the same URL.
function observeDirect(page, origin, role, username, fail) {
  const proof = createDirectBrowser(role)
  const root = `${origin}/`
  const login = `${origin}/api/auth/login`
  const logout = `${origin}/api/auth/logout`
  const session = `${origin}/api/auth/session`
  const bootOperation = role === 'new member' ? 'settings/describe' : `${access}workspaceCreationScopes`
  const operation = `${origin}/api/${bootOperation}`
  let current

  page.on('request', request => {
    const stage = current
    if (!stage) return
    try {
      const url = request.url()
      if (!url.startsWith(root) || request.frame() !== page.mainFrame()) return
      const { results, kind } = stage
      if (kind === 'logout') {
        if (url !== logout || request.method() !== 'POST') return
      } else if (url === login && request.method() === 'POST') {
        if (kind !== 'login' || results.has(root)) return
      } else if (url === operation && request.method() === 'POST') {
        // A prior document's outstanding settings or scope request cannot satisfy observe().
        if (results.has(root)) stage.requests.add(request)
        return
      } else {
        if (request.method() !== 'GET') return
        if (url === root && request.isNavigationRequest()) {
          if (results.has(root)) return fail()
        } else {
          if (!results.has(root)) return
          if (url !== session) {
            if (request.resourceType() !== 'script') return
            if (!url.startsWith(`${root}plugins/`) && !/^\/assets\/.*\.js$/.test(new URL(url).pathname)) return
          }
        }
      }
      // The first session probe (or script request) owns its result even if
      // another component makes a successful duplicate request.
      if (results.has(url)) return
      results.set(url, undefined)
      stage.requests.add(request)
    } catch {
      fail()
    }
  })

  function capture(stage, url, valid) {
    stage.results.set(url, valid)
    stage.notify?.()
  }
  page.on('response', response => {
    const stage = current
    if (!stage || stage.kind === 'logout') return
    try {
      if (!stage.requests.has(response.request())) return
      const url = response.url()
      if (url === operation) return // The unary waiter owns this response.
      const mime = url === root ? 'text/html' : url === login || url === session ? 'application/json' : 'text/javascript'
      const valid = directResponse(response, mime)
      if (url !== session || !valid) return capture(stage, url, valid)
      stage.session = response.json()
        .then(body => body?.authenticated === true && body.principal?.username === username)
        .catch(() => false)
        .then(ok => capture(stage, url, ok))
    } catch {
      fail()
    }
  })

  return {
    begin(kind) {
      const token = proof.begin(kind)
      current = { kind, requests: new WeakSet(), results: new Map() }
      return token
    },
    enrolled: response => current?.requests.has(response.request()) === true,
    record: proof.record,
    async end(token, scripts) {
      if (scripts) {
        const { results, kind } = current
        const required = { document: root, session, dist: scripts.dist, plugin: scripts.plugin }
        if (kind === 'login') required.login = login
        const witnesses = Object.entries(required)
        const ready = () => witnesses.every(([, url]) => results.get(url) !== undefined)
        if (!ready()) {
          await new Promise(resolve => {
            const timeout = setTimeout(resolve, pageTimeout)
            current.notify = () => {
              if (!ready()) return
              clearTimeout(timeout)
              resolve()
            }
          })
        }
        for (const [label, url] of witnesses) {
          const valid = results.get(url)
          if (valid !== undefined) proof.record(token, label, valid)
        }
      }
      proof.end(token)
      current = undefined
    },
    settle: () => current?.session,
    finish: proof.finish,
  }
}

async function checkBootModules(page) {
  const { modules, dist, plugin } = await page.evaluate(() => {
    const { entries, batches } = window.__DSH_BOOT__
    const bootstrap = new Set(batches.filter(batch => batch.phase === 'bootstrap')
      .map(batch => new URL(batch.url, document.baseURI).href))
    const dist = Array.from(document.querySelectorAll('script[type="module"][src]'))
      .find(script => /^\/assets\/.*\.js$/.test(new URL(script.src).pathname))
    const plugin = Array.from(document.querySelectorAll('head script[src]')).find(script => bootstrap.has(script.src))
    return {
      modules: entries.map(row => row.id),
      dist: dist?.src,
      plugin: plugin?.src.startsWith(`${location.origin}/plugins/`) ? plugin.src : undefined,
    }
  })
  assert.ok(modules.includes('@duiba/dsh-web-enterprise'))
  for (const name of ['sidebar', 'chat', 'entry-customization', 'input-trigger', 'commands']) {
    assert.ok(modules.includes(`@deepseek-ai/dsh-client-ui-${name}`), `missing ${name}`)
  }
  for (const name of ['open-in-app', 'plugin-manager', 'action-cards', 'creation-recommendations', 'plugin-recommendations', 'reference']) {
    assert.ok(!modules.includes(`@deepseek-ai/dsh-client-ui-${name}`), `unexpected ${name}`)
  }
  return { dist, plugin }
}

// Observe the application's unary calls, including void results. Never record the envelopes.
async function observe(page, method, action, enrolled) {
  const [response] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === `/api/${method}` && res.request().method() === 'POST'
      && (!enrolled || enrolled(res))),
    action(),
  ])
  return rpcValue(response, method)
}

async function rpcValue(response, method) {
  assert.equal(response.status(), 200)
  const request = response.request().postDataJSON()
  const body = await response.json()
  assert.equal(request.method, method)
  assert.ok(request.type === 'client-request' && body.type === 'server-response')
  assert.ok(typeof request.rpcId === 'string' && request.rpcId && request.rpcId === body.rpcId)
  assert.equal(body.result.ok, true)
  return body.result.value
}

async function installOnboardingHandlers(page) {
  // Dismiss stock first-run screens through their own actions, without starting external sign-in.
  for (const [title, action] of [
    [/^(预览版说明|Preview Notice)$/, /^(继续|Continue)$/],
    [/^(开始使用|Get started)$/, /^(关闭|Close)$/],
    [/^(添加一个 API Key 开始使用|Add an API key to get started)$/, /^(稍后配置|Configure later)$/],
  ]) {
    const modal = dialog(page, title)
    await page.addLocatorHandler(modal, () => button(modal, action).click())
  }
}

async function openSettings(page) {
  const settings = /^(设置|Settings)$/
  const menu = button(page, /^(账号菜单|Account menu)$/)
  const launcher = menu.or(button(page, settings))
  await launcher.click()
  if (await menu.isVisible()) await page.getByRole('menuitem', { name: /^(设置|Settings)/ }).click()
  const panel = page.locator('[data-shortcut-modal="settings"]')
  await panel.waitFor()
  return panel
}

async function checkBatch(request) {
  const args = request.postDataJSON().payload.args
  assert.ok(isDeepStrictEqual(Object.keys(args), ['refs']))
  const { refs } = args
  assert.ok(Array.isArray(refs) && refs.length > 0 && refs.length <= 64 && refs.every(ref => typeof ref === 'string'))
  const response = await request.response()
  assert.equal(response.headers()['cache-control'], 'private, no-store')
  const value = await rpcValue(response, 'credentials/describe')
  assert.ok(Object.keys(value).length === refs.length && refs.every(ref => {
    const info = value[ref]
    return typeof info?.configured === 'boolean' && info.writable === false && Object.keys(info).length === 2
  }))
}

async function checkModels(panel, audit) {
  const models = button(panel, /^(模型|Models)$/)
  await models.click()
  await models.and(panel.locator('[aria-current="true"]')).waitFor()
  await panel.getByText(/^(当前部署的设置文档为只读。|The settings document is read-only in this deployment\.)$/).waitFor()
  const addProvider = button(panel, /^(添加模型提供商|Add model provider)$/)
  await addProvider.waitFor()
  assert.ok(await addProvider.isDisabled())
  // The store can preload during onboarding, and becomes ready even on a failed credential read.
  assert.ok(audit.batches.length > 0)
  await Promise.all(audit.batches)
  // The unconfigured provider opens its setup card even in read-only mode.
  // Dismiss it through the UI before taking evidence or switching sections.
  const setup = panel.locator('li:has(input[type=password]:visible)')
  if (await setup.count()) {
    assert.ok(await setup.locator('input[type=password]').isDisabled())
    await button(setup, /^(取消|Cancel)$/).click()
    await setup.waitFor({ state: 'hidden' })
  }
}

async function enterprise(page, account, admin) {
  return selectEnterprise(await openSettings(page), account, admin)
}

async function selectEnterprise(panel, account, admin) {
  await button(panel, '企业管理').click()
  const tabs = panel.getByRole('navigation', { name: '企业管理导航' })
  await button(tabs, '当前账户').waitFor()
  await button(tabs, '群组会话').waitFor()
  await panel.getByText(`@${account.username}`, { exact: true }).waitFor()
  assert.equal(await button(tabs, '管理后台').count(), admin ? 1 : 0)
  return panel
}

async function createMember(page, panel) {
  await button(panel, '管理后台').click()
  await button(panel, '添加用户').click()
  const username = 'rc1-browser-member'
  const displayName = 'Browser Member'
  const password = randomBytes(24).toString('base64url')
  await panel.getByLabel('登录名').fill(username)
  await panel.getByLabel('显示名').fill(displayName)
  await panel.getByLabel('初始密码').fill(password)
  await observe(page, 'authAdmin/createUser', () => button(panel, '创建用户').click())
  await panel.getByLabel('初始密码').waitFor({ state: 'detached' })
  const row = panel.getByRole('row').filter({ hasText: `@${username}` })
  for (const label of [displayName, 'member', '正常']) await row.getByText(label, { exact: true }).waitFor()
  await row.scrollIntoViewIfNeeded()
  return { username, password }
}

async function loginFields(page, account) {
  await page.locator('#username').fill(account.username)
  await page.locator('#password').fill(account.password)
}

async function signOut(page, panel, origin, direct) {
  await button(panel, '当前账户').click()
  const stage = direct.begin('logout')
  const [logout] = await Promise.all([
    page.waitForResponse(response => response.url() === `${origin}/api/auth/logout`
      && response.request().method() === 'POST' && direct.enrolled(response)),
    button(panel, '退出登录').click(),
  ])
  const valid = directResponse(logout, 'application/json')
  await page.waitForURL(`${origin}/login`)
  await page.locator('#username').waitFor()
  assert.ok(!(await page.context().cookies(origin)).some(cookie => cookie.name === 'dsh_session'))
  direct.record(stage, 'logout', valid)
  await direct.end(stage)
}

async function clearDraft(input) {
  await input.press('Control+a')
  await input.press('Backspace')
  await input.filter({ hasText: /^$/ }).waitFor()
}

async function sessionDrag(page, state, targetId, audit) {
  assert.ok(targetId !== state.groupSessionId, 'drag needs distinct sessions')
  const selected = selectedSession(page, targetId)
  const input = editableComposer(page)
  await selected.waitFor()
  await input.waitFor()
  const workspace = page.locator(`[data-row-key="workspace:${state.groupWorkspaceId}"]`)
  if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
  const source = page.locator(`[data-row-key="session:${state.groupSessionId}"][draggable=true]`)
  await source.hover()
  const from = await source.boundingBox()
  const to = await input.boundingBox()
  assert.ok(from && to, 'missing drag bounds')
  audit.suppressFailureShot = true

  // Observe React's drag data after it bubbles from the row. Do not accept or synthesize a drop.
  const observation = await input.evaluateHandle((editor, id) => {
    const controller = new AbortController()
    const options = { signal: controller.signal, passive: true }
    const { promise, resolve } = Promise.withResolvers()
    let started = false
    let over = false
    const finish = ended => {
      clearTimeout(timeout)
      controller.abort()
      resolve(started && over && ended)
    }
    const timeout = setTimeout(() => finish(false), 5000)
    document.addEventListener('dragstart', event => {
      started = event.isTrusted && event.dataTransfer?.getData('application/x-dsh-session') === id
    }, options)
    editor.addEventListener('dragover', event => {
      if (started && event.isTrusted) over = true
    }, options)
    document.addEventListener('dragend', event => finish(event.isTrusted), options)
    return { promise }
  }, state.groupSessionId)
  try {
    const y = from.y + from.height / 2
    const x = to.x + to.width / 8
    const dropY = to.y + to.height / 2
    await page.mouse.move(from.x + from.width / 2, y)
    await page.mouse.down()
    // Leave the sidebar horizontally so no other row becomes a reorder target.
    await page.mouse.move(x, y, { steps: 8 })
    await page.mouse.move(x, dropY)
    await page.mouse.move(x + 2, dropY)
    await page.mouse.up()
    assert.ok(await observation.evaluate(result => result.promise), 'incomplete trusted session drag')
  } finally {
    await observation.dispose()
  }
  assert.ok(await selected.isVisible() && await input.isEditable(), 'drag changed the selected destination')
  assert.equal(await referenceChip(page).count(), 0)
  assert.ok(await input.evaluate(editor => !editor.textContent.includes('dsh-session:')), 'drag inserted a session URI')
  if (await input.evaluate(editor => !!editor.textContent)) await clearDraft(input)
}

async function checkTriggers(page, state, evidence) {
  const input = editableComposer(page)
  const selected = selectedSession(page, state.groupSessionId)
  const menu = page.locator('[data-trigger-menu]')
  const command = menu.locator('[role=option][id^="dsh-slash-option-command-"]').first()
  async function insert(text) {
    await input.click()
    assert.ok(await input.evaluate(editor => {
      const selection = window.getSelection()
      return document.activeElement === editor && !editor.textContent
        && selection?.isCollapsed && editor.contains(selection.anchorNode)
    }), 'expected a focused empty draft with a collapsed caret')
    await page.keyboard.insertText(text)
    await input.filter({ hasText: text }).waitFor()
    assert.ok(await input.isEditable() && await selected.isVisible(), 'trigger changed the editable destination')
  }
  async function slash(photograph) {
    await insert('/')
    await command.waitFor()
    if (photograph) await evidence(page, 'commands')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await clearDraft(input)
  }
  await slash(true)
  for (const literal of ['@', '@"']) {
    await insert(literal)
    assert.ok(await input.evaluate((editor, text) => editor.textContent === text, literal), 'expected literal draft')
    assert.equal(await page.locator('[data-trigger-menu]:visible').count(), 0)
    assert.equal(await referenceChip(page).count(), 0)
    await clearDraft(input)
  }
  await slash(false)
}

async function sharedSession(page, panel, state, writable, evidence) {
  await button(panel, '群组会话').click()
  const library = panel.getByRole('region', { name: '群组会话' })
  const row = library.getByRole('button').filter({ has: page.getByText(state.groupTitle, { exact: true }) })
  await row.waitFor()
  const rows = await observe(page, `${access}library`, () => button(library, '刷新').click())
  const target = rows.find(item => item.sessionId === state.groupSessionId)
  assert.equal(target?.groupId, state.groupId)
  assert.equal(target.title, state.groupTitle)
  await row.getByText(state.groupName, { exact: true }).waitFor()
  await row.click()
  await panel.waitFor({ state: 'hidden' })
  await selectedSession(page, state.groupSessionId).waitFor()
  const { text, image: { ref } } = groupSession(state)
  const bubble = page.locator('[data-message-bubble]').filter({ hasText: text }).first()
  await bubble.waitFor()
  const image = bubble.locator('..').locator('[data-message-attachments] button[data-variant="single"]')
    .getByAltText(ref.name, { exact: true })
  await image.waitFor()
  const dimensions = await image.evaluate(async img => {
    await img.decode()
    return [img.naturalWidth, img.naturalHeight]
  })
  assert.deepEqual(dimensions, [ref.width, ref.height])
  await page.getByText(cardSample.prose, { exact: true }).waitFor()
  await page.getByText(cardSample.code, { exact: true }).waitFor()
  assert.equal(await page.locator('[data-action-card]').count(), 0)
  assert.equal(await page.getByText(cardSample.hidden).count(), 0)

  // A library row's static 只读 badge is not proof of the composer's actual state.
  const input = page.locator('[data-composer-input]:visible')
  if (writable) {
    await editableComposer(page).waitFor()
    await input.click()
    const draft = 'Unsent browser acceptance draft'
    await page.keyboard.insertText(draft)
    await input.filter({ hasText: draft }).waitFor()
    await clearDraft(input)
    await checkTriggers(page, state, evidence)
  } else {
    const reason = '此会话为只读，只有创建者可以继续发送消息'
    await input.and(page.locator(`[aria-disabled="true"][contenteditable="false"][data-placeholder="${reason}"]`)).waitFor()
    assert.equal(await input.isEditable(), false)
    await page.locator('[data-composer-placeholder]').filter({ hasText: reason }).waitFor()
  }
}

export async function browser(api, state) {
  const { origin, root, accounts, login, rpc, diag } = api
  const casesById = validateCases(unaryCases, roleCases, browserMinimums)
  const contexts = []
  const captures = []
  let stage = 'launch Chromium'
  let clientFailure
  const check = name => {
    if (clientFailure) throw new Error(clientFailure)
    stage = name
  }
  const evidence = async (page, name) => {
    assert.equal(new URL(page.url()).origin, origin)
    assert.equal(await page.locator('input[type=password]:visible').count(), 0)
    if (clientFailure) throw new Error(clientFailure)
    assert.ok(name === 'failure' || captureNames.includes(name))
    const bytes = await page.screenshot({ path: join(root, `${name}.png`), animations: 'disabled', mask: [page.locator('input[type=password]')] })
    if (name !== 'failure') captures.push([name, createHash('sha256').update(bytes).digest('hex')])
  }

  async function isolated(client, role, run) {
    check(`${role}: create isolated context`)
    const context = await client.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
    const page = await context.newPage()
    const seen = new Set()
    const audit = { notices: 0, batches: [], visibleRefusals: 0, signingOut: false, suppressFailureShot: false }
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      page.setDefaultTimeout(pageTimeout)
      const account = role === 'new member' ? member : accounts[role]
      audit.direct = observeDirect(page, origin, role, account.username, () => { clientFailure ??= 'direct-browser-response' })
      page.on('pageerror', () => { clientFailure ??= 'uncaught client exception' })
      page.on('request', request => {
        if (request.isNavigationRequest() && request.url() === `${origin}/`) audit.batches = []
        if (request.url() === `${origin}/api/auth/logout` && request.method() === 'POST') audit.signingOut = true
        if (request.url() === `${origin}/api/auth/login` && request.method() === 'POST') audit.signingOut = false
        const { pathname, origin: requestOrigin } = new URL(request.url())
        if (pathname.startsWith('/api/sessionReferenceResolver/') || pathname.startsWith('/api/fileReferences/')) {
          audit.suppressFailureShot = true
          clientFailure ??= 'unexpected reference request'
        }
        if (pathname === '/api/plugin-manager/detail-file' || pluginPrefixes.some(prefix => pathname.startsWith(prefix))) {
          clientFailure ??= 'unexpected plugin management request'
        }
        if (requestOrigin === origin && request.method() === 'POST' && pathname.startsWith('/api/')
          && !auditPost(pathname, casesById, seen)) {
          clientFailure ??= 'unexpected browser API operation'
        }
        if (!/^\/api\/(settings|credentials|models)\//.test(pathname)) return
        if (request.method() !== 'POST') {
          clientFailure ??= 'unexpected configuration request'
          return
        }
        if (pathname === '/api/settings/describe' || pathname === '/api/models/catalog') return
        if (pathname === '/api/credentials/describe') {
          if (role === 'admin' || role === 'new member') {
            audit.batches.push(checkBatch(request).catch(() => { clientFailure ??= 'credential batch failed' }))
          }
          return
        }
        if (pathname === '/api/settings/mutate') {
          audit.notices++
          try {
            const body = request.postDataJSON()
            const { rpcId, payload } = body
            const revision = payload.args.expectedRevision
            if (Number.isSafeInteger(revision) && revision >= 0 && typeof rpcId === 'string'
              && isDeepStrictEqual(body, {
                type: 'client-request', rpcId, method: 'settings/mutate', payload: { args: noticeArgs(revision) },
              })) return
          } catch { /* Treat malformed requests as unexpected writes. */ }
        }
        clientFailure ??= 'unexpected configuration write'
      })
      page.on('console', message => {
        if (!['error', 'warning'].includes(message.type())) return
        const summary = message.text().split('\n', 1)[0]
        if (summary.startsWith('initial Session restoration failed:')) {
          if (audit.visibleRefusals > 0) audit.visibleRefusals--
          else if (!audit.signingOut) {
            const category = /403/.test(summary) ? 'forbidden' : /fetch|network/i.test(summary) ? 'network'
              : /abort|cancel/i.test(summary) ? 'aborted' : /workspace/i.test(summary) ? 'workspace' : 'other'
            clientFailure ??= `initial session restoration failed (${category})`
          }
        } else if (/web boot:.*did not activate|Failed to load plugins|@duiba\/dsh-[^\s]*enterprise|ui-enterprise:/i.test(summary)) {
          clientFailure ??= 'client boot or enterprise activation error'
        }
      })
      await run(page, audit)
    } catch (error) {
      if (!audit.suppressFailureShot && !clientFailure && page.url() === `${origin}/` && !await page.locator('input[type=password]:visible').count()) {
        await evidence(page, 'failure')
      }
      throw error
    } finally {
      await context.close().finally(() => audit.direct?.settle())
    }
    check(`${role}: verify browser operations`)
    try {
      checkBrowserMinimums(browserMinimums[role], seen)
      audit.direct.finish()
    } catch (error) {
      // Forward only the fixed diagnostic for a validated operation, never a Playwright error.
      if (browserMinimums[role].some(id => error.message === `missing-browser-operation ${id}`)) clientFailure = error.message
      throw error
    }
    contexts.push(role)
    if (role === 'new member') {
      diag('Chromium new member: Continue, reload, read-only Models, Enterprise and fresh notice after logout passed')
    } else {
      diag(`Chromium ${role}: enterprise scenario passed`)
    }
  }

  let member
  async function scenario(client, role) {
    await isolated(client, role, async (page, audit) => {
      const account = accounts[role]
      const admin = role === 'admin'
      const noGroups = admin || role === 'outsider'
      const visible = new Set([state.personalIds[role]])
      const createTargets = new Set()
      let boots = 0
      let documents = 0
      let connections = 0
      let grants = 0
      const checkNavigation = () => {
        for (const id of createTargets) assert.ok(visible.has(id), 'session/create attempted in an invisible workspace')
        createTargets.clear()
        assert.equal(documents, boots, 'unexpected page refresh')
        // Each group grant may cause a native reconnect before the explicit reload.
        assert.ok(connections >= boots && connections <= boots + grants, 'unexpected mux connection count')
      }
      const sidebar = async () => {
        for (const id of visible) await page.locator(`[data-row-key="workspace:${id}"]`).waitFor()
        // An empty key represents the synthetic Ungrouped bucket, not a Workspace.
        const rows = page.locator('[data-row-key^="workspace:"]:not([data-row-key="workspace:"])')
        const keys = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.rowKey))
        assert.deepEqual(keys.sort(), Array.from(visible, id => `workspace:${id}`).sort())
        const panels = globalPanels(page)
        await panels.waitFor()
        assert.equal(await button(panels, plugins).count(), 0)
        checkNavigation()
      }
      page.on('websocket', socket => {
        if (new URL(socket.url()).pathname === '/api/remote.mux') connections++
      })
      page.on('request', request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame() && request.url() === `${origin}/`) documents++
        if (new URL(request.url()).pathname === '/api/session/create' && request.method() === 'POST') {
          createTargets.add(request.postDataJSON().payload.args.request.workspaceId)
        }
      })
      page.on('response', response => {
        if (new URL(response.url()).pathname !== '/api/session/create' || response.ok()) return
        const { workspaceId, sessionId } = response.request().postDataJSON().payload.args.request
        // Revoking the Peer tears down subscriptions before navigation completes.
        // The stock reconciler can retry restoration with the just-revoked cookie.
        if (audit.signingOut && response.status() === 401) return
        // The stock client can try a visible audit-only group or another member's named blank.
        if (response.status() === 403 && workspaceId === state.groupWorkspaceId && (admin || sessionId)) audit.visibleRefusals++
        else clientFailure ??= `session/create HTTP ${response.status()} (${visible.has(workspaceId) ? 'visible' : 'invisible'} workspace)`
      })
      await installOnboardingHandlers(page)
      const boot = async (action, ids) => {
        checkNavigation()
        boots++
        if (admin || ids.includes(state.groupId)) visible.add(state.groupWorkspaceId)
        else visible.delete(state.groupWorkspaceId)
        const stage = audit.direct.begin(boots === 1 ? 'login' : 'reload')
        const scopes = await observe(page, `${access}workspaceCreationScopes`, action, audit.direct.enrolled)
        assert.deepEqual(scopes.map(scope => scope.scopeId).sort(), ids.sort())
        await page.waitForURL(`${origin}/`)
        check(`${role}: sidebar identity and workspace controls`)
        await button(page, /^(视图选项|View options)$/).hover()
        const badge = page.locator(`div[title][aria-label$=" ${admin ? '管理员' : '成员'}"]`)
        await badge.getByText(account.username, { exact: true }).waitFor()
        await page.getByText('Failed to load plugins', { exact: true }).waitFor({ state: 'hidden' })
        check(`${role}: verify authenticated boot modules`)
        await page.locator('[data-composer-input]:visible').waitFor()
        const scripts = await checkBootModules(page)
        if (!ids.length) {
          await add(page).waitFor({ state: 'detached' })
          assert.equal(await add(page).count(), 0)
        } else await add(page).waitFor()
        check(`${role}: verify workspace visibility and restoration targets`)
        await sidebar()
        await audit.direct.end(stage, scripts)
      }
      check(`${role}: login and enterprise scope lookup`)
      await page.goto(`${origin}/login`)
      await loginFields(page, account)
      await boot(() => page.locator('#submit').click(), noGroups ? [] : [state.groupId])

      if (admin) {
        check('admin: More retains creation but not plugin management')
        await button(globalPanels(page), /^(更多|More)$/).click()
        const menu = page.getByRole('menu')
        await menu.getByRole('menuitem', { name: /^(创建你的插件|Create your plugin)$/ }).waitFor()
        assert.equal(await menu.getByRole('menuitem', { name: plugins }).count(), 0)
        assert.equal(await menu.getByRole('menuitem', { name: /^(浏览更多插件|Browse other plugins)$/ }).count(), 0)
        await evidence(page, 'plugins')
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
      }

      if (role === 'owner') {
        check('owner: recover a lost single-group reservation response')
        await page.route(`**/api/${access}beginWorkspaceCreation`, async route => {
          // Commit the real begin on the server, but lose its response in transit.
          const response = await route.fetch()
          await response.dispose()
          await route.abort()
        }, { times: 1 })
        await observe(page, `${access}cancelWorkspaceCreation`, () => add(page).click())
        check('owner: single group auto-selection and cancel')
        await observe(page, `${access}beginWorkspaceCreation`, () => button(page, /^(重新选择|Choose again)$/).click())
        await button(picker(page), editPath).waitFor()
        assert.equal(await dialog(page, '选择工作区群组').count(), 0)
        await observe(page, `${access}cancelWorkspaceCreation`, () => button(picker(page), /^(取消|Cancel)$/).click())
        await picker(page).waitFor({ state: 'hidden' })

        check('owner: second membership and live picker refresh')
        const owner = await login(account)
        grants++
        let second
        const choices = await observe(page, `${access}workspaceCreationScopes`, async () => {
          second = await rpc(owner, 'authGroups/createGroup', { name: 'Browser Group' })
        })
        assert.deepEqual(choices.map(scope => scope.scopeId).sort(), [state.groupId, second.groupId].sort())
        assert.equal(connections, boots + grants)
        await sidebar()
        check('owner: choose group, cancel and retry')
        const group = dialog(page, '选择工作区群组')
        const choose = async (id, trigger = add(page)) => {
          await trigger.click()
          const select = group.getByRole('combobox', { name: '目标群组' })
          await select.selectOption(id)
          assert.equal(await select.inputValue(), id)
          await observe(page, `${access}beginWorkspaceCreation`, () => button(group, '选择文件夹').click())
          await button(picker(page), editPath).waitFor()
        }
        await choose(state.groupId)
        await observe(page, `${access}cancelWorkspaceCreation`, () => button(picker(page), /^(取消|Cancel)$/).click())
        await picker(page).waitFor({ state: 'hidden' })
        check('owner: interrupted workspace dispatch releases the reservation')
        await choose(second.groupId)
        await page.route('**/api/workspace/create', route => route.abort(), { times: 1 })
        await observe(page, `${access}cancelWorkspaceCreation`, () => button(picker(page), /^(打开|Open)$/).click())
        await choose(second.groupId, button(page, /^(重新选择|Choose again)$/))
        check('owner: edit path and adopt directory')
        const path = join(root, 'work', 'browser-workspace')
        await mkdir(path, { mode: 0o700 })
        const directory = picker(page)
        await button(directory, editPath).click()
        const field = directory.getByRole('textbox', { name: editPath })
        await field.fill(path)
        await field.press('Enter')
        await button(directory.getByRole('navigation'), basename(path)).waitFor()
        await evidence(page, 'picker')
        // Navigation restoration also posts session/create when the registry changes.
        // Assert the resulting selection and durable attachment instead of racing those calls.
        const [created, fields] = await Promise.all([
          observe(page, 'workspace/create', () => button(directory, /^(打开|Open)$/).click()),
          observe(page, `${access}sessionAccess`, () => directory.waitFor({ state: 'hidden' })),
        ])
        assert.equal(created.created, true)
        assert.equal(created.workspace.path, path)
        visible.add(created.workspace.workspaceId)
        await sidebar()
        check('owner: verify adopted group and released reservation')
        assert.equal(fields.scopeId, second.groupId)
        assert.equal(fields.writable, true)
        const baseline = await api.follow(owner, 'workspace/follow')
        const adopted = baseline.value.items.find(row => row.workspaceId === created.workspace.workspaceId)
        assert.equal(adopted.sessionIds.length, 1)
        assert.deepEqual(await rpc(owner, `${access}sessionAccess`, { sessionId: adopted.sessionIds[0] }), fields)
        check('owner: drag a settled session into the selected editable composer')
        await sessionDrag(page, state, adopted.sessionIds[0], audit)
        await rpc(owner, `${access}beginWorkspaceCreation`, { scopeId: state.groupId })
        await rpc(owner, `${access}cancelWorkspaceCreation`)
      }

      check(`${role}: open enterprise settings and verify permissions`)
      checkNavigation()
      let panel = await openSettings(page)
      if (admin) {
        check('admin: read-only Models and credential discovery')
        await checkModels(panel, audit)
        await evidence(page, 'settings')
      }
      await selectEnterprise(panel, account, admin)
      if (admin) {
        check('admin: create and verify member')
        member = await createMember(page, panel)
        await evidence(page, 'admin')
      } else if (!noGroups) {
        check(`${role}: refresh shared library, decode journaled image and verify composer`)
        await sharedSession(page, panel, state, role === 'owner', evidence)
        if (role === 'reader') {
          await evidence(page, 'reader')
          const owner = await login(accounts.owner)
          const membership = { groupId: state.groupId, username: account.username }
          check('reader: automatic reload and personal selection after live revocation')
          const fields = await observe(page, `${access}sessionAccess`, () => boot(async () => {
            await Promise.all([
              page.waitForEvent('framenavigated', frame => frame === page.mainFrame() && frame.url() === `${origin}/`),
              rpc(owner, 'authGroups/removeMember', membership),
            ])
          }, []))
          assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload')
          assert.equal(fields.scopeId, 'personal')
          assert.equal(fields.writable, true)
          await editableComposer(page).waitFor()
          assert.equal(await page.locator(`[data-row-key="session:${state.groupSessionId}"]`).count(), 0)
          const group = groupSession(state)
          assert.equal(await page.getByText(group.text).count(), 0)
          assert.equal(await page.getByText(cardSample.prose).count(), 0)
          assert.equal(await page.getByText(cardSample.code).count(), 0)
          assert.equal(await page.getByAltText(group.image.ref.name, { exact: true }).count(), 0)
          await evidence(page, 'revoked-reader')

          check('reader: no group library entries after revocation')
          panel = await enterprise(page, account, admin)
          const rows = await observe(page, `${access}library`, () => button(panel, '群组会话').click())
          assert.deepEqual(rows, [])
          const library = panel.getByRole('region', { name: '群组会话' })
          await library.getByText('暂无群组会话', { exact: true }).waitFor()
          assert.equal(await library.getByText(state.groupTitle, { exact: true }).count(), 0)

          check('reader: restore membership and reopen read-only conversation')
          grants++
          const granted = await observe(page, `${access}workspaceCreationScopes`, () => rpc(owner, 'authGroups/addMember', membership))
          assert.deepEqual(granted.map(scope => scope.scopeId), [state.groupId])
          visible.add(state.groupWorkspaceId)
          await add(page).waitFor()
          await sidebar()
          await boot(() => page.reload(), [state.groupId])
          panel = await enterprise(page, account, admin)
          await sharedSession(page, panel, state, false, evidence)
        }
        check(`${role}: return to account settings`)
        panel = await enterprise(page, account, admin)
      }
      check(`${role}: sign out`)
      checkNavigation()
      await signOut(page, panel, origin, audit.direct)
      checkNavigation()
      check(`${role}: close context`)
    })
  }

  // No auto-dismiss handlers: only a real Continue can make this blank account usable.
  async function firstRun(page, audit) {
    const preview = dialog(page, /^(预览版说明|Preview Notice)$/)
    const submit = () => page.locator('#submit').click()
    async function visit(action, acknowledged, previousPosts) {
      check('new member: observe settings at boot')
      const stage = audit.direct.begin(acknowledged ? 'reload' : 'login')
      const description = await observe(page, 'settings/describe', action, audit.direct.enrolled)
      await page.waitForURL(`${origin}/`)
      const notice = noticeNamespace(description, acknowledged)
      assert.equal(audit.notices, previousPosts)
      if (!acknowledged) {
        check('new member: Continue from blocking preview')
        await preview.waitFor()
        await page.locator('#root[inert]').waitFor({ state: 'attached' })
        const accepted = await observe(page, 'settings/mutate', () => button(preview, /^(继续|Continue)$/).click())
        checkNoticeResult(accepted, notice)
      }
      check('new member: restored blank session')
      await preview.waitFor({ state: 'hidden' })
      await page.locator('#root:not([inert])').waitFor({ state: 'attached' })
      await editableComposer(page).waitFor()
      const scripts = await checkBootModules(page)
      assert.equal(await page.locator('[data-message-bubble]').count(), 0)
      check('new member: read-only Models and Enterprise')
      const panel = await openSettings(page)
      await checkModels(panel, audit)
      await selectEnterprise(panel, member, false)
      assert.equal(audit.notices, previousPosts + (acknowledged ? 0 : 1))
      await audit.direct.end(stage, scripts)
      return panel
    }

    await page.goto(`${origin}/login`)
    await loginFields(page, member)
    await visit(submit, false, 0)
    const reloaded = await visit(() => page.reload(), true, 1)
    check('new member: sign out after reload')
    await signOut(page, reloaded, origin, audit.direct)
    assert.equal(audit.notices, 1)
    await loginFields(page, member)
    const fresh = await visit(submit, false, 1)
    check('new member: sign out after fresh notice')
    await signOut(page, fresh, origin, audit.direct)
    assert.equal(audit.notices, 2)
    check('new member: close context')
  }

  try {
    const client = await chromium.launch({ executablePath: process.env.RC1_CHROMIUM, headless: true })
    try {
      for (const role of ['admin', 'outsider', 'owner', 'reader']) await scenario(client, role)
      await isolated(client, 'new member', firstRun)
      check('close Chromium')
    } finally {
      await client.close()
    }
    return { contexts, captures }
  } catch (error) {
    // Playwright call logs can contain fill arguments, form markup or headers.
    const line = error?.stack?.match(/rc1-browser\.mjs:\d+:\d+/)?.[0]
    const direct = error?.message?.match(/^(?:direct-browser-order|direct-browser-response|missing-direct-browser (?:login|reload|logout)(?: (?:login|document|session|dist|plugin|logout))?)$/)?.[0]
    const reason = clientFailure ?? direct ?? (error?.name === 'TimeoutError' ? 'timeout' : 'failed')
    throw new Error(`Chromium ${stage}: ${reason}${line ? ` (${line})` : ''}`)
  }
}
