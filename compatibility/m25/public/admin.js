// M28.C Scoped administration UI (frozen contract: docs/verification/M28.md).
// mountAdmin({root, call, caps}) -> cleanup(). Renders inside a modal the
// integration owner opens; opens no dialogs, no global listeners, textContent
// only. Stale responses after cleanup or a newer edit are ignored; failures
// surface fixed safe messages. No raw JSON editor anywhere. Users without any
// administrative capability are told plainly and nothing is fetched.
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const TURN_MAX = 4;

export function mountAdmin({ root, call, caps }) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const btn = (cls, text, onClick) => {
    const b = el('button', `btn ${cls}`, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const check = (labelText, onCheck) => {
    const label = el('label', 'management-check');
    const box = el('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => onCheck(box, label));
    label.append(box, el('span', undefined, labelText));
    return label;
  };
  const fieldset = (legendText) => {
    const fs = el('fieldset', 'management-section');
    fs.append(el('legend', undefined, legendText));
    return fs;
  };

  // ---- no-capability notice -------------------------------------------------
  if (!caps.administration && !caps.audit && !caps.operations) {
    root.classList.add('management');
    root.append(el('p', 'management-note', 'Management is not available for your account.'));
    return () => { root.classList.remove('management'); root.textContent = ''; };
  }

  let alive = true, revision = null, subjects = [], available = [], templates = [];
  let state = null;           // editable draft; response objects are fresh per-mount copies
  let ticket = null;          // {token, revision} while a preview is pending
  let loadSeq = 0, previewSeq = 0, auditSeq = 0, healthSeq = 0;

  const ERROR_TEXT = 'Request failed. Refresh and try again.';
  const error = el('p', 'management-error', ERROR_TEXT);
  error.hidden = true;
  error.setAttribute('role', 'alert');
  const fail = (message = ERROR_TEXT) => { if (alive) { error.textContent = message; error.hidden = false; } };

  // ---- sections (only the capabilities granted to this account) ------------
  let accessList = null;
  let roleNameInput = null, groupNameInput = null, assignSubject = null, assignRoles = null;
  let provision = null, turnLimit = null, modelBox = null, connector = null;
  let applyBtn = null, confirmBox = null, rollbackBtn = null;
  let templateList = null, roleList = null, groupList = null, assignList = null;

  let healthOut = null;
  if (caps.administration) {
    const templatesFs = fieldset('Role templates');
    templateList = el('ul', 'management-templates');
    templatesFs.append(templateList);

    roleList = el('ul', 'management-roles');
    const newRoleForm = el('form', 'management-inline');
    roleNameInput = el('input');
    roleNameInput.type = 'text';
    roleNameInput.id = 'management-new-role-name';
    roleNameInput.autocomplete = 'off';
    const roleLabel = el('label', 'management-field', 'New role name');
    roleLabel.append(roleNameInput);
    newRoleForm.append(roleLabel, btn('', 'Add role', () => addRole()));
    newRoleForm.addEventListener('submit', (e) => { e.preventDefault(); addRole(); });
    const rolesFs = fieldset('Custom roles');
    rolesFs.append(roleList, newRoleForm);

    groupList = el('ul', 'management-groups');
    const newGroupForm = el('form', 'management-inline');
    groupNameInput = el('input');
    groupNameInput.type = 'text';
    groupNameInput.id = 'management-new-group-name';
    groupNameInput.autocomplete = 'off';
    const groupLabel = el('label', 'management-field', 'New group name');
    groupLabel.append(groupNameInput);
    newGroupForm.append(groupLabel, btn('', 'Add group', () => addGroup()));
    newGroupForm.addEventListener('submit', (e) => { e.preventDefault(); addGroup(); });
    const groupsFs = fieldset('Groups');
    groupsFs.append(groupList, newGroupForm);

    assignList = el('ul', 'management-assignments');
    const newAssignForm = el('form', 'management-inline');
    assignSubject = el('select');
    assignSubject.id = 'management-assign-subject';
    assignRoles = el('select');
    assignRoles.id = 'management-assign-roles';
    assignRoles.multiple = true;
    const assignLabel = el('label', 'management-field', 'Subject');
    assignLabel.append(assignSubject);
    const assignRolesLabel = el('label', 'management-field', 'Roles');
    assignRolesLabel.append(assignRoles);
    newAssignForm.append(assignLabel, assignRolesLabel, btn('', 'Add assignment', () => addAssignment()));
    newAssignForm.addEventListener('submit', (e) => { e.preventDefault(); addAssignment(); });
    const assignFs = fieldset('Assignments');
    assignFs.append(assignList, newAssignForm);

    const serviceFs = fieldset('Service policy');
    const provisionLabel = el('label', 'management-field', 'Provisioning');
    provision = el('select');
    provision.id = 'management-provision';
    for (const [value, text] of [['none', 'None'], ['chat', 'Chat']]) {
      const opt = el('option', undefined, text);
      opt.value = value;
      provision.append(opt);
    }
    provisionLabel.append(provision);
    provision.addEventListener('change', () => { if (editStarted()) state.provision = provision.value; });
    const turnLabel = el('label', 'management-field', `Turn limit (1–${TURN_MAX})`);
    turnLimit = el('input');
    turnLimit.type = 'number';
    turnLimit.id = 'management-turn-limit';
    turnLimit.min = '1';
    turnLimit.max = String(TURN_MAX);
    turnLimit.step = '1';
    turnLabel.append(turnLimit);
    turnLimit.addEventListener('change', () => {
      if (!editStarted()) return;
      const n = Number(turnLimit.value);
      state.turnLimit = Number.isFinite(n) ? Math.min(TURN_MAX, Math.max(1, Math.round(n))) : 1;
      turnLimit.value = String(state.turnLimit);
    });
    modelBox = el('input');
    modelBox.type = 'checkbox';
    modelBox.id = 'policy-model';
    const modelLabel = el('label', 'management-check');
    modelLabel.append(modelBox, el('span', undefined, 'Allow local model'));
    modelBox.addEventListener('change', () => { if (editStarted()) state.model = modelBox.checked; });
    const connectorLabel = el('label', 'management-field', 'Connector policy');
    connector = el('select');
    connector.id = 'management-connector';
    for (const [value, text] of [['disabled', 'Disabled'], ['local-note', 'Local note only']]) {
      const opt = el('option', undefined, text);
      opt.value = value;
      connector.append(opt);
    }
    connectorLabel.append(connector);
    connector.addEventListener('change', () => {
      if (editStarted()) state.connector = connector.value;
    });
    serviceFs.append(provisionLabel, turnLabel, modelLabel, connectorLabel);
    root.append(templatesFs, rolesFs, groupsFs, assignFs, serviceFs);

    accessList = el('ul', 'management-access');
    accessList.id = 'policy-access';
    const previewFs = fieldset('Effective access preview');
    const notice = el('p', 'management-note', 'Loading policy…');
    notice.id = 'policy-status';
    notice.setAttribute('role', 'status');
    previewFs.append(notice, accessList);
    const previewBtn = btn('', 'Preview access', () => runPreview(false));
    previewBtn.id = 'policy-preview';
    applyBtn = btn('btn-primary', 'Apply policy', applyPolicy);
    applyBtn.id = 'policy-apply';
    applyBtn.disabled = true;
    const confirmLabel = check('Confirm privilege changes', (box) => {
      applyBtn.disabled = box.checked !== true || ticket === null || ticket.revision !== revision;
    });
    confirmBox = confirmLabel.querySelector('input');
    confirmBox.id = 'policy-confirm';
    rollbackBtn = btn('btn-danger', 'Rollback to previous', () => runPreview(true));
    rollbackBtn.id = 'policy-rollback';
    rollbackBtn.disabled = true;
    const policyBar = el('div', 'management-actions');
    policyBar.append(previewBtn, applyBtn, confirmLabel, rollbackBtn);
    root.append(previewFs, policyBar);
  }

  root.append(error);
  const auditList = caps.audit ? el('ul', 'management-audit') : null;
  if (caps.audit) {
    auditList.id = 'policy-audit';
    auditList.setAttribute('role', 'log');
    const auditFs = fieldset('Audit');
    auditFs.append(auditList);
    auditFs.append(btn('', 'Refresh audit', () => loadAudit()));
    root.append(auditFs);
  }
  if (caps.operations) {
    healthOut = el('p', 'management-health');
    healthOut.setAttribute('role', 'status');
    const healthFs = fieldset('Operations');
    healthFs.append(healthOut);
    healthFs.append(btn('', 'Refresh health', () => loadHealth()));
    root.append(healthFs);
  }

  root.classList.add('management');

  // ---- policy edit -------------------------------------------------------
  // Any policy edit invalidates a pending preview/ticket; the user must
  // preview again before apply. Silently, not as an error.
  const invalidatePreview = () => {
    ticket = null;
    previewSeq += 1; // in-flight preview responses become stale
    applyBtn.disabled = true;
    accessList.textContent = '';
    confirmBox.checked = false;
    root.querySelector('#policy-status').textContent = 'Preview before applying changes. Changes sign employees out.';
  };
  const editStarted = () => {
    if (state === null) return false;
    loadSeq += 1; // a later GET /admin/policy must not clobber live edits
    invalidatePreview();
    return true;
  };

  const grantBoxes = (grants, label) => {
    const wrap = el('div', 'management-grants');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', label);
    for (const g of available) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = grants.includes(g);
      box.addEventListener('change', () => {
        if (!editStarted()) return;
        if (box.checked) grants.push(g);
        else grants.splice(grants.indexOf(g), 1);
      });
      const l = el('label', 'management-check');
      l.append(box, el('span', undefined, g));
      wrap.append(l);
    }
    return wrap;
  };
  const selectedOptions = (select) => [...select.selectedOptions].map((o) => o.value);
  const roleOptions = (select, chosen) => {
    for (const name of [...templates, ...state.roles.map((r) => r.name)]) {
      const opt = el('option', undefined, name);
      opt.value = name;
      opt.selected = chosen.includes(name);
      select.append(opt);
    }
  };

  const renderRoles = () => {
    roleList.textContent = '';
    for (const r of state.roles) {
      const li = el('li', 'management-row');
      li.append(el('strong', undefined, r.name));
      li.append(
        el('span', 'management-caption', 'Allow'),
        grantBoxes(r.allow, `Allow for ${r.name}`),
        el('span', 'management-caption', 'Deny'),
        grantBoxes(r.deny, `Deny for ${r.name}`),
      );
      li.append(btn('btn-danger', 'Remove role', () => {
        editStarted();
        state.roles = state.roles.filter((x) => x.name !== r.name);
        state.groups.forEach((g) => { g.roles = g.roles.filter((n) => n !== r.name); });
        state.assignments.forEach((a) => { a.roles = a.roles.filter((n) => n !== r.name); });
        render();
      }));
      roleList.append(li);
    }
  };

  const renderGroups = () => {
    groupList.textContent = '';
    for (const g of state.groups) {
      const li = el('li', 'management-row');
      li.append(el('strong', undefined, g.name));
      const members = el('select');
      members.multiple = true;
      members.size = Math.min(subjects.length, 5);
      members.setAttribute('aria-label', `Members for ${g.name}`);
      for (const s of subjects) {
        const opt = el('option', undefined, s);
        opt.value = s;
        opt.selected = g.members.includes(s);
        members.append(opt);
      }
      members.addEventListener('change', () => {
        if (!editStarted()) return;
        g.members = selectedOptions(members);
      });
      li.append(el('span', 'management-caption', 'Members'), members);
      const rolesBox = el('select');
      rolesBox.multiple = true;
      rolesBox.setAttribute('aria-label', `Roles for ${g.name}`);
      roleOptions(rolesBox, g.roles);
      rolesBox.addEventListener('change', () => {
        if (!editStarted()) return;
        g.roles = selectedOptions(rolesBox);
      });
      li.append(el('span', 'management-caption', 'Roles'), rolesBox);
      li.append(btn('btn-danger', 'Remove group', () => {
        editStarted();
        state.groups = state.groups.filter((x) => x !== g);
        render();
      }));
      groupList.append(li);
    }
  };

  const renderAssignments = () => {
    assignList.textContent = '';
    for (const a of state.assignments) {
      const li = el('li', 'management-row');
      li.append(el('span', 'management-subject', a.subject));
      const box = el('select');
      box.multiple = true;
      box.setAttribute('aria-label', `Roles for ${a.subject}`);
      roleOptions(box, a.roles);
      box.addEventListener('change', () => {
        if (!editStarted()) return;
        a.roles = selectedOptions(box);
      });
      li.append(box);
      li.append(btn('btn-danger', 'Remove assignment', () => {
        editStarted();
        state.assignments = state.assignments.filter((x) => x !== a);
        render();
      }));
      assignList.append(li);
    }
    assignRoles.textContent = '';
    roleOptions(assignRoles, []);
  };

  const renderService = () => {
    provision.value = state.provision;
    turnLimit.value = String(state.turnLimit);
    modelBox.checked = state.model;
    connector.value = state.connector;
  };

  const render = () => {
    if (!alive || !state) return;
    renderRoles();
    renderGroups();
    renderAssignments();
    renderService();
  };

  function addRole() {
    if (!editStarted()) return;
    const name = roleNameInput.value.trim().toLowerCase();
    if (!NAME.test(name) || templates.includes(name) || state.roles.some((r) => r.name === name)) { fail(); return; }
    state.roles.push({ name, allow: [], deny: [] });
    roleNameInput.value = '';
    render();
  }
  function addGroup() {
    if (!editStarted()) return;
    const name = groupNameInput.value.trim().toLowerCase();
    if (!NAME.test(name) || state.groups.some((g) => g.name === name)) { fail(); return; }
    state.groups.push({ name, roles: [], members: [] });
    groupNameInput.value = '';
    render();
  }
  function addAssignment() {
    if (!editStarted()) return;
    const subject = assignSubject.value;
    if (!subjects.includes(subject) || state.assignments.some((a) => a.subject === subject)) { fail(); return; }
    const roles = selectedOptions(assignRoles);
    if (!roles.length) { fail(); return; }
    state.assignments.push({ subject, roles });
    assignRoles.selectedIndex = -1;
    render();
  }

  // ---- preview / apply / rollback ----------------------------------------
  const showAccess = (list) => {
    accessList.textContent = '';
    for (const item of list) {
      const li = el('li', 'management-row');
      li.append(el('span', 'management-subject', item.subject));
      const labels = { personalChat: 'Chat', personalAgent: 'Agent', projects: 'Projects', temporaryChat: 'Temporary Chat' };
      li.append(el('span', undefined, item.features.map(key => labels[key]).join(', ') || 'No available features'));
      li.append(el('span', 'management-note', item.grants.length ? `Grants: ${item.grants.join(', ')}` : 'No grants'));
      accessList.append(li);
    }
  };
  async function runPreview(rollback = false) {
    if (!caps.administration || state === null) return;
    error.hidden = true;
    invalidatePreview();
    const seq = previewSeq;
    try {
      const data = await call('POST', '/admin/preview',
        rollback ? { revision, rollback: true } : { revision, policy: state });
      if (!alive || seq !== previewSeq) return;
      ticket = { token: data.ticket, revision };
      root.querySelector('#policy-status').textContent = rollback
        ? 'Confirm to restore the previous policy and preferences for this tenant. Employees will be signed out.'
        : 'Confirm to apply this policy. Employees will be signed out. Project access still requires membership.';
      showAccess(data.access);
      confirmBox.checked = false;
      applyBtn.disabled = true;
    } catch {
      if (alive && seq === previewSeq) {
        invalidatePreview();
        fail('Request failed. Reauthenticate with a fresh sign in, then try again.');
      }
    }
  }
  async function applyPolicy() {
    if (!caps.administration || ticket === null || confirmBox.checked !== true) return;
    const seq = ++previewSeq;
    const sent = ticket;
    applyBtn.disabled = true;
    try {
      const data = await call('POST', '/admin/apply', { revision, ticket: sent.token, confirm: true });
      if (!alive || seq !== previewSeq) return;
      adopt(data);
      root.querySelector('#policy-status').textContent = `Policy revision ${revision} applied.`;
    } catch {
      if (alive && seq === previewSeq) {
        invalidatePreview();
        fail('Request failed. Reauthenticate with a fresh sign in, then preview and apply again.');
      }
    }
  }

  // ---- adopt server state -------------------------------------------------
  function adopt(data) {
    revision = data.revision;
    subjects = data.subjects;
    available = data.available;
    templates = data.templates.map((t) => t.name);
    // Response objects are fresh per request, never shared: reference directly.
    state = data.policy;
    invalidatePreview();
    rollbackBtn.disabled = !(caps.administration && data.canRollback);
    render();
    templateList.textContent = '';
    for (const t of data.templates) {
      const li = el('li', 'management-row');
      li.append(el('strong', undefined, t.name));
      li.append(el('span', 'management-note', `allow: ${t.allow.join(', ') || '—'} · deny: ${t.deny.join(', ') || '—'}`));
      templateList.append(li);
    }
    assignSubject.textContent = '';
    for (const s of subjects) {
      const opt = el('option', undefined, s);
      opt.value = s;
      assignSubject.append(opt);
    }
    if (caps.audit) loadAudit();
    if (caps.operations) loadHealth();
  }

  // ---- audit / health -----------------------------------------------------
  async function loadAudit() {
    if (!caps.audit) return;
    const seq = ++auditSeq;
    try {
      const data = await call('GET', '/admin/audit');
      if (!alive || seq !== auditSeq) return;
      auditList.textContent = '';
      for (const item of data.items) {
        const li = el('li', 'management-row');
        const when = new Date(item.at);
        const time = el('time', 'management-audit-at');
        time.dateTime = when.toISOString();
        time.textContent = Number.isNaN(when.getTime()) ? item.at : when.toLocaleString();
        li.append(time);
        li.append(el('span', undefined, `${item.actor} · ${item.action} · ${item.resource} · ${item.outcome}`));
        if (item.tenant) li.append(el('span', 'management-audit-at', item.tenant));
        if (item.request) li.append(el('span', 'management-audit-request', item.request));
        auditList.append(li);
      }
    } catch { if (alive && seq === auditSeq) fail(); }
  }
  async function loadHealth() {
    if (!caps.operations) return;
    const seq = ++healthSeq;
    try {
      const data = await call('GET', '/admin/health');
      if (!alive || seq !== healthSeq) return;
      // tokens is null when the metric is unavailable; that differs from zero.
      const tokens = data.tokens === null ? 'tokens unavailable' : `tokens ${data.tokens}`;
      healthOut.textContent = data.ready
        ? `Ready · workers ${data.workers} · turns ${data.turns} · queued ${data.queued} · ${tokens}`
        : 'Not ready';
    } catch { if (alive && seq === healthSeq) healthOut.textContent = 'Health unavailable'; }
  }
  async function load() {
    if (!caps.administration) return; // audit/operations accounts never fetch policy
    const seq = ++loadSeq;
    try {
      const data = await call('GET', '/admin/policy');
      if (!alive || seq !== loadSeq) return;
      adopt(data);
    } catch { if (alive && seq === loadSeq) fail(); }
  }
  if (caps.administration) load();
  else {
    if (caps.audit) loadAudit();
    if (caps.operations) loadHealth();
  }

  return () => {
    alive = false;
    root.classList.remove('management');
    root.textContent = '';
  };
}
