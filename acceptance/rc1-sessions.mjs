import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { connect, guard, protocol } from './rc1-streams.mjs';
import { events } from './rc1-events.mjs';
import {
  blockedRoutes, checkColdSettings, checkWebSettings, readExports, rejectExports, rejectHostCapabilities,
  rejectOperations, rejectPluginAccess, rejectReferenceAccess, writerOperations,
} from './rc1-fetch.mjs';
import { cardSample } from './rc1-plugin-cases.mjs';
import { commandsOutcome } from './rc1-unary.mjs';

const roles = ['owner', 'reader', 'outsider', 'admin'];
const imageMethod = 'session/attachment';
const list = (api, user) => api.rpc(user, 'session/list', { _request: {} });
const create = (api, user, workspaceId, sessionId) =>
  api.rpc(user, 'session/create', { request: { workspaceId, sessionId } });
const address = sessionId => ({ kind: 'session', sessionId });
const title = prefix => `${prefix} ${randomUUID().slice(0, 8)}`;

async function signIn(api) {
  const users = {};
  for (const role of roles) users[role] = await api.login(api.accounts[role]);
  assert.equal(new Set(roles.map(role => users[role].principal.userId)).size, roles.length);
  return users;
}

async function denied(api, user, method, args, code) {
  const { status, headers, body } = await api.call(user, method, args);
  assert.equal(status, 403, `${method}: expected refusal before gateway dispatch`);
  if (method === imageMethod) {
    assert.equal(headers.get('cache-control'), 'private, no-store');
    assert.ok(isDeepStrictEqual(body, {
      code: 'session-not-readable', message: 'This session is not available to the current account.',
    }), 'expected opaque image refusal without a gateway result');
    return;
  }
  assert.ok(typeof body.code === 'string' && body.code.length > 0 && !('result' in body), method);
  if (code) assert.equal(body.code, code, method);
  if (code === 'not-session-owner') {
    assert.equal(body.message, 'Only the Session creator may modify this Session.', method);
  }
}

async function gatewayError(api, user, method, request, code) {
  const { status, body } = await api.call(user, method, { request });
  assert.equal(status, 200, `${method}: expected a gateway response`);
  assert.equal(body.result.ok, false, method);
  assert.equal(body.result.error.code, code, method);
}

async function baseline(api, user, endpoint) {
  const frame = await api.follow(user, endpoint);
  assert.equal(frame.type, 'baseline', endpoint);
  return frame.value;
}

async function personalWorkspaces(api, users) {
  const ids = {};
  const paths = {};
  for (const role of roles) {
    const user = users[role];
    const path = join(process.env.DSH_HOME, 'personal-workspaces', encodeURIComponent(user.principal.userId));
    paths[role] = path;
    for (let pass = 0; pass < 2; pass++) {
      assert.equal((await list(api, user)).items.length, 0, `${role}: fresh session list`);
      const { items } = await baseline(api, user, 'workspace/follow');
      assert.equal(items.length, 1, `${role}: unexpected workspace`);
      const own = items.filter(item => item.path === path);
      assert.equal(own.length, 1, `${role}: exact personal directory`);
      const { workspaceId } = own[0];
      assert.ok(typeof workspaceId === 'string' && workspaceId.length > 0);
      if (pass) assert.equal(workspaceId, ids[role], `${role}: unstable workspace identity`);
      ids[role] = workspaceId;
    }
    const info = await stat(path);
    assert.ok(info.isDirectory());
    assert.equal(info.mode & 0o777, 0o700, `${role}: personal directory permissions`);
  }
  assert.equal(new Set(Object.values(ids)).size, roles.length);
  return { personalIds: ids, personalPaths: paths };
}

async function createGroup(api, users, groupName) {
  const { owner, reader } = users;
  const group = await api.rpc(owner, 'authGroups/createGroup', { name: groupName });
  const { groupId } = group;
  assert.ok(typeof groupId === 'string' && groupId.length > 0);
  assert.equal(group.ownerId, owner.principal.userId);
  const membership = { groupId, username: api.accounts.reader.username };
  const added = await api.rpc(owner, 'authGroups/addMember', membership);
  assert.ok(added.memberIds.includes(reader.principal.userId));
  return groupId;
}

async function groupWorkspace(api, owner, { groupPath: path, groupId }) {
  await mkdir(path, { mode: 0o700 });
  const args = { request: { path } };
  await denied(api, owner, 'workspace/create', args, 'workspace-read-only');
  await api.rpc(owner, 'sessionAccessRemote/beginWorkspaceCreation', { scopeId: groupId });
  const { created, workspace } = await api.rpc(owner, 'workspace/create', args);
  assert.equal(created, true);
  assert.ok(workspace.path === path && workspace.workspaceId);
  await denied(api, owner, 'workspace/create', args, 'workspace-read-only');
  for (const explicit of [{ path, scopeId: groupId }, { request: { path, scopeId: groupId } }]) {
    const resolved = await api.rpc(owner, 'workspace/create', explicit);
    assert.deepEqual(resolved, { workspace, created: false });
  }
  return workspace.workspaceId;
}

async function rename(api, user, id, title) {
  const value = await api.rpc(user, 'session/rename', { request: { sessionId: id, title } });
  assert.ok(value.title === title && Number.isSafeInteger(value.seq), 'owner rename');
  return value.seq;
}

async function rejectNamedReuse(api, users, state, session, otherMember) {
  const request = { sessionId: session.id, workspaceId: state.groupWorkspaceId, agentPreset: 'minimal' };
  await denied(api, otherMember, 'session/create', { request });
  await denied(api, users[session.role], 'session/create', {
    request: { ...request, workspaceId: state.personalIds[session.role] },
  });
}

async function namedCreation(api, users, personalIds) {
  // A native failure must leave neither a claim nor a lock. Two other accounts then
  // contend for that same fresh ID in different, individually writable workspaces.
  const id = randomUUID();
  await gatewayError(api, users.reader, 'session/create', {
    workspaceId: personalIds.reader, sessionId: id, cwd: api.root,
  }, 'gateway/bad-request');
  const contenders = ['owner', 'outsider'];
  const results = await Promise.all(contenders.map(role => api.call(users[role], 'session/create', {
    request: { workspaceId: personalIds[role], sessionId: id },
  })));
  const winner = results.findIndex(({ status }) => status === 200);
  assert.notEqual(winner, -1, 'named create lock did not recover');
  const result = results[winner].body.result;
  assert.equal(result.ok, true, 'winning create failed');
  assert.equal(result.value.sessionId, id);
  const lost = results[1 - winner];
  assert.ok((lost.status === 403 || lost.status === 409) && lost.body.code, 'colliding create reached dispatch');
  const role = contenders[winner];
  return { id, role, scopeId: 'personal', title: title('Claim') };
}

// Keep these probes inert even if a request slips past the enterprise policy.
// Whitespace fails native prompt validation; an empty list can retry a turn.
function mutationProbes() {
  const content = [{ type: 'text', text: ' ' }];
  return [
    ['session/rename', { title: '' }],
    ['session/fork', { atSeq: -1 }],
    ['session/selectModel', { provider: 'm7-unregistered-' + randomUUID(), model: 'unavailable' }],
    ['session/prompt', { requestId: randomUUID(), mode: 'queue', content }],
    ['session/updateQueue', { itemId: randomUUID(), action: { kind: 'edit', content } }],
    ['session/cancel', {}],
  ];
}

async function rejectWrites(api, user, sessionId) {
  await denied(api, user, 'session/rename', { request: { sessionId, title: 'Rejected rename' } }, 'not-session-owner');
  await denied(api, user, 'session/fork', { request: { sessionId } }, 'not-session-owner');
  for (const [method, fields] of mutationProbes()) {
    await denied(api, user, method, { request: { ...fields, sessionId } }, 'not-session-owner');
  }
  await rejectOperations(api, user, sessionId);
}

function assertFields(row, session, role) {
  assert.equal(row.scopeId, session.scopeId, `${role}: scope`);
  assert.equal(row.writable, role === session.role, `${role}: writer`);
}

function hasMessage(records, session) {
  const messages = records.filter(({ event }) => event.type === 'user/message');
  if (messages.length !== 1) return false;
  const { source, content } = messages[0].event.data;
  return source.kind === 'user' && content.some(part => part.type === 'text' && part.text === session.text)
    && content.some(part => part.type === 'image' && isDeepStrictEqual(part.attachment, session.image.ref));
}

async function checkImage(api, user, { id: sessionId, image }, visible) {
  const args = { request: { sessionId, attachment: image.ref } };
  if (!visible) return denied(api, user, imageMethod, args);
  const { status, headers, body } = await api.call(user, imageMethod, args);
  assert.equal(status, 200, 'journaled image read');
  assert.equal(headers.get('cache-control'), 'private, no-store');
  assert.ok(body.result?.ok === true, 'expected successful image envelope');
  const { attachment, data } = body.result.value;
  assert.ok(isDeepStrictEqual(attachment, image.ref), 'wrong image reference');
  assert.ok(data === image.data, 'wrong normalized image data');
  const bytes = Buffer.from(data, 'base64');
  assert.equal(bytes.length, image.ref.bytes);
  assert.ok(`sha256:${createHash('sha256').update(bytes).digest('hex')}` === image.ref.attachmentId,
    'image digest mismatch');
}

async function rejectImageSubstitutions(api, { owner, reader }, state) {
  const personal = state.sessions.find(s => s.image && s.scopeId === 'personal');
  const group = state.sessions.find(s => s.id === state.groupSessionId);
  const own = state.sessions.find(s => s.role === 'reader' && s.scopeId === 'personal');
  const attachment = group.image.ref;
  // The owner may read both logs. Neither that grant nor a known digest is enough.
  for (const [user, request] of [
    [reader, { sessionId: group.id, attachment: personal.image.ref }],
    [owner, { sessionId: group.id, attachment: personal.image.ref }],
    [owner, { sessionId: personal.id, attachment }],
    [reader, { sessionId: own.id, attachment }],
    [owner, { sessionId: randomUUID(), attachment }],
    [reader, { sessionId: group.id, attachment: { ...attachment, name: 'other.png' } }],
    [reader, { sessionId: group.id, attachment: { ...attachment, width: attachment.width + 1 } }],
    [reader, { agentId: group.id, attachment }],
    [reader, { sessionId: group.id, attachmentId: attachment.attachmentId }],
  ]) await denied(api, user, imageMethod, { request });
  await denied(api, reader, imageMethod, { sessionId: group.id, attachment });
}

async function checkReads(api, user, role, session, visible) {
  const { id: sessionId } = session;
  await checkImage(api, user, session, visible);
  const requests = {
    'sessionAccessRemote/sessionAccess': { sessionId },
    'session/state': { request: { sessionId } },
    'session/wait': { request: { sessionId, timeoutMs: 3000 } },
    'session/projections': { request: { sessionId } },
    'session/page': { request: { address: address(sessionId) } },
    'session/events': { request: { address: address(sessionId) } },
  };
  for (const [method, args] of Object.entries(requests)) {
    if (!visible) {
      await denied(api, user, method, args, 'session-not-readable');
      continue;
    }
    const result = await api.rpc(user, method, args);
    switch (method) {
      case 'sessionAccessRemote/sessionAccess': assertFields(result, session, role); break;
      case 'session/state': assert.equal(result.running, false); break;
      case 'session/wait': assert.equal(result.reason, 'idle'); break;
      case 'session/projections': assert.equal(result.kind, 'sequenced'); break;
      default: {
        assert.ok(hasMessage(result.records, session), `${method}: real marker message and image`);
        if (session.image && session.scopeId !== 'personal') {
          assert.ok(result.records.some(({ event }) => event.type === 'assistant/message'
            && event.data.message.content.some(part => part.type === 'text'
              && Object.values(cardSample).every(marker => part.text.includes(marker)))),
          `${method}: missing archived answer, code or action card`);
        }
        const lastTitle = result.records.findLast(({ event }) => event.type === 'session/title');
        assert.ok(lastTitle?.event.data.title === session.title, `${method}: title changed`);
        assert.ok(!result.records.some(({ event }) => event.type === 'agent-preset/selected'), 'preset changed on denial');
      }
    }
  }
}

function exactRows(items, expected, label) {
  assert.equal(items.length, expected.length, `${label}: unexpected row count`);
  const byId = new Map(items.map(row => [row.sessionId, row]));
  for (const { id } of expected) assert.ok(byId.has(id), `${label}: missing or duplicate session`);
  return byId;
}

async function checkVisibility(api, user, role, state, phase) {
  const cold = phase === 'cold';
  const member = role !== 'outsider' && phase !== 'removed';
  const visible = session => session.scopeId === 'personal' ? role === session.role : member;
  const expected = state.sessions.filter(visible);
  const shared = expected.filter(session => session.scopeId === state.groupId);
  // Before any operation that could warm a restarted session.
  const library = exactRows(await api.rpc(user, 'sessionAccessRemote/library'), shared, `${role}: library`);
  for (const session of shared) {
    const row = library.get(session.id);
    assert.equal(row.groupId, state.groupId);
    assert.ok(row.groupName === state.groupName && row.ownerName === api.accounts[session.role].displayName);
    assert.ok(row.title === (cold ? '' : session.title), `${role}: ${phase} library title`);
    assert.ok(Number.isFinite(Date.parse(row.updatedAt)) && new Date(row.updatedAt).toISOString() === row.updatedAt);
  }
  const owned = shared.filter(session => session.role === role);
  const shares = exactRows(await api.rpc(user, 'sessionAccessRemote/myShares'), owned, `${role}: ${phase} created shares`);
  for (const session of owned) {
    const row = shares.get(session.id);
    assert.ok(row.ownerId === user.principal.userId && row.groupId === state.groupId
      && row.visibility === 'group-shared' && row.writable === true, `${role}: ${phase} share authority`);
  }
  const rows = exactRows((await list(api, user)).items, expected, `${role}: list`);
  for (const session of expected) assertFields(rows.get(session.id), session, role);
  for (const session of state.sessions) {
    if (!session.text) continue;
    const readable = visible(session);
    await checkReads(api, user, role, session, readable);
    if (!cold) {
      const search = await api.rpc(user, 'session/search', { request: { query: session.text } });
      assert.equal(search.hasMore, false);
      const hits = exactRows(search.items, readable ? [session] : [], `${role}: content search`);
      if (readable) {
        const hit = hits.get(session.id);
        assertFields(hit, session, role);
        assert.ok(hit.snippet.includes(session.text), `${role}: missing search snippet`);
      } else assert.ok(!JSON.stringify(search).includes(session.text), `${role}: hidden snippet`);
    }
  }
}

function exactIds(actual, expected, label) {
  const ids = new Set(actual);
  assert.ok(actual.length === expected.length && ids.size === actual.length
    && expected.every(id => ids.has(id)), label);
}

function visible(role, session, phase) {
  return session.scopeId === 'personal' ? session.role === role : role !== 'outsider' && phase !== 'removed';
}

function workspaceFor(state, session) {
  return session.scopeId === 'personal' ? state.personalIds[session.role] : state.groupWorkspaceId;
}

function checkWorkspace(row, state, role, sessions) {
  const personal = row.workspaceId === state.personalIds[role];
  assert.ok(row.path === (personal ? state.personalPaths[role] : state.groupPath), `${role}: workspace path`);
  const nested = sessions.filter(session => workspaceFor(state, session) === row.workspaceId);
  exactIds(row.sessionIds, nested.map(session => session.id), `${role}: workspace membership`);
}

async function roster(view, state, phase) {
  const { mux, role } = view;
  view.workspace = mux.open('workspace/follow');
  view.control = mux.open('session/control');
  view.status = mux.open('sessionStatus/follow');
  view.events = mux.open('$events');
  view.logs = new Map();
  const sessions = phase === 'fresh' ? [] : state.sessions.filter(s => visible(role, s, phase));
  const workspaceIds = [state.personalIds[role]];
  if (phase !== 'fresh' && phase !== 'removed' && role !== 'outsider') workspaceIds.push(state.groupWorkspaceId);
  const workspace = await view.workspace.next();
  assert.equal(workspace.type, 'baseline');
  exactIds(workspace.value.items.map(row => row.workspaceId), workspaceIds, `${role}: workspace baseline`);
  for (const row of workspace.value.items) checkWorkspace(row, state, role, sessions);
  assert.ok(!workspace.value.archivedSessionIds.length && !workspace.value.pinnedSessionIds.length);
  const control = await view.control.next();
  assert.equal(control.type, 'baseline');
  // Control describes attached sessions, not the durable list. Only the group
  // conversation has been attached by the mixed-library check after a restart.
  const attached = phase === 'cold' ? sessions.filter(s => s.id === state.groupSessionId) : sessions;
  exactIds(Object.keys(control.value.projections), attached.map(s => s.id), `${role}: control baseline`);
  for (const session of attached) {
    const block = control.value.projections[session.id];
    assert.ok(Number.isSafeInteger(block.asOfSeq) && block.values.title === session.title, `${role}: control title`);
  }
  const status = await view.status.next();
  assert.equal(status.type, 'baseline');
  exactIds(status.items.map(item => item.sessionId), phase === 'cold' ? [] : sessions.map(s => s.id),
    `${role}: reading records`);
  assert.ok(status.items.every(item => item.manualUnread));
  const ready = await view.events.next();
  assert.ok(ready.type === 'ready' && ready.clientId && typeof ready.host.home === 'string');
}

// Before the create response, the new workspace ID, server-assigned session ID
// and contested ID's owner are unknown. Check those early frames again at close.
async function watching(api, users, state, phase, run, selected = roles) {
  const views = {};
  try {
    for (const role of selected) {
      const inspect = guard(state, role, phase === 'removed');
      const early = phase === 'fresh' ? [] : undefined;
      const mux = await connect(api, users[role], frame => { inspect(frame); early?.push(frame); });
      const view = views[role] = { role, mux, early };
      await roster(view, state, phase);
    }
    return await run(views);
  } finally {
    await Promise.all(Object.values(views).map(async ({ role, mux, early }) => {
      await mux.close();
      if (early) early.forEach(guard(state, role));
    }));
  }
}

async function journal(view, session, activate) {
  const stream = view.mux.open('session/follow', { request: {
    address: address(session.id), activate, assistantStream: true,
  } });
  const opening = await stream.next();
  assert.ok(opening.type === 'snapshot' && opening.header.id === session.id
    && Number.isSafeInteger(opening.cursor) && Number.isSafeInteger(opening.assistantStream.revision),
  `${view.role}: journal opening`);
  if (session.text) assert.ok(hasMessage(opening.records, session), `${view.role}: missing journal marker or image`);
  view.logs.set(session.id, stream);
}

async function checkFollow(view, state, phase) {
  for (const session of state.sessions) {
    if (visible(view.role, session, phase)) {
      await journal(view, session, phase !== 'cold');
    } else {
      await view.mux.open('session/follow', { request: { address: address(session.id) } }).denied();
    }
  }
  const target = state.sessions.find(s => visible(view.role, s, phase));
  if (!target) return;
  const hidden = state.sessions.find(s => !visible(view.role, s, phase));
  const sessionId = target.id;
  const unrelated = state.sessions.find(s => s !== target && visible(view.role, s, phase));
  if (unrelated) {
    await view.mux.open('session/follow', { request: { address: {
      kind: 'subagent', mode: 'unknown', parentSessionId: sessionId, childSessionId: unrelated.id,
    } } }).denied();
  }
  for (const args of [
    { request: { address: address(randomUUID()) } },
    { sessionId }, { request: { sessionId } }, { request: { address: {} } },
    { request: { address: address(sessionId), sessionId: hidden.id } },
    { request: { address: { ...address(sessionId), childSessionId: hidden.id } } },
    { request: { address: { kind: 'subagent', mode: 'unknown', parentSessionId: sessionId, childSessionId: hidden.id } } },
    { request: { address: address(sessionId) }, sessionId: hidden.id },
  ]) await view.mux.open('session/follow', args).denied();
}

async function updatedWorkspace(view, state, workspaceId, sessions, changed) {
  let row;
  await view.workspace.until(frame => {
    assert.ok(['replace', 'upsert', 'order'].includes(frame.type), 'Unexpected workspace change');
    row = frame.type === 'replace' ? frame.value.items.find(item => item.workspaceId === workspaceId)
      : frame.workspace?.workspaceId === workspaceId ? frame.workspace : undefined;
    return row && changed(row);
  });
  checkWorkspace(row, state, view.role, sessions);
}

async function renamed(api, users, views, session, title) {
  const seq = await rename(api, users[session.role], session.id, title);
  for (const view of Object.values(views)) {
    const journal = view.logs.get(session.id);
    if (!journal) continue;
    const update = await view.control.until(frame => frame.sessionId === session.id
      && frame.changes.some(change => change.key === 'title' && change.val === title));
    assert.ok(update.type === 'projection' && update.seq === seq, `${view.role}: title projection cut`);
    const entry = await journal.until(frame => frame.type === 'event' && frame.event.seq >= seq);
    assert.ok(entry.event.seq === seq && entry.event.type === 'session/title' && entry.event.data.title === title,
      `${view.role}: live title event`);
  }
}

async function marked(api, user, views, session) {
  await api.rpc(user, 'sessionStatus/mark', { sessionId: session.id, action: { type: 'unread' } });
  for (const view of Object.values(views)) {
    if (!view.logs.has(session.id)) continue;
    const frame = await view.status.next();
    assert.ok(frame.type === 'changed' && frame.state.sessionId === session.id && frame.state.manualUnread,
      `${view.role}: live reading record`);
  }
}

async function liveCreates(api, users, state, views, personal, group, reader, admin, outsider) {
  const committed = [];
  async function discover(session) {
    committed.push(session);
    for (const view of Object.values(views)) {
      if (!visible(view.role, session)) continue;
      await updatedWorkspace(view, state, workspaceFor(state, session), committed, row => row.sessionIds.includes(session.id));
      const projection = await view.control.until(frame => frame.sessionId === session.id);
      assert.ok(projection.type === 'projection' && Number.isSafeInteger(projection.seq) && projection.changes.length,
        `${view.role}: committed projection`);
      await view.events.until(frame => frame.type === 'emit' && frame.event === 'api-session/added'
        && frame.args.length === 1 && frame.args[0].sessionId === session.id);
      await journal(view, session, true);
    }
  }
  async function createNamed(session) {
    const result = await create(api, users[session.role], workspaceFor(state, session), session.id);
    assert.ok(result.sessionId === session.id, 'named create');
    await discover(session);
  }

  await createNamed(personal);
  state.groupWorkspaceId = await groupWorkspace(api, users.owner, state);
  const workspaceId = state.groupWorkspaceId;
  for (const role of ['owner', 'reader', 'admin']) {
    await updatedWorkspace(views[role], state, workspaceId, committed, () => true);
  }
  await createNamed(group);
  await rejectNamedReuse(api, users, state, group, users.reader);
  const claim = await namedCreation(api, users, state.personalIds);
  state.sessions.push(claim);
  await discover(claim);
  await createNamed(reader);
  const { sessionId } = await create(api, users.reader, workspaceId);
  assert.ok(sessionId && sessionId !== group.id, 'member must receive a distinct server-generated ID');
  const other = { id: sessionId, role: 'reader', scopeId: state.groupId, title: title('Member') };
  state.sessions.push(other);
  await discover(other);
  // The archived answer started a turn in group. Only the member's session is still blank.
  const retry = await create(api, users.reader, workspaceId, other.id);
  assert.equal(retry.sessionId, other.id, 'owner retry did not reuse the blank session');
  assert.ok(retry.agentPreset && retry.agentPreset !== 'minimal', 'probe must request a different preset');
  await rejectNamedReuse(api, users, state, other, users.owner);
  const history = await api.rpc(users.reader, 'session/events', { request: { address: address(other.id) } });
  assert.ok(!history.records.some(({ event }) => event.type === 'agent-preset/selected'), 'blank preset changed on denial');
  await createNamed(admin);
  // This is always the outsider's own positive sentinel, regardless of who
  // won the named-create race. No sleep can prove exclusion on a live source.
  await createNamed(outsider);
  await api.rpc(users.owner, 'workspace/rename', { request: { workspaceId, title: state.workspaceTitle } });
  for (const role of ['owner', 'reader', 'admin']) {
    await updatedWorkspace(views[role], state, workspaceId, committed, row => row.title === state.workspaceTitle);
  }
  for (const session of committed) {
    await renamed(api, users, views, session, session.title);
    await marked(api, users[session.role], views, session);
  }
  // A read-only member may acknowledge the shared record; a foreign reader
  // must not reach even the native existence check.
  await marked(api, users.reader, views, group);
  for (const sessionId of [undefined, personal.id, group.id, randomUUID()]) {
    await denied(api, users.outsider, 'sessionStatus/mark', { sessionId, action: { type: 'unread' } }, 'session-not-readable');
  }
  return other;
}

async function checkReferenceStep(api, owner, state, mode) {
  const group = state.sessions.find(s => s.id === state.groupSessionId);
  const personal = state.sessions.find(s => s.scopeId === 'personal' && s.image);
  const marker = join(api.root, `m11-step-${mode}`);
  await assert.rejects(stat(marker), { code: 'ENOENT' });
  const result = await api.rpc(owner, 'session/state', { request: { sessionId: group.id } });
  assert.ok(result.running === false, 'reference destination is not idle');
  const file = await stat(marker);
  assert.ok(file.isFile() && file.size === 0 && (file.mode & 0o777) === 0o600, 'invalid preparation marker');
  const { records } = await api.rpc(owner, 'session/events', { request: { address: address(group.id) } });
  assert.ok(hasMessage(records, group) && !records.some(({ event }) =>
    event.type === 'user/message' && event.data.source.kind === 'session-reference')
    && !JSON.stringify(records).includes(personal.text), 'preparation changed the destination journal');
}

async function rejectReferenceQueries(api, user, agentId) {
  for (const query of ['', 'm11-synthetic']) await rejectReferenceAccess(api, user, agentId, query);
}

async function checkCommands(api, evidence, key, user, agentId) {
  const response = await api.call(user, 'commands/list', { agentId });
  evidence.record(key, commandsOutcome(response));
}

async function rejectMalformedCommandTargets(api, owner, personalId, groupId) {
  const request = { agentId: groupId };
  for (const args of [{}, { agentId: [personalId] }, { agentId: personalId, request }, { request }]) {
    await denied(api, owner, 'commands/list', args, 'session-not-readable');
  }
}

async function membershipChanges(api, users, state, views, group, other, outsider, evidence) {
  const { owner, reader } = users;
  const membership = { groupId: state.groupId, username: api.accounts.reader.username };
  await checkImage(api, reader, group, true);
  await checkCommands(api, evidence, '3-before', reader, group.id);
  const removed = await api.rpc(owner, 'authGroups/removeMember', membership);
  assert.ok(!removed.memberIds.includes(reader.principal.userId));
  await views.reader.mux.closed(4003);
  await checkCommands(api, evidence, '3-removed', reader, group.id);
  const continuing = { owner: views.owner, admin: views.admin, outsider: views.outsider };
  await denied(api, reader, 'session/create', { request: { workspaceId: state.groupWorkspaceId } }, 'workspace-not-readable');
  await rejectWrites(api, reader, group.id);
  await rejectWrites(api, reader, other.id);
  await renamed(api, users, continuing, group, state.removedTitle);
  await checkVisibility(api, reader, 'reader', state, 'removed');
  await rejectReferenceQueries(api, reader, group.id);
  await watching(api, users, state, 'removed', async isolated => {
    await checkFollow(isolated.reader, state, 'removed');
    await renamed(api, users, continuing, group, group.title);
    await marked(api, owner, continuing, group);
    const own = state.sessions.find(s => s.role === 'reader' && s.scopeId === 'personal');
    await writerOperations(api, reader, state, own);
    await marked(api, reader, isolated, own);
    const restored = await api.rpc(owner, 'authGroups/addMember', membership);
    assert.ok(restored.memberIds.includes(reader.principal.userId));
    await isolated.reader.mux.closed(4002);
    await checkCommands(api, evidence, '3-restored', reader, group.id);
  }, ['reader']);
  await marked(api, users.outsider, continuing, outsider);
  await marked(api, owner, continuing, group);
  await checkVisibility(api, reader, 'reader', state, 'restored');
  await rejectReferenceQueries(api, reader, group.id);
  await watching(api, users, state, 'restored', async restored => {
    await checkFollow(restored.reader, state, 'restored');
    await writerOperations(api, reader, state, other);
    await rejectWrites(api, reader, group.id);
    const logout = await api.request('/api/auth/logout', reader, {});
    assert.ok(logout.ok);
    await restored.reader.mux.closed(1001);
    assert.equal((await api.request('/', reader)).status, 401);
    await rejectOperations(api, reader, other.id, { status: 401 });
  }, ['reader']);
}

async function checkBoundOperations(api, users, personal, group) {
  for (const session of [personal, group]) {
    const sessionId = session.id;
    for (const [method, args] of [
      ['skills/list', { request: { sessionId } }], ['messageFeedback/list', { request: { sessionId } }],
      ['goals/get', { agentId: sessionId }], ['agentPresets/composed', { agentId: sessionId }],
    ]) {
      for (const role of roles) {
        if (!visible(role, session)) {
          await denied(api, users[role], method, args, 'session-not-readable');
          continue;
        }
        const { status, headers, body } = await api.call(users[role], method, args);
        assert.ok(status === 200 && headers.get('cache-control') === 'private, no-store'
          && body.result?.ok === true, `${method}: ${role} authorized read`);
      }
    }
  }
  for (const [verb, undo, key] of [['pinSession', 'unpinSession', 'pinnedSessionIds'],
    ['archiveSession', 'unarchiveSession', 'archivedSessionIds']]) {
    const args = { request: { sessionId: group.id } };
    for (const name of [verb, undo]) {
      const method = `workspace/${name}`;
      for (const user of [users.reader, users.outsider, users.admin]) await denied(api, user, method, args, 'not-session-owner');
      const result = await api.rpc(users.owner, method, args);
      assert.ok(isDeepStrictEqual(result, { [key]: name === verb ? [group.id] : [] }), `${method}: isolated writer receipt`);
    }
  }
}

async function checkForks(api, users, state) {
  for (const child of state.sessions.filter(row => row.forkOf)) {
    const { forkOf, id } = child;
    for (const role of roles) {
      const user = users[role];
      const readable = visible(role, child);
      await checkImage(api, user, { id, image: forkOf.image }, readable);
      const args = { sessionId: id };
      if (readable) {
        assertFields(await api.rpc(user, 'sessionAccessRemote/sessionAccess', args), child, role);
        const { records } = await api.rpc(user, 'session/events', { request: { address: address(id) } });
        assert.ok(hasMessage(records, forkOf) && !records.some(({ event }) => event.type === 'assistant/message'),
          `${role}: fork must inherit exactly the cut, not the later assistant card`);
      } else await denied(api, user, 'sessionAccessRemote/sessionAccess', args, 'session-not-readable');
      if (role !== child.role) await denied(api, user, 'session/rename',
        { request: { sessionId: id, title: 'Denied' } }, 'not-session-owner');
    }
    await rename(api, users[child.role], id, child.title);
  }
}

async function forkImages(api, users, state, sources) {
  for (const source of sources) {
    const owner = users[source.role];
    const { records } = await api.rpc(owner, 'session/events', { request: { address: address(source.id) } });
    const cut = records.find(row => hasMessage([row], source));
    assert.ok(Number.isSafeInteger(cut?.event.seq), 'missing image fork boundary');
    const { sessionId: id } = await api.rpc(owner, 'session/fork', { request: { sessionId: source.id, atSeq: cut.event.seq } });
    assert.ok(typeof id === 'string' && id.trim() && !state.sessions.some(row => row.id === id), 'distinct fork ID');
    state.sessions.push({ id, role: source.role, scopeId: source.scopeId, title: title('Fork'), forkOf: source });
  }
  await checkForks(api, users, state);
}

export async function sessions(api, markers, settings, evidence) {
  const users = await signIn(api);
  const { owner, reader, admin, outsider } = users;
  const { personalIds, personalPaths } = await personalWorkspaces(api, users);
  await denied(api, owner, 'session/create', { request: {} }, 'workspace-required');
  await denied(api, reader, 'session/create', { request: { workspaceId: personalIds.owner } }, 'workspace-not-readable');
  const auditScopes = async ids => {
    const response = await api.request('/api/auth/session', admin);
    assert.ok(response.status === 200 && response.headers.get('cache-control') === 'private, no-store'
      && response.headers.get('x-dsh-audit-scopes') === createHash('sha256').update(JSON.stringify(ids)).digest('hex')
      && (await response.json()).authenticated === true, 'administrator audit scope digest');
  };
  await auditScopes([]);
  const groupName = title('Shared');
  const groupId = await createGroup(api, users, groupName);
  await auditScopes([groupId]);
  const seeds = JSON.parse(await readFile(join(api.root, 'image-seeds.json'), 'utf8'));
  const personal = { ...markers.personal, image: seeds[markers.personal.id], role: 'owner', scopeId: 'personal', title: title('Private') };
  const group = { ...markers.group, image: seeds[markers.group.id], role: 'owner', scopeId: groupId, title: title('Conversation') };
  const privateFor = role => ({ ...markers[role], role, scopeId: 'personal', title: title(role) });
  const ownReader = privateFor('reader');
  const ownAdmin = privateFor('admin');
  const ownOutsider = privateFor('outsider');
  const state = {
    personalIds, personalPaths, groupId, groupName, groupPath: join(api.root, 'work', 'shared-workspace'),
    workspaceTitle: title('Workspace'), removedTitle: title('While removed'),
    groupSessionId: group.id, groupTitle: group.title,
    sessions: [personal, group, ownReader, ownAdmin, ownOutsider],
  };
  const other = await watching(api, users, state, 'fresh', views =>
    liveCreates(api, users, state, views, personal, group, ownReader, ownAdmin, ownOutsider));
  await checkReferenceStep(api, owner, state, 'enabled');
  for (const session of [personal, ownReader, ownOutsider, ownAdmin]) {
    const foreign = session === personal ? ownReader : personal;
    for (const agentId of [session.id, group.id, foreign.id, randomUUID()]) {
      await rejectReferenceQueries(api, users[session.role], agentId);
    }
  }
  await rejectMalformedCommandTargets(api, owner, personal.id, group.id);
  await checkWebSettings(api, users, settings);
  for (const [method, fields] of mutationProbes()) {
    const owned = { request: { ...fields, sessionId: personal.id } };
    for (const args of [
      {}, { request: null }, { request: [] }, { request: fields },
      { request: { ...fields, sessionId: ' ' } },
      { request: { ...fields, sessionId: [personal.id] } },
      { request: { ...fields, sessionId: 42 } },
      { sessionId: personal.id }, { agentId: personal.id },
      { request: { ...fields, agentId: personal.id } },
      { args: owned }, { payload: owned },
      { result: { value: owned } }, { result: { value: owned.request } },
      { request: { ...fields, sessionId: randomUUID() } },
      { sessionId: personal.id, request: { ...fields, sessionId: ownReader.id } },
    ]) await denied(api, owner, method, args, 'not-session-owner');
  }
  for (const role of roles) {
    await rejectHostCapabilities(api, users[role], group.id, state.groupPath);
  }
  for (const session of [personal, ownReader, ownOutsider, ownAdmin]) {
    await rejectHostCapabilities(api, users[session.role], session.id, state.personalPaths[session.role]);
  }
  await protocol(api, outsider, guard(state, 'outsider'), ownOutsider.id);
  await events(api, users, state, markers);
  const staged = await writerOperations(api, owner, state, personal);
  assert.ok(staged.attachmentId !== personal.image.ref.attachmentId && staged.attachmentId !== group.image.ref.attachmentId,
    'staged image must be distinct from both journaled objects');
  await denied(api, owner, imageMethod, { request: { sessionId: personal.id, attachment: staged } });
  for (const session of [group, other, ownOutsider, ownAdmin]) {
    await writerOperations(api, users[session.role], state, session);
  }
  await blockedRoutes(api, [[owner, group.id], [admin, ownAdmin.id]], other.id);
  await rejectOperations(api, outsider, randomUUID());
  const groupRequest = { request: { workspaceId: state.groupWorkspaceId } };
  await denied(api, admin, 'session/create', groupRequest, 'workspace-read-only');
  await denied(api, outsider, 'session/create', groupRequest, 'workspace-not-readable');
  await rejectWrites(api, owner, other.id);
  for (const user of [reader, admin, outsider]) {
    await rejectWrites(api, user, personal.id);
    await rejectWrites(api, user, group.id);
  }
  await denied(api, reader, 'session/events', {
    sessionId: group.id, request: { address: address(personal.id) },
  }, 'session-not-readable');
  const childRequest = childSessionId => ({
    address: { kind: 'subagent', mode: 'unknown', parentSessionId: group.id, childSessionId },
  });
  await denied(api, reader, 'session/events', { request: childRequest(personal.id) }, 'session-not-readable');
  await gatewayError(api, reader, 'session/events', childRequest(other.id), 'subagent/unauthorized');
  const noTitle = await api.rpc(owner, 'session/search', { request: { query: group.title } });
  assert.equal(noTitle.items.length, 0, 'native search matched title-only content');
  api.diag('Native search: bounded below 20 results; hasMore precedes enterprise row filtering.');
  for (const role of roles) await checkVisibility(api, users[role], role, state, 'live');
  await rejectImageSubstitutions(api, users, state);
  await watching(api, users, state, 'live', async views => {
    for (const role of roles) await checkFollow(views[role], state, 'live');
    await membershipChanges(api, users, state, views, group, other, ownOutsider, evidence);
  });
  users.reader = await api.login(api.accounts.reader);
  await forkImages(api, users, state, [personal, group]);
  await checkBoundOperations(api, users, personal, group);
  await assert.rejects(stat(join(api.root, 'm11-policy-seen')), { code: 'ENOENT' });
  return state;
}

export async function defaultReferences(api, state) {
  const owner = await api.login(api.accounts.owner);
  await rename(api, owner, state.groupSessionId, state.groupTitle);
  await checkReferenceStep(api, owner, state, 'default');
  await rejectReferenceAccess(api, owner, state.groupSessionId);
}

export async function persisted(api, state, priorRef, evidence) {
  const users = await signIn(api);
  for (const role of roles) await checkVisibility(api, users[role], role, state, 'cold');
  await checkColdSettings(api, users.owner, priorRef);
  await rejectPluginAccess(api, users.owner);
  await rejectReferenceAccess(api, users.owner, state.groupSessionId);
  await rejectImageSubstitutions(api, users, state);
  // Check the cold roster and the mixed library before activating either fork.
  await rename(api, users.owner, state.groupSessionId, state.groupTitle);
  for (const role of roles) await checkCommands(api, evidence, `5-${role}`, users[role], state.groupSessionId);
  const rows = await api.rpc(users.reader, 'sessionAccessRemote/library');
  const shared = state.sessions.filter(session => session.scopeId === state.groupId);
  const library = exactRows(rows, shared, 'mixed live and cold library');
  assert.ok(library.get(state.groupSessionId).title === state.groupTitle, 'reader sees live title');
  await watching(api, users, state, 'cold', async views => {
    for (const role of roles) await checkFollow(views[role], state, 'cold');
  });
  await checkForks(api, users, state);
  const group = state.sessions.find(session => session.id === state.groupSessionId);
  await readExports(api, users.owner, state, group);
  await rejectExports(api, users.reader, group.id);
}
