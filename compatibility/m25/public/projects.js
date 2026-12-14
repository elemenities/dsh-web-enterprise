// M26.D project actions panel. The lead app calls projectPanel() synchronously
// on each project selection; this module owns only the children of `root`.
// All content is set through textContent (never markup), and every async
// result is dropped once a newer selection has replaced this panel, so a
// stale response can never render or report against the current project.
let generation = 0;

const node = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

export function projectPanel({ root, project, call, refresh, report }) {
  const token = ++generation;
  root.replaceChildren();
  if (!project || !project.id) return;
  const alive = () => token === generation;
  const fail = (error) => { if (alive()) report(error?.message || 'request_failed'); };
  const base = `/projects/${project.id}`;

  const panel = node('div', 'project-panel');
  root.append(panel);

  // ---------- project settings (manage only) ----------
  if (project.manage) {
    const settings = node('details', 'project-details');
    settings.append(node('summary', 'project-summary', 'Project settings'));

    const rename = node('form', 'project-form');
    const nameInput = node('input', 'project-input');
    nameInput.type = 'text';
    nameInput.value = project.name;
    nameInput.maxLength = 64;
    nameInput.setAttribute('aria-label', 'Project name');
    const renameBtn = node('button', 'btn btn-quiet', 'Rename');
    renameBtn.type = 'submit';
    rename.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = nameInput.value.trim();
      if (!name) { if (alive()) report('Name is required'); return; }
      try { await call('PATCH', base, { name }); if (alive()) await refresh(); }
      catch (error) { fail(error); }
    });
    rename.append(nameInput, renameBtn);
    if (project.registered) settings.append(rename);

    const members = node('div', 'member-list');
    async function loadMembers() {
      try {
        const { items } = await call('GET', `${base}/members`);
        if (!alive()) return;
        members.replaceChildren();
        if (!items.length) members.append(node('p', 'panel-note', 'No other members.'));
        for (const item of items) {
          const row = node('div', 'member-row');
          row.append(node('span', 'member-id', item.member));
          const remove = node('button', 'btn btn-quiet', 'Remove');
          remove.type = 'button';
          remove.addEventListener('click', async () => {
            try { await call('POST', `${base}/members`, { member: item.member, active: false }); if (alive()) await loadMembers(); }
            catch (error) { fail(error); }
          });
          row.append(remove);
          members.append(row);
        }
      } catch (error) { fail(error); }
    }
    loadMembers();
    settings.append(members);

    const invite = node('form', 'project-form');
    const memberInput = node('input', 'project-input');
    memberInput.type = 'text';
    memberInput.placeholder = 'Member ID';
    memberInput.setAttribute('aria-label', 'Member ID');
    const inviteBtn = node('button', 'btn btn-quiet', 'Invite');
    inviteBtn.type = 'submit';
    invite.addEventListener('submit', async (event) => {
      event.preventDefault();
      const member = memberInput.value.trim();
      if (!member) { if (alive()) report('Member ID is required'); return; }
      try {
        await call('POST', `${base}/members`, { member, active: true });
        if (alive()) { memberInput.value = ''; report(''); await loadMembers(); }
      } catch (error) {
        if (!alive()) return;
        if (error.status === 400 || error.status === 404) report('Enter a valid member ID from this organization.');
        else fail(error);
      }
    });
    invite.append(memberInput, inviteBtn);
    settings.append(invite);

    const archive = node('button', 'btn btn-quiet', project.archived ? 'Unarchive' : 'Archive');
    archive.type = 'button';
    archive.addEventListener('click', async () => {
      try { await call('PATCH', base, { archived: !project.archived }); if (alive()) await refresh(); }
      catch (error) { fail(error); }
    });
    if (project.registered) settings.append(archive);

    const unregister = node('button', 'btn btn-quiet btn-danger', 'Unregister project');
    unregister.type = 'button';
    const canUnregister = !!project.registered && !!project.archived;
    unregister.disabled = !canUnregister;
    if (!canUnregister && project.registered) {
      settings.append(node('p', 'panel-note', 'Archive the project before unregistering it.'));
    }
    unregister.addEventListener('click', async () => {
      if (!confirm(`Unregister "${project.name}"? History and downloads are preserved, but the project leaves the native registry.`)) return;
      try { await call('PATCH', base, { unregister: true }); if (alive()) await refresh(); }
      catch (error) { fail(error); }
    });
    if (project.registered) settings.append(unregister);

    panel.append(settings);
  }

  // ---------- project files (file.read grant only) ----------
  if (project.files) {
    const files = node('details', 'project-details');
    files.append(node('summary', 'project-summary', 'Project files'));

    const list = node('ul', 'file-list');
    list.setAttribute('role', 'list');
    async function loadFiles() {
      try {
        const { items } = await call('GET', `${base}/files`);
        if (!alive()) return;
        list.replaceChildren();
        if (!items.length) list.append(node('li', 'panel-note', 'No files yet.'));
        for (const item of items) {
          const row = node('li', 'file-row');
          row.append(node('span', 'file-name', item.name));
          row.append(node('span', 'file-meta', `${item.bytes} B${item.artifact ? ' · artifact' : ''}`));
          const download = node('button', 'btn btn-quiet', 'Download');
          download.type = 'button';
          download.addEventListener('click', async () => {
            try {
              const file = await call('GET', `${base}/files/${item.id}`);
              if (!alive()) return;
              const url = URL.createObjectURL(new Blob([file.text], { type: 'text/plain' }));
              const anchor = node('a');
              anchor.href = url;
              anchor.download = file.name;
              anchor.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch (error) { fail(error); }
          });
          row.append(download);
          if (item.canDelete) {
            const remove = node('button', 'btn btn-quiet btn-danger', 'Remove');
            remove.type = 'button';
            remove.addEventListener('click', async () => {
              if (!confirm(`Remove "${item.name}"?`)) return;
              try { await call('DELETE', `${base}/files/${item.id}`); if (alive()) await loadFiles(); }
              catch (error) { fail(error); }
            });
            row.append(remove);
          }
          list.append(row);
        }
      } catch (error) { fail(error); }
    }
    loadFiles();
    files.append(list);

    if (project.upload) {
      const upload = node('div', 'project-form');
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.txt';
      fileInput.setAttribute('aria-label', 'Upload .txt file');
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        if (!file.name.toLowerCase().endsWith('.txt')) { if (alive()) report('Only .txt files can be uploaded'); return; }
        if (file.size > 8192) { report('File exceeds 8192 bytes'); return; }
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
        catch { if (alive()) report('Choose a UTF-8 text file'); return; }
        if (!alive()) return;
        try {
          await call('POST', `${base}/files`, { name: file.name, text });
          if (alive()) { report(''); await loadFiles(); }
        } catch (error) { fail(error); }
      });
      upload.append(node('span', 'file-label', 'Upload .txt'), fileInput);
      files.append(upload);
    }

    panel.append(files);
  }
}
