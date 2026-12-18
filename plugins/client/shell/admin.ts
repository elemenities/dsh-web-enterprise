import { z } from 'zod'
import { auditView, confirmation, policyView, preferences as preferencesSchema, previewView, proposal } from '../../../packages/contracts/admin.js'
import type { Permission } from '../../../packages/contracts/identity.js'
import type { Session } from './chat.js'

type PolicyView = z.infer<typeof policyView>
type PreviewView = z.infer<typeof previewView>
type Preferences = z.infer<typeof preferencesSchema>

// M36.C administration contributions for the Stillroom shell. Scoped editors
// for group roles, per-member assignments, effective-access preview with an
// explicit confirm, one-shot rollback, an audit view and personal
// appearance preferences. These panels never confer access: every action is
// re-authorized server-side, a preview ticket binds one operator login, and a
// downgraded admin loses the entries on refresh because the server capability
// stream is the only source of authority. Rendering is DOM nodes with
// textContent only — no HTML sinks, no storage, no router, no console.

const get = (id: string) => document.getElementById(id)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, init?: {
  class?: string
  text?: string
  value?: string
  type?: string
  attrs?: Record<string, string>
}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (init?.class !== undefined) node.className = init.class
  if (init?.text !== undefined) node.textContent = init.text
  if (init?.type !== undefined) node.setAttribute('type', init.type)
  if (init?.value !== undefined) (node as HTMLInputElement).value = init.value
  for (const [key, value] of Object.entries(init?.attrs ?? {})) node.setAttribute(key, value)
  return node
}


// One labeled checkbox per allowlisted action, grouped for screen readers.
// The listener signal is supplied by the owning mount: every grid is bound to
// the same session lifetime so no listener outlives sign-out. The action list
// is the server allowlist; checked boxes are read back as Permission values.
function grantGrid(allowed: readonly Permission[], label: string, signal: AbortSignal, onToggle: () => void): {
  element: HTMLElement
  set: (actions: readonly Permission[]) => void
  value: () => Permission[]
} {
  const wrap = el('div', { class: 'admin-grid', attrs: { role: 'group', 'aria-label': label } })
  allowed.forEach(action => {
    const input = el('input', { class: 'admin-grant-input', type: 'checkbox' })
    input.value = action
    input.addEventListener('change', onToggle, { signal })
    const item = el('label', { class: 'admin-check' })
    item.append(input, el('span', { text: action }))
    wrap.append(item)
  })
  const set = (actions: readonly Permission[]) => {
    const chosen = new Set(actions)
    for (const child of wrap.children) {
      const input = child.firstElementChild as HTMLInputElement
      input.checked = chosen.has(input.value as Permission)
    }
  }
  const value = (): Permission[] => {
    const picked: Permission[] = []
    for (const child of wrap.children) {
      const input = child.firstElementChild as HTMLInputElement
      if (input.checked) picked.push(input.value as Permission)
    }
    return picked
  }
  return { element: wrap, set, value }
}

export function mountAdmin(session: Session): void {
  const { signal, actions, request, denied } = session
  const root = get('controls')
  if (!root || signal.aborted) return
  const canManage = actions.has('role.manage')
  const canAudit = actions.has('audit.read')
  const canPreferences = actions.has('settings.personal')
  if (!canManage && !canAudit && !canPreferences) return

  // ---- entries in the topbar account slot ---------------------------------
  const entry = (id: string, label: string) => {
    const button = el('button', { class: 'btn-quiet admin-entry', type: 'button', text: label })
    button.id = id
    root.append(button)
    return button
  }
  const openAdmin = canManage ? entry('admin-open', 'Administration') : undefined
  const openAudit = canAudit ? entry('admin-audit-open', 'Audit') : undefined
  const openPrefs = canPreferences ? entry('admin-prefs-open', 'Preferences') : undefined

  // ---- dialogs -------------------------------------------------------------
  const dialogs: HTMLDialogElement[] = []
  const makeDialog = (id: string, label: string) => {
    const dialog = el('dialog', { class: 'dialog admin-dialog' })
    dialog.id = id
    dialog.setAttribute('aria-labelledby', `${id}-title`)
    const heading = el('h2', { text: label })
    heading.id = `${id}-title`
    const status = el('p', { class: 'admin-status', attrs: { role: 'status' } })
    status.id = `${id}-status`
    const close = el('button', { class: 'btn-quiet', type: 'button', text: 'Close' })
    close.addEventListener('click', () => dialog.close(), { signal })
    const header = el('div', { class: 'admin-row' })
    header.append(heading, close)
    dialog.append(header, status)
    document.body.append(dialog)
    dialogs.push(dialog)
    return dialog
  }
  const adminDialog = canManage ? makeDialog('admin-dialog', 'Administration') : undefined
  const auditDialog = canAudit ? makeDialog('admin-audit', 'Audit log') : undefined
  const prefsDialog = canPreferences ? makeDialog('admin-prefs', 'Preferences') : undefined

  const say = (dialog: HTMLDialogElement | undefined, text: string, error: boolean) => {
    if (!dialog) return
    const status = dialog.querySelector(`#${dialog.id}-status`)
    if (!status) return
    status.textContent = text
    status.classList.toggle('admin-status-error', error)
  }

  // ---- state ----------------------------------------------------------------
  type RoleDraft = { group: string; allow: Permission[]; deny: Permission[] }
  type MemberDraft = { id: string; name: string; groups: string[] }
  let policy: PolicyView | null = null
  let loaded = false
  let revision = 0
  let ticket: string | null = null
  let version = 0
  let busy = false
  let roles: RoleDraft[] = []
  let members: MemberDraft[] = []

  // ---- preview and apply (declared before the editors that invalidate) ------
  const previewSection = el('div', { class: 'admin-preview' })
  previewSection.id = 'admin-preview'
  previewSection.hidden = true
  previewSection.setAttribute('aria-live', 'polite')
  const previewButton = el('button', { class: 'btn-quiet', type: 'button', text: 'Preview' })
  previewButton.id = 'admin-preview-run'
  const applyButton = el('button', { class: 'btn-primary', type: 'button', text: 'Confirm apply' })
  applyButton.id = 'admin-apply'
  applyButton.disabled = true
  const rollbackButton = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Preview rollback' })
  rollbackButton.id = 'admin-rollback'
  rollbackButton.disabled = true
  const actionsRow = el('div', { class: 'admin-row admin-actions' })
  actionsRow.append(previewButton, applyButton, rollbackButton)

  // Including changes while the server is still computing a preview.
  const invalidate = () => {
    version++
    ticket = null
    applyButton.disabled = true
    applyButton.textContent = 'Confirm apply'
    previewSection.hidden = true
    previewSection.replaceChildren()
  }

  // ---- role and assignment editors ------------------------------------------
  const rolesList = el('div', { class: 'admin-list' })
  rolesList.id = 'admin-roles-list'
  const membersList = el('div', { class: 'admin-list' })
  membersList.id = 'admin-members-list'

  const templateSelect = el('select', { attrs: { 'aria-label': 'Role template' } })
  templateSelect.id = 'admin-template'
  const addTemplate = el('button', { class: 'btn-primary', type: 'button', text: 'Add from template' })
  addTemplate.id = 'admin-add-template'
  addTemplate.addEventListener('click', () => {
    const choice = templateSelect.value
    const template = policy?.templates.find(entry => entry.name === choice)
    if (!template) return
    if (roles.some(role => role.group === template.name)) {
      say(adminDialog, `Role "${template.name}" already exists.`, true)
      return
    }
    roles.push({ group: template.name, allow: [...template.allow], deny: [] })
    say(adminDialog, '', false)
    invalidate()
    renderRoles()
    renderMembers()
  }, { signal })

  const renderRoles = () => {
    rolesList.replaceChildren()
    const allowed = policy?.grants ?? []
    roles.forEach((role, index) => {
      const card = el('section', { class: 'admin-card' })
      const row = el('div', { class: 'admin-row' })
      const label = el('label', { text: 'Group', class: 'admin-field-label' })
      const input = el('input', { class: 'admin-text', type: 'text', value: role.group, attrs: { maxlength: '128', spellcheck: 'false', autocomplete: 'off' } })
      input.id = `admin-role-group-${index}`
      label.setAttribute('for', input.id)
      const remove = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Remove role' })
      remove.addEventListener('click', () => {
        roles.splice(index, 1)
        for (const member of members) member.groups = member.groups.filter(group => group !== role.group)
        renderRoles()
        renderMembers()
        invalidate()
      }, { signal })
      row.append(label, input, remove)
      const allowGrid = grantGrid(allowed, `Allowed actions for role ${role.group || index}`, signal, () => {
        role.allow = allowGrid.value()
        invalidate()
      })
      const denyGrid = grantGrid(allowed, `Denied actions for role ${role.group || index}`, signal, () => {
        role.deny = denyGrid.value()
        invalidate()
      })
      allowGrid.set(role.allow)
      denyGrid.set(role.deny)
      const allowField = el('div', { class: 'admin-field' })
      allowField.append(el('span', { class: 'admin-field-label', text: 'Allow' }), allowGrid.element)
      const denyField = el('div', { class: 'admin-field' })
      denyField.append(el('span', { class: 'admin-field-label', text: 'Deny' }), denyGrid.element)
      card.append(row, allowField, denyField)
      rolesList.append(card)
      input.addEventListener('input', () => {
        const name = input.value.trim()
        if (!name || roles.some(r => r !== role && r.group === name)) {
          input.setCustomValidity('Choose a unique, nonempty group name.')
        } else {
          input.setCustomValidity('')
          for (const member of members) member.groups = member.groups.map(g => g === role.group ? name : g)
          role.group = name
          renderMembers()
        }
        denyGrid.element.setAttribute('aria-label', `Denied actions for role ${role.group || index}`)
        allowGrid.element.setAttribute('aria-label', `Allowed actions for role ${role.group || index}`)
        invalidate()
      }, { signal })
    })
  }

  const renderMembers = () => {
    membersList.replaceChildren()
    const known = roles.map(role => role.group)
    for (const member of members) {
      const card = el('section', { class: 'admin-card admin-member-card' })
      card.append(el('strong', { text: `${member.name} · ${member.id}` }))
      const row = el('div', { class: 'admin-row admin-groups-row' })
      for (const group of known) {
        const input = el('input', { type: 'checkbox' })
        input.checked = member.groups.includes(group)
        const item = el('label', { class: 'admin-check' })
        item.append(input, el('span', { text: group }))
        input.addEventListener('change', () => {
          const set = new Set(member.groups)
          if (input.checked) set.add(group)
          else set.delete(group)
          member.groups = [...set].sort()
          invalidate()
        }, { signal })
        row.append(item)
      }
      card.append(row)
      membersList.append(card)
    }
  }

  // ---- preview and apply ------------------------------------------------------
  const renderPreview = (view: PreviewView) => {
    previewSection.replaceChildren()
    previewSection.append(el('h3', { class: 'admin-section', text: 'Effective grants' }))
    const table = el('table', { class: 'admin-table' })
    const head = el('tr')
    for (const text of ['Member', 'Grants', 'Actions']) head.append(el('th', { text, attrs: { scope: 'col' } }))
    const thead = el('thead')
    thead.append(head)
    const tbody = el('tbody')
    const names = new Map(members.map(m => [m.id, m.name]))
    for (const row of view.effective) {
      const tr = el('tr')
      const member = el('td')
      member.append(el('strong', { text: names.get(row.id) ?? row.id }), el('div', { text: row.id }))
      tr.append(member, el('td', { text: row.grants.join(', ') || '—' }), el('td', { text: row.actions.join(', ') || '—' }))
      tbody.append(tr)
    }
    table.append(thead, tbody)
    previewSection.append(table)
    previewSection.hidden = false
  }

  const submit = async (rollback: boolean, confirm = false) => {
    if (!policy || busy || signal.aborted) return
    if (!rollback && !confirm) {
      const invalid = rolesList.querySelector<HTMLInputElement>('input:invalid')
      if (invalid) { invalid.reportValidity(); return }
    }
    busy = true
    previewButton.disabled = applyButton.disabled = rollbackButton.disabled = true
    say(adminDialog, '', false)
    try {
      if (confirm) {
        await request('admin/apply', confirmation.parse({ revision, ticket, confirm: true }))
        denied()
        return
      }
      invalidate()
      const pending = version
      const body = proposal.parse(rollback ? { revision, rollback: true } : {
        revision, roles, assignments: members.map(({ id, groups }) => ({ id, groups })),
      })
      const view = previewView.parse(await request('admin/preview', body))
      if (signal.aborted || pending !== version) return
      ticket = view.ticket
      renderPreview(view)
      applyButton.textContent = rollback ? 'Confirm rollback' : 'Confirm apply'
      applyButton.disabled = false
      previewSection.prepend(el('p', { text: rollback
        ? 'Restore previous grants and preferences. This ends all sessions.'
        : 'Preview assumes assigned groups are asserted at login. Applying ends all sessions.' }))
      previewSection.scrollIntoView({ block: 'start' })
    } catch {
      invalidate()
      say(adminDialog, confirm ? 'Change not confirmed. Reload to check the active policy.'
        : 'Preview failed. Check the draft or reload the policy.', true)
    } finally {
      busy = false
      previewButton.disabled = false
      rollbackButton.disabled = !policy.rollback
    }
  }

  previewButton.addEventListener('click', () => void submit(false), { signal })
  rollbackButton.addEventListener('click', () => void submit(true), { signal })
  applyButton.addEventListener('click', () => { if (ticket) void submit(false, true) }, { signal })
  adminDialog?.addEventListener('close', invalidate, { signal })

  // ---- loading ---------------------------------------------------------------
  const loadPolicy = async () => {
    if (!canManage || loaded || signal.aborted) return
    loaded = true
    say(adminDialog, 'Loading policy…', false)
    try {
      policy = policyView.parse(await request('admin/policy'))
      if (signal.aborted) return
      revision = policy.revision
      roles = policy.roles.map(role => ({ group: role.group, allow: [...role.allow], deny: [...role.deny] }))
      members = policy.members.map(member => ({ id: member.id, name: member.name, groups: [...member.groups] }))
      templateSelect.replaceChildren(el('option', { text: 'Choose a template…', value: '' }))
      for (const template of policy.templates) templateSelect.append(el('option', { text: template.name, value: template.name }))
      renderRoles()
      renderMembers()
      invalidate()
      rollbackButton.disabled = !policy.rollback
      say(adminDialog, `Policy revision ${revision}. Preview before applying.`, false)
    } catch {
      loaded = false
      if (!signal.aborted) say(adminDialog, 'Could not load the policy. Check your connection.', true)
    }
  }

  const loadAudit = async () => {
    if (!canAudit || !auditDialog || signal.aborted) return
    say(auditDialog, 'Loading audit…', false)
    try {
      const view = auditView.parse(await request('admin/audit'))
      if (signal.aborted) return
      const list = el('ul', { class: 'admin-audit-list' })
      list.id = 'admin-audit-entries'
      if (!view.entries.length) list.append(el('li', { text: 'No audit entries.' }))
      for (const entry of view.entries) {
        list.append(el('li', { text: `${new Date(entry.time).toISOString()} · ${entry.action} · status ${entry.status} · revision ${entry.revision}` }))
      }
      auditDialog.replaceChildren(...Array.from(auditDialog.children).slice(0, 2), list)
      say(auditDialog, 'Recent administration decisions only.', false)
    } catch {
      if (!signal.aborted) say(auditDialog, 'Could not load the audit log.', true)
    }
  }

  const applyTheme = (value: Preferences) => {
    document.documentElement.dataset.theme = value.theme
    document.documentElement.toggleAttribute('data-simple', value.simple)
  }

  const loadPreferences = async () => {
    if (!canPreferences || !prefsDialog || signal.aborted) return
    say(prefsDialog, 'Loading preferences…', false)
    try {
      const value = preferencesSchema.parse(await request('preferences'))
      if (signal.aborted) return
      applyTheme(value)
      renderPreferences(value)
      say(prefsDialog, '', false)
    } catch {
      if (!signal.aborted) say(prefsDialog, 'Could not load preferences.', true)
    }
  }

  const renderPreferences = (value: Preferences) => {
    if (!prefsDialog) return
    const form = el('form', { class: 'admin-form' })
    form.id = 'admin-preferences-form'
    const themeLabel = el('label', { class: 'admin-field-label', text: 'Theme' })
    const themeSelect = el('select', { attrs: { 'aria-label': 'Theme' } })
    themeSelect.id = 'admin-theme'
    for (const option of ['system', 'light', 'dark'] as const) themeSelect.append(el('option', { text: option, value: option }))
    themeSelect.value = value.theme
    themeLabel.setAttribute('for', themeSelect.id)
    const simpleId = 'admin-simple'
    const simple = el('input', { type: 'checkbox' })
    simple.id = simpleId
    simple.checked = value.simple
    const simpleLabel = el('label', { class: 'admin-field-label', text: 'Simplify navigation (hide optional administration, audit, project and Agent controls)' })
    simpleLabel.setAttribute('for', simpleId)
    const save = el('button', { class: 'btn-primary', type: 'submit', text: 'Save preferences' })
    save.id = 'admin-preferences-save'
    form.append(themeLabel, themeSelect, simpleLabel, simple, save)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (busy || signal.aborted) return
      busy = true
      say(prefsDialog, '', false)
      try {
        const next = preferencesSchema.parse(await request('preferences', {
          theme: themeSelect.value as Preferences['theme'], simple: simple.checked,
        }))
        if (signal.aborted) return
        applyTheme(next)
        say(prefsDialog, 'Preferences saved.', false)
      } catch {
        if (!signal.aborted) say(prefsDialog, 'Could not save preferences.', true)
      } finally {
        busy = false
      }
    }, { signal })
    prefsDialog.replaceChildren(...Array.from(prefsDialog.children).slice(0, 2), form)
  }

  // ---- wiring ------------------------------------------------------------------
  if (adminDialog) {
    const templateRow = el('div', { class: 'admin-row admin-template-row' })
    templateRow.append(templateSelect, addTemplate)
    adminDialog.append(
      el('h3', { class: 'admin-section', text: 'Roles' }),
      templateRow,
      rolesList,
      el('h3', { class: 'admin-section', text: 'Assignments' }),
      membersList,
      previewSection,
      actionsRow,
    )
    openAdmin?.addEventListener('click', () => { adminDialog.showModal(); void loadPolicy() }, { signal })
  }
  openAudit?.addEventListener('click', () => { auditDialog?.showModal(); void loadAudit() }, { signal })
  openPrefs?.addEventListener('click', () => { prefsDialog?.showModal(); void loadPreferences() }, { signal })

  // Appearance is a personal preference: apply it on load so the shell theme
  // matches the account, but a failure must never block the chat surface.
  if (canPreferences) {
    void (async () => {
      try {
        const value = preferencesSchema.parse(await request('preferences'))
        if (!signal.aborted) applyTheme(value)
      } catch { /* preferences unavailable: keep the system theme */ }
    })()
  }

  // ---- teardown -----------------------------------------------------------------
  signal.addEventListener('abort', () => {
    root.replaceChildren()
    for (const dialog of dialogs) {
      if (dialog.open) dialog.close()
      dialog.remove()
    }
    delete document.documentElement.dataset.theme
    document.documentElement.removeAttribute('data-simple')
  }, { once: true })
}
