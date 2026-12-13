import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { chromium } from 'playwright'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const add = page => button(page, /^(添加工作区|Add workspace)$/)
const picker = page => dialog(page, /^(选择工作区目录|Select Workspace Directory)$/)
const editPath = /^(编辑路径|Edit path)$/
const access = 'sessionAccessRemote/'
const editableComposer = page => page.locator('[data-composer-input]:visible[contenteditable="true"]:not([aria-disabled="true"])')
const groupSession = state => state.sessions.find(session => session.id === state.groupSessionId)

// Observe the application's unary calls, including void results. Never record the envelopes.
async function observe(page, method, action) {
  const [response] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === `/api/${method}` && res.request().method() === 'POST'),
    action(),
  ])
  assert.equal(response.status(), 200)
  const request = response.request().postDataJSON()
  const body = await response.json()
  assert.equal(request.method, method)
  assert.ok(request.rpcId && request.rpcId === body.rpcId)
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

async function enterprise(page, account, admin) {
  const settings = /^(设置|Settings)$/
  const menu = button(page, /^(账号菜单|Account menu)$/)
  const launcher = menu.or(button(page, settings))
  await launcher.click()
  if (await menu.isVisible()) await page.getByRole('menuitem', { name: /^(设置|Settings)/ }).click()
  const panel = page.locator('[data-shortcut-modal="settings"]')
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
  await panel.getByLabel('登录名').fill(username)
  await panel.getByLabel('显示名').fill(displayName)
  await panel.getByLabel('初始密码').fill(randomBytes(24).toString('base64url'))
  await observe(page, 'authAdmin/createUser', () => button(panel, '创建用户').click())
  await panel.getByLabel('初始密码').waitFor({ state: 'detached' })
  const row = panel.getByRole('row').filter({ hasText: `@${username}` })
  for (const label of [displayName, 'member', '正常']) await row.getByText(label, { exact: true }).waitFor()
  await row.scrollIntoViewIfNeeded()
}

async function sharedSession(page, panel, state, writable) {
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
  await page.locator(`[data-row-key="session:${state.groupSessionId}"][aria-selected="true"]`).waitFor()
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

  // A library row's static 只读 badge is not proof of the composer's actual state.
  const input = page.locator('[data-composer-input]:visible')
  if (writable) {
    await editableComposer(page).waitFor()
    await input.click()
    const draft = 'Unsent browser acceptance draft'
    await page.keyboard.insertText(draft)
    await input.filter({ hasText: draft }).waitFor()
    await input.press('Control+a')
    await input.press('Backspace')
  } else {
    const reason = '此会话为只读，只有创建者可以继续发送消息'
    await input.and(page.locator(`[aria-disabled="true"][contenteditable="false"][data-placeholder="${reason}"]`)).waitFor()
    assert.equal(await input.isEditable(), false)
    await page.locator('[data-composer-placeholder]').filter({ hasText: reason }).waitFor()
  }
}

export async function browser(api, state) {
  const { origin, root, accounts, login, rpc, diag } = api
  let stage = 'launch Chromium'
  let clientFailure
  const check = name => {
    if (clientFailure) throw new Error(clientFailure)
    stage = name
  }
  const evidence = async (page, name) => {
    assert.equal(new URL(page.url()).origin, origin)
    assert.equal(await page.locator('input[type=password]:visible').count(), 0)
    await page.screenshot({ path: join(root, `${name}.png`), animations: 'disabled', mask: [page.locator('input[type=password]')] })
  }

  async function scenario(client, role) {
    check(`${role}: create isolated context`)
    const context = await client.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
    const page = await context.newPage()
    const account = accounts[role]
    const admin = role === 'admin'
    const noGroups = admin || role === 'outsider'
    const visible = new Set([state.personalIds[role]])
    const createTargets = new Set()
    let boots = 0
    let documents = 0
    let connections = 0
    let grants = 0
    let visibleRefusals = 0
    let signingOut = false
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
      checkNavigation()
    }
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      page.setDefaultTimeout(6000)
      page.on('pageerror', () => { clientFailure ??= 'uncaught client exception' })
      page.on('websocket', socket => {
        if (new URL(socket.url()).pathname === '/api/remote.mux') connections++
      })
      page.on('request', request => {
        if (request.url() === `${origin}/api/auth/logout` && request.method() === 'POST') signingOut = true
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
        if (signingOut && response.status() === 401) return
        // The stock client can try a visible audit-only group or another member's named blank.
        if (response.status() === 403 && workspaceId === state.groupWorkspaceId && (admin || sessionId)) visibleRefusals++
        else clientFailure ??= `session/create HTTP ${response.status()} (${visible.has(workspaceId) ? 'visible' : 'invisible'} workspace)`
      })
      page.on('console', message => {
        if (!['error', 'warning'].includes(message.type())) return
        const summary = message.text().split('\n', 1)[0]
        if (summary.startsWith('initial Session restoration failed:')) {
          if (visibleRefusals > 0) visibleRefusals--
          else if (!signingOut) {
            const category = /403/.test(summary) ? 'forbidden' : /fetch|network/i.test(summary) ? 'network'
              : /abort|cancel/i.test(summary) ? 'aborted' : /workspace/i.test(summary) ? 'workspace' : 'other'
            clientFailure ??= `initial session restoration failed (${category})`
          }
        } else if (/web boot:.*did not activate|Failed to load plugins|@duiba\/dsh-[^\s]*enterprise|ui-enterprise:/i.test(summary)) {
          clientFailure ??= 'client boot or enterprise activation error'
        }
      })
      await installOnboardingHandlers(page)
      const boot = async (action, ids) => {
        checkNavigation()
        boots++
        if (admin || ids.includes(state.groupId)) visible.add(state.groupWorkspaceId)
        else visible.delete(state.groupWorkspaceId)
        const scopes = await observe(page, `${access}workspaceCreationScopes`, action)
        assert.deepEqual(scopes.map(scope => scope.scopeId).sort(), ids.sort())
        await page.waitForURL(`${origin}/`)
        check(`${role}: sidebar identity and workspace controls`)
        await button(page, /^(视图选项|View options)$/).hover()
        const badge = page.locator(`div[title][aria-label$=" ${admin ? '管理员' : '成员'}"]`)
        await badge.getByText(account.username, { exact: true }).waitFor()
        await page.getByText('Failed to load plugins', { exact: true }).waitFor({ state: 'hidden' })
        check(`${role}: verify authenticated boot modules`)
        const modules = await page.evaluate(() => window.__DSH_BOOT__.entries.map(row => row.id))
        assert.ok(modules.includes('@duiba/dsh-web-enterprise'))
        assert.ok(!modules.includes('@deepseek-ai/dsh-client-ui-open-in-app'))
        if (!ids.length) {
          await add(page).waitFor({ state: 'detached' })
          assert.equal(await add(page).count(), 0)
        } else await add(page).waitFor()
        check(`${role}: verify workspace visibility and restoration targets`)
        await sidebar()
      }
      check(`${role}: login and enterprise scope lookup`)
      await page.goto(`${origin}/login`)
      await page.locator('#username').fill(account.username)
      await page.locator('#password').fill(account.password)
      await boot(() => page.locator('#submit').click(), noGroups ? [] : [state.groupId])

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
        await rpc(owner, `${access}beginWorkspaceCreation`, { scopeId: state.groupId })
        await rpc(owner, `${access}cancelWorkspaceCreation`)
      }

      check(`${role}: open enterprise settings and verify permissions`)
      checkNavigation()
      let panel = await enterprise(page, account, admin)
      if (admin) {
        check('admin: create and verify member')
        await createMember(page, panel)
        await evidence(page, 'admin')
      } else if (!noGroups) {
        check(`${role}: refresh shared library, decode journaled image and verify composer`)
        await sharedSession(page, panel, state, role === 'owner')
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
          await sharedSession(page, panel, state, false)
        }
        check(`${role}: return to account settings`)
        panel = await enterprise(page, account, admin)
      }
      check(`${role}: sign out`)
      checkNavigation()
      await button(panel, '当前账户').click()
      const [logout] = await Promise.all([
        page.waitForResponse(`${origin}/api/auth/logout`),
        button(panel, '退出登录').click(),
      ])
      assert.ok(logout.ok())
      await page.waitForURL(`${origin}/login`)
      await page.locator('#username').waitFor()
      assert.ok(!(await context.cookies(origin)).some(cookie => cookie.name === 'dsh_session'))
      checkNavigation()
      check(`${role}: close context`)
      diag(`Chromium ${role}: enterprise scenario passed`)
    } catch (error) {
      if (page.url() === `${origin}/` && !await page.locator('input[type=password]:visible').count()) await evidence(page, 'failure')
      throw error
    } finally {
      await context.close()
    }
  }

  try {
    const client = await chromium.launch({ executablePath: process.env.RC1_CHROMIUM, headless: true })
    try {
      for (const role of ['admin', 'outsider', 'owner', 'reader']) await scenario(client, role)
      check('close Chromium')
    } finally {
      await client.close()
    }
  } catch (error) {
    // Playwright call logs can contain fill arguments, form markup or headers.
    const line = error?.stack?.match(/rc1-browser\.mjs:\d+:\d+/)?.[0]
    const reason = clientFailure ?? (error?.name === 'TimeoutError' ? 'timeout' : 'failed')
    throw new Error(`Chromium ${stage}: ${reason}${line ? ` (${line})` : ''}`)
  }
}
