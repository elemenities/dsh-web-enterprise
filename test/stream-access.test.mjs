import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Context } from '@deepseek-ai/cordis';
import { LocalAuthService } from '../lib/host/auth-local.js';
import { AuthService } from '../lib/core/auth.js';
import { MuxConnection } from '../lib/host/enterprise-mux.js';
import { createStreamAuthority } from '../lib/host/stream-authority.js';
import { EventDeliveries } from '../lib/host/stream-events.js';
import { StreamPublication } from '../lib/host/stream-publication.js';
import './stream-policy.mjs';

const tick = () => new Promise(setImmediate);
const request = sessionId => ({ request: { address: { kind: 'session', sessionId }, activate: true } });
const snapshot = id => ({ type: 'snapshot', header: { id }, cursor: -1, records: [], hasMore: false,
	projections: { asOfSeq: -1, values: {} } });
const ready = clientId => ({ type: 'ready', clientId, host: { home: '/home' } });
const waterfall = { type: 'waterfall', event: 'approval/request', agentId: 'shared', eventId: 'event', request: { reason: 'restricted' } };
const cancellation = { type: 'cancel', eventId: waterfall.eventId };
const fence = { type: 'emit', event: 'commands/change', args: [] };

class Socket extends EventEmitter {
	readyState = 1;
	frames = [];
	writes = [];
	send(text, done) { this.frames.push(JSON.parse(text)); this.writes.push(done); }
	close(code) { this.code = code; this.readyState = 3; }
	terminate() { this.close(1006); }
	post(type, streamId, fields) { this.emit('message', JSON.stringify({ type, streamId, ...fields }), false); }
	open(id, endpoint, args = {}) { this.post('open', id, { endpoint, payload: { args } }); }
}

function source() {
	const queued = [];
	return {
		[Symbol.asyncIterator]() { return this; },
		next() {
			if (queued.length) return queued.shift();
			this.read = Promise.withResolvers();
			return this.read.promise;
		},
		async push(value) {
			const item = { value, done: false };
			if (this.read) {
				this.read.resolve(item);
				this.read = undefined;
			} else queued.push(item);
			await tick();
		},
		return() { this.returned = true; this.read?.resolve({ done: true }); return { done: true }; },
	};
}

async function fixture(t) {
	const ctx = new Context();
	const account = { userId: 'writer', roles: ['member'], permissions: [] };
	const controller = new AbortController();
	const peer = { signal: controller.signal, principal: account };
	const grants = new Set(['shared']);
	const state = { user: account, groups: [{ scopeId: 'team' }], grants, controller };
	const auth = new AuthService(ctx);
	auth.streamPrincipalReader = () => () => state.user;
	const access = {
		workspaceScopes: () => state.groups,
		prepareWorkspaceList: async () => {},
		filterWorkspaces: (_, ids) => ids.filter(id => id === 'work').map(workspaceId => ({ workspaceId })),
		visibleWorkspace: (_, id) => id === 'work',
		canRead: (_, id) => grants.has(id), canWrite: (p, id) => p.userId === 'writer' && grants.has(id),
		shareView: id => grants.has(id) ? {} : undefined,
	};
	const opened = [];
	const gateway = { wireStream: { open(endpoint, payload, uplink, admitted, signal) {
		const stream = source();
		opened.push({ endpoint, payload, admitted, signal, stream });
		return state.opening?.promise ?? stream;
	} } };
	const sessions = new Map();
	const row = { id: 'work', path: '/work', title: 'Team', createdAt: 'a', updatedAt: 'b', sessionIds: [] };
	const registry = { list: () => [row], get: () => row, archivedSessionIds: [], pinnedSessionIds: [] };
	const projections = { getProjections: () => ({ asOfSeq: 3, values: { title: 'committed', extension: 'hidden' } }) };
	ctx.provide('connection', {});
	const release = ctx.provide('authDirectory', {});
	ctx.provide('sessionAccess', access);
	ctx.provide('typertGateway', gateway);
	ctx.provide('sessions', sessions);
	ctx.provide('workspaceRegistry', registry);
	ctx.provide('sessionProjections', projections);
	const connections = new Map(), tasks = new Set();
	let authority, events, publication;
	const fiber = ctx.plugin(scope => {
		authority = createStreamAuthority(scope, (binding, code) => connections.get(binding).close(code));
		events = new EventDeliveries(scope);
		publication = new StreamPublication(scope, connections);
	});
	await fiber;
	await tick();
	function connect() {
		const ws = new Socket();
		const binding = authority.bind('cookie', peer);
		assert.ok(binding);
		const connection = new MuxConnection(ctx, ws, peer, binding, events, publication, tasks, () => connections.delete(binding));
		connections.set(binding, connection);
		return { ws, connection };
	}
	t.after(async () => {
		for (const connection of connections.values()) connection.close();
		authority.close();
		await Promise.all(tasks);
		await fiber.dispose();
	});
	return { ...connect(), connect, auth, authority, events, ctx, peer, opened, state, release, row, sessions };
}

test('outbound activity cannot renew idle login or preserve stale roles', t => {
	t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
	const auth = new LocalAuthService(new Context(), { sessionIdleSeconds: 60 });
	const hash = createHash('sha256').update('cookie').digest('hex');
	const record = { userId: 'u', lastSeenAt: new Date().toISOString(), expiresAt: new Date(300_000).toISOString() };
	auth.seeded = true;
	auth.authSessions = new Map([[hash, record]]);
	auth.users = new Map([['u', { roles: ['member'] }]]);
	auth.roles = new Map([['member', { permissions: ['initial'] }]]);
	const read = auth.streamPrincipalReader('cookie');
	assert.deepEqual(read().permissions, ['initial']);
	auth.roles.clear();
	t.mock.timers.tick(59_000);
	assert.deepEqual(read().permissions, []);
	t.mock.timers.tick(1_001);
	assert.equal(read(), undefined);
	assert.equal(auth.lastActivity.has(hash), false);
});

test('unauthorized source never opens; two active streams share the admitted Peer and cancel independently', async t => {
	const { ws, opened, state, peer } = await fixture(t);
	ws.open('hidden', 'session/follow', request('private'));
	ws.open('a', 'session/follow', request('shared'));
	ws.open('b', 'session/follow', request('shared'));
	await tick();
	assert.deepEqual(opened.map(o => o.endpoint), ['session/follow', 'session/follow']);
	assert.ok(opened.every(o => o.admitted === peer));
	assert.equal(ws.frames[0].error.code, 'remote-access/denied');
	ws.post('cancel', 'a');
	await tick();
	assert.ok(opened[0].signal.aborted && opened[0].stream.returned);
	assert.equal(opened[1].signal.aborted, false);
	state.grants.clear();
	await opened[1].stream.push(snapshot('shared'));
	assert.equal(ws.frames[1].error.code, 'remote-access/denied');
	assert.ok(!JSON.stringify(ws.frames).includes('shared'));
});

test('plugin and reference RPCs cannot open streams and manager events stay private without stopping $events', async t => {
	const { ws, opened } = await fixture(t);
	ws.open('manager', 'pluginManager/listBundles');
	ws.open('card', 'actionCards/act');
	ws.open('sessions', 'sessionReferenceResolver/candidates', { agentId: 'shared', query: '' });
	ws.open('files', 'fileReferences/list', { agentId: 'shared', query: '' });
	ws.open('events', '$events');
	await tick();
	assert.deepEqual(opened.map(o => o.endpoint), ['$events']);
	const error = { code: 'remote-access/denied', message: 'Stream access denied.',
		details: { action: 'stream/open', reason: 'no-allow' } };
	for (const streamId of ['manager', 'card', 'sessions', 'files']) {
		assert.deepEqual(ws.frames.find(f => f.streamId === streamId), { type: 'error', streamId, error });
	}

	const { stream } = opened[0];
	await stream.push(ready('m10'));
	for (const event of ['plugin-manager/changed', 'plugin-manager/install-log', 'plugin-manager/install-state', 'plugin-manager/update-state']) {
		await stream.push({ type: 'emit', event, args: [{ marker: event }] });
	}
	const change = { type: 'emit', event: 'commands/change', args: [] };
	await stream.push(change);
	assert.equal(ws.frames.length, 6);
	assert.deepEqual(ws.frames.filter(f => f.streamId === 'events'), [
		{ type: 'item', streamId: 'events', value: ready('m10') },
		{ type: 'item', streamId: 'events', value: change },
	]);
	assert.equal(ws.readyState, 1);
});

test('late open returns its iterator without touching a reused stream ID', async t => {
	const { ws, opened, state } = await fixture(t);
	const pending = state.opening = Promise.withResolvers();
	ws.open('id', 'session/control');
	ws.post('cancel', 'id');
	state.opening = undefined;
	ws.open('id', 'remoteAccess/follow');
	pending.resolve(opened[0].stream);
	await tick();
	assert.ok(opened[0].stream.returned && opened[0].signal.aborted);
	await opened[1].stream.push({ type: 'baseline', owner: true });
	opened[1].stream.read.resolve({ done: true });
	await tick();
	assert.deepEqual(ws.frames.map(f => f.type), ['item', 'end']);
});

for (const cause of ['membership', 'user', 'expiry', 'peer', 'provider', 'write']) {
	test(`${cause} loss before drain suppresses an already pulled journal`, async t => {
		const { ws, opened, state, ctx, release, connection, authority } = await fixture(t);
		ws.open('live', 'session/follow', request('shared'));
		ws.open('blocked', 'session/follow', request('shared'));
		await tick();
		const large = snapshot('shared');
		large.projections.values.title = 'x'.repeat(1_048_576);
		await opened[0].stream.push(large);
		await opened[1].stream.push(snapshot('shared'));
		assert.equal(ws.frames.length, 1);
		switch (cause) {
			case 'membership': state.groups = []; ctx.emit('domain/changed', { domain: 'auth', table: 'groups' }); break;
			case 'user': state.user = undefined; ctx.emit('domain/changed', { domain: 'auth', table: 'users', key: 'writer' }); break;
			case 'expiry': state.user = undefined; connection.heartbeat(); break;
			case 'peer': state.controller.abort(); break;
			case 'provider':
				await release();
				assert.equal(authority.ready(), false);
				ctx.provide('authDirectory', {});
				await tick();
				assert.ok(authority.ready());
				break;
		}
		ws.writes[0](cause === 'write' ? new Error('network') : undefined);
		await tick();
		assert.equal(ws.code, cause === 'membership' ? 4003 : cause === 'write' ? 1006 : 1001);
		assert.ok(opened.every(o => o.signal.aborted && o.stream.returned));
		assert.equal(ws.frames.length, 1);
	});
}

test('commit wakes idle subscriptions; stale native frames cannot undo the published cut', async t => {
	const { ws, opened, ctx, row, sessions, state } = await fixture(t);
	ws.open('w', 'workspace/follow');
	ws.open('c', 'session/control');
	ws.open('e', '$events');
	await tick();
	const byId = id => opened.find(o => o.endpoint === id).stream;
	const workspace = byId('workspace/follow'), control = byId('session/control'), events = byId('$events');
	await workspace.push({ type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } });
	await control.push({ type: 'baseline', value: { projections: {} } });
	await events.push(ready('generation'));
	const summary = { sessionId: 'new', updatedAt: 1, agentAvailable: true, running: false, blank: true };
	sessions.set('new', {});
	row.sessionIds.push('new');
	ctx.emit('api-session/added', summary);
	await events.push({ type: 'emit', event: 'api-session/added', args: [summary] });
	assert.equal(ws.frames.length, 3);
	state.grants.add('new');
	ctx.emit('domain/changed', { domain: 'session_access', table: 'session_owners', operation: 'put', key: 'new' });
	await tick();
	assert.deepEqual(ws.frames.filter(f => f.streamId === 'e').at(-1).value.args, [summary]);
	assert.deepEqual(ws.frames.filter(f => f.streamId === 'w').at(-1).value.value.items[0].sessionIds, ['new']);
	await control.push({ type: 'projection', sessionId: 'new', seq: 2, changes: [{ key: 'title', val: 'stale' }] });
	assert.deepEqual(ws.frames.filter(f => f.streamId === 'c').at(-1).value,
		{ type: 'projection', sessionId: 'new', seq: 3, changes: [{ key: 'title', val: 'committed' }] });
	await workspace.push({ type: 'upsert', workspace: { workspaceId: 'work', sessionIds: [] } });
	assert.deepEqual(ws.frames.at(-1).value.workspace.sessionIds, ['new']);
	ctx.emit('domain/changed', { domain: 'session_access', table: 'session_owners', operation: 'deleted', key: 'new' });
	assert.equal(ws.code, 4003);
});

test('source errors reveal no details and denied business uplink does not stop a sibling', async t => {
	const { ws, opened } = await fixture(t);
	ws.open('control', 'session/control');
	ws.open('follow', 'session/follow', request('shared'));
	ws.open('sibling', 'remoteAccess/follow');
	await tick();
	opened[0].stream.read.reject(new Error('internal: secret request path'));
	ws.post('item', 'follow', { value: 'offending text' });
	await opened[2].stream.push({ type: 'baseline', owner: true });
	assert.deepEqual(ws.frames.find(f => f.streamId === 'control').error, {
		code: 'gateway/service-unavailable', message: 'Stream unavailable.', details: {},
	});
	assert.equal(ws.frames.find(f => f.streamId === 'follow').error.code, 'remote-access/denied');
	assert.equal(ws.frames.find(f => f.streamId === 'sibling').value.owner, true);
	assert.equal(ws.code, undefined);
});

test('closing one tab invalidates just its reply; a losing tab receives cancellation but cannot race settlement', async t => {
	const { ws, opened, auth, peer, events, connect } = await fixture(t);
	auth.registerEventAnswerPolicy(() => undefined);
	const tabs = [ws, connect().ws, connect().ws];
	for (const tab of tabs) tab.open('events', '$events');
	await tick();
	for (const [i, { stream }] of opened.entries()) {
		await stream.push(ready(String(i)));
		await stream.push(waterfall);
	}
	let calls = 0;
	const answer = clientId => events.answer({ clientId, eventId: 'event', outcome: { kind: 'result' } }, peer,
		{ handler() { calls++; return { ok: true }; } }, peer.signal);
	tabs[0].post('cancel', 'events');
	assert.equal((await answer('0')).error.code, 'remote-access/denied');
	const replies = await Promise.all([answer('1'), answer('2')]);
	assert.equal(calls, 1);
	assert.equal(replies.filter(r => r.ok).length, 1);
	const losing = replies[0].ok ? 2 : 1;
	const source = opened[losing].stream;
	assert.equal((await answer(String(losing))).error.code, 'remote-access/denied');
	await source.push(cancellation);
	await source.push(cancellation);
	await source.push(fence);
	assert.deepEqual(tabs[losing].frames.map(frame => frame.value), [ready(String(losing)), waterfall, cancellation, fence]);
	assert.equal((await answer(String(losing))).error.code, 'remote-access/denied');
	assert.equal(calls, 1);
});

for (const outcome of [{ kind: 'result', value: 'allowed-once' }, { kind: 'rejected', error: { message: 'no' } }, { kind: 'next' }]) {
	test(`${outcome.kind} while a sibling waterfall is blocked by network backpressure`, async t => {
		const { ws, opened, auth, peer, events, connect } = await fixture(t);
		auth.registerEventAnswerPolicy(() => undefined);
		const other = connect().ws;
		ws.open('events', '$events');
		other.open('events', '$events');
		other.open('journal', 'session/follow', request('shared'));
		await tick();
		const [{ stream: writer }, { stream: blocked }, { stream: journal }] = opened;
		await writer.push(ready('writer'));
		// Exercise both an already pulled waterfall and one queued behind ready.
		const pulled = outcome.kind === 'result';
		if (pulled) await blocked.push(ready('blocked'));
		const large = snapshot('shared');
		large.projections.values.title = 'x'.repeat(1_048_576);
		await journal.push(large);
		if (!pulled) await blocked.push(ready('blocked'));
		await blocked.push(waterfall);
		await writer.push(waterfall);
		const visible = () => other.frames.filter(frame => frame.streamId === 'events').map(frame => frame.value);
		assert.deepEqual(visible(), pulled ? [ready('blocked')] : []);

		const calls = [];
		const answer = clientId => events.answer({ clientId, eventId: waterfall.eventId, outcome }, peer,
			{ handler(_, { args }) { calls.push(args.clientId); return { ok: true }; } }, AbortSignal.timeout(1000));
		assert.ok((await answer('writer')).ok);
		assert.equal((await answer('writer')).error.code, 'remote-access/denied');
		assert.deepEqual(calls, ['writer']);
		other.writes[pulled ? 1 : 0]();
		await tick();
		if (outcome.kind === 'next') {
			await blocked.push(fence);
			assert.deepEqual(visible(), [ready('blocked'), waterfall, fence]);
			assert.ok((await answer('blocked')).ok);
			assert.deepEqual(calls, ['writer', 'blocked']);
		} else {
			assert.equal((await answer('blocked')).error.code, 'remote-access/denied');
			await blocked.push(cancellation);
			await blocked.push(fence);
			assert.deepEqual(visible(), [ready('blocked'), fence]);
			assert.deepEqual(calls, ['writer']);
		}
	});
}

test('an opening replacement cannot replay a terminal frame even if forwarding fails', async t => {
	const { ws, opened, auth, peer, events, connect } = await fixture(t);
	auth.registerEventAnswerPolicy(() => undefined);
	const other = connect().ws;
	ws.open('events', '$events');
	other.open('events', '$events');
	await tick();
	await opened[0].stream.push(ready('writer'));
	await opened[1].stream.push(ready('old'));
	await opened[0].stream.push(waterfall);
	await opened[1].stream.push(waterfall);
	other.post('cancel', 'events');
	other.open('events', '$events');
	await tick();
	const replacement = opened[2].stream;
	const forwarded = Promise.withResolvers();
	const calls = [];
	const answer = clientId => events.answer({ clientId, eventId: waterfall.eventId, outcome: { kind: 'result' } }, peer,
		{ handler(_, { args }) { calls.push(args.clientId); return forwarded.promise; } }, peer.signal);
	const pending = answer('writer');
	await tick();
	assert.deepEqual(calls, ['writer']);
	// The native generation was opening at settlement. Its replay can arrive
	// before the interceptor's promise resolves, but cannot acquire a grant.
	await replacement.push(ready('new'));
	await replacement.push(waterfall);
	await replacement.push(cancellation);
	await replacement.push(fence);
	assert.deepEqual(other.frames.map(frame => frame.value), [ready('old'), waterfall, ready('new'), fence]);
	forwarded.resolve({ ok: false });
	assert.equal((await pending).error.code, 'gateway/service-unavailable');
	assert.equal(ws.code, 1011);
	assert.equal((await answer('new')).error.code, 'remote-access/denied');
	assert.deepEqual(calls, ['writer']);

	// A distinct native object with the same ID is not the settled event.
	const later = { ...waterfall, request: { reason: 'unrelated' } };
	await replacement.push(later);
	assert.deepEqual(other.frames.at(-1).value, later);
	assert.ok((await events.answer({ clientId: 'new', eventId: later.eventId, outcome: { kind: 'result' } }, peer,
		{ handler() { return { ok: true }; } }, peer.signal)).ok);
});

test('delegation waits for a generation that expires during participant validation', async t => {
	const { ws, opened, auth, peer, events, connect } = await fixture(t);
	auth.registerEventAnswerPolicy(() => undefined);
	const other = connect();
	ws.open('events', '$events');
	other.ws.open('events', '$events');
	await tick();
	await opened[0].stream.push(ready('writer'));
	await opened[1].stream.push(ready('expiring'));
	await opened[0].stream.push(waterfall);
	const released = Promise.withResolvers();
	const returning = Promise.withResolvers();
	opened[1].stream.return = () => { returning.resolve(); return released.promise; };
	other.connection.binding.read = () => undefined;
	let calls = 0;
	const response = events.answer({ clientId: 'writer', eventId: 'event', outcome: { kind: 'next' } }, peer,
		{ handler() { calls++; return { ok: true }; } }, peer.signal);
	await returning.promise;
	const early = calls;
	released.resolve({ done: true });
	assert.ok((await response).ok);
	assert.equal(early, 0);
	assert.equal(calls, 1);
	assert.equal(other.ws.code, 1001);
});

test('a policy swap during answer validation never settles the pending interaction', async t => {
	const { ws, opened, auth, peer, events } = await fixture(t);
	ws.open('events', '$events');
	await tick();
	await opened[0].stream.push(ready('generation'));
	await opened[0].stream.push(waterfall);
	const pending = Promise.withResolvers();
	const drop = auth.registerEventAnswerPolicy(() => pending.promise);
	let calls = 0;
	const answer = () => events.answer({ clientId: 'generation', eventId: 'event', outcome: { kind: 'next' } }, peer,
		{ handler() { calls++; return { ok: true }; } }, peer.signal);
	const deciding = answer();
	drop();
	auth.registerEventAnswerPolicy(() => undefined);
	pending.resolve();
	assert.equal((await deciding).ok, false);
	assert.equal(calls, 0);
	assert.ok((await answer()).ok);
	assert.equal((await answer()).error.code, 'remote-access/denied');
	assert.equal(calls, 1);
});
