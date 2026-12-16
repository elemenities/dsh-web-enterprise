// Run explicitly from the isolated runtime/check tree, never against a user profile.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { addAbortSignal } from 'node:stream';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import WebSocket from 'ws';
import { chromium } from 'playwright';
import { defaultReferences, sessions, persisted } from './rc1-sessions.mjs';
import { triggers } from './rc1-events.mjs';
import {
	rejectDeployment, rejectHostCapabilities, rejectOperations, rejectPluginAccess, rejectReferenceAccess, rejectSettingsAtAdmission,
} from './rc1-fetch.mjs';
import { browser } from './rc1-browser.mjs';
import { validatePack, validateReceipt } from './rc1-release-gate.mjs';
import { directCases, validateDirectCases } from './rc1-direct-cases.mjs';
import { directSignal } from './rc1-direct-registry.mjs';
import {
	authError, checkGuest, checkInvalidated, checkLogout, checkSession, checkShell, checkSignedIn, checkTrustedHost, checkUnavailable, readLogin,
} from './rc1-direct.mjs';
import { browserMinimums, roleCases, unaryCases } from './rc1-unary-cases.mjs';
import { createRoleEvidence, unarySignal, usersOutcome, validateCases } from './rc1-unary.mjs';

const casesById = validateCases(unaryCases, roleCases, browserMinimums);
validateDirectCases(directCases);

const { ROOT: root, PLUGIN: plugin, CLI: cli, DSH_HOME: home } = process.env;
const cwd = join(root, 'work');
const profile = join(home, 'profiles/web');
const password = () => randomBytes(24).toString('hex');
const accounts = Object.fromEntries(['admin', 'owner', 'reader', 'outsider'].map(username =>
	[username, { username, displayName: `M3 ${username}`, password: password() }]));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function install(diag) {
	assert.ok(root.startsWith('/') && resolve(root) !== '/' && plugin === join(root, 'runtime/check') && plugin === process.cwd());
	for (const [name, dir] of Object.entries({
		HOME: 'home', DSH_HOME: 'dsh', DSH_AGENTS_HOME: 'agents', TMPDIR: 'tmp',
		PNPM_HOME: 'pnpm', PLAYWRIGHT_BROWSERS_PATH: 'browsers', npm_config_cache: 'cache/npm',
		XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state',
	})) {
		assert.equal(process.env[name], join(root, dir));
	}
	assert.deepEqual(readdirSync(home), [], 'refusing an existing profile');
	const modules = join(root, 'runtime/node_modules');
	assert.equal(cli, join(modules, '@deepseek-ai/dsh/lib/bin.js'));
	assert.equal(process.execPath, join(root, `node/node_modules/node-${process.platform}-${process.arch}/bin/node`));
	assert.equal(process.env.PATH.split(':')[0], join(modules, '.bin'));
	for (const [name, version] of Object.entries({ ws: '8.21.3', playwright: '1.56.1' })) {
		const path = fileURLToPath(import.meta.resolve(`${name}/package.json`));
		assert.equal(path, join(modules, name, 'package.json'));
		assert.equal(JSON.parse(readFileSync(path)).version, version);
	}
	const run = (file, ...args) => execFileSync(file, args, { cwd, encoding: 'utf8', timeout: 60000 }).trim();
	assert.equal(process.version, 'v26.13.1');
	assert.equal(run(process.execPath, cli, '--version'), '0.3.0-rc.1');
	assert.equal(run(join(modules, '.bin/pnpm'), '--version'), '11.28.5');
	const packages = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', cwd],
		{ cwd: plugin, encoding: 'utf8', timeout: 60000 }));
	assert.equal(packages.length, 1);
	const [pack] = packages;
	const sources = ['lib', 'src'].flatMap(dir => readdirSync(join(plugin, dir), { recursive: true, withFileTypes: true })
		.filter(entry => entry.isFile()).map(entry => relative(plugin, join(entry.parentPath, entry.name))));
	validatePack(pack, sources);
	run(process.execPath, cli, 'plugin', '--profile', 'web', 'add', `file:${join(cwd, pack.filename)}`);
	const manifest = JSON.parse(readFileSync(join(profile, 'package.json')));
	assert.deepEqual(manifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pack.name]);
	const installed = {
		integrity: pack.integrity,
		runtime: digest(join(root, 'runtime/package-lock.json')),
		profile: digest(join(profile, 'pnpm-lock.yaml')),
	};
	diag(`plugin ${installed.integrity}; lock SHA256 runtime ${installed.runtime}, profile ${installed.profile}`);
	return installed;
}

async function boot(diag, exercise, patch, { waitForImages = false, settings, unary = false, direct = false, trustedHost, markers = [] } = {}) {
	const args = [cli, '--profile', 'web'];
	if (patch) {
		const path = join(cwd, 'overlay.json');
		writeFileSync(path, JSON.stringify(patch));
		args.push('--patch', path);
	}
	// The launcher stops parsing its own flags at the first web app option.
	if (trustedHost) args.push('--trusted-host', trustedHost);
	const child = spawn(process.execPath, [...args, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
		cwd, stdio: ['ignore', 'pipe', 'pipe'],
		env: {
			...process.env, DSH_BOOTSTRAP_ADMIN_PASSWORD: accounts.admin.password,
			...(settings && { [settings.present]: settings.marker }),
		},
	});
	const ready = Promise.withResolvers();
	let webOrigin;
	let imagesReady = !waitForImages;
	let settingsReady = !settings;
	let waiting = unary;
	let waitingDirect = direct;
	let failure;
	const fail = message => {
		failure ??= new Error(message);
		ready.reject(failure);
	};
	const sensitive = [...Object.values(accounts).map(account => account.password), ...markers];
	if (settings) sensitive.push(settings.token, settings.marker);
	for (const input of [child.stdout, child.stderr]) {
		createInterface({ input }).on('line', raw => {
			const line = stripVTControlCharacters(raw);
			if (sensitive.some(marker => line.includes(marker))) return fail('synthetic private marker in Host output');
			if (/(enterprise|auth-local|session-access).*(failed|pending|inactive|did not activate)/i.test(line)) fail('enterprise activation failed');
			if (line === 'rc1: image seeds failed') return fail('image fixture setup failed');
			if (line === 'rc1: settings fixture failed') return fail('settings fixture setup failed');
			let unaryReady, directReady;
			try {
				unaryReady = unarySignal(line, input === child.stdout, waiting, casesById);
				directReady = directSignal(line, input === child.stdout, waitingDirect);
			} catch (error) {
				return fail(error.message);
			}
			if (unaryReady) {
				waiting = false;
			} else if (directReady) {
				waitingDirect = false;
			} else if (line === 'rc1: settings fixture ready') {
				if (input !== child.stdout || settingsReady) return fail('unexpected settings readiness signal');
				settingsReady = true;
			} else if (line === 'rc1: image seeds ready') {
				if (input !== child.stdout || imagesReady) return fail('unexpected image readiness signal');
				imagesReady = true;
			} else if (/^dsh web: /.test(line)) {
				if (input !== child.stdout || webOrigin || !/^dsh web: http:\/\/127\.0\.0\.1:\d+\/login$/.test(line)) return fail('invalid or duplicate web entry');
				webOrigin = new URL(line.slice(9)).origin;
			} else return;
			if (webOrigin && imagesReady && settingsReady && !waiting && !waitingDirect) ready.resolve(webOrigin);
		});
	}
	let stopping = false;
	const closed = once(child, 'close');
	child.on('exit', () => { if (!stopping) fail('early server exit'); });
	const timeout = setTimeout(() => fail('startup timeout'), 60000);
	try {
		const origin = await ready.promise;
		clearTimeout(timeout);
		await exercise(client(origin, diag));
	} finally {
		clearTimeout(timeout);
		stopping = true;
		child.kill('SIGTERM');
		const force = setTimeout(() => child.kill('SIGKILL'), 10000);
		try {
			const [code] = await closed;
			if (failure) throw failure;
			assert.equal(code, 0, 'unclean server shutdown');
		} finally { clearTimeout(force); }
	}
}

function client(origin, diag) {
	function request(path, user, body, headers = {}, method = body === undefined ? 'GET' : 'POST') {
		return fetch(origin + path, {
			method, redirect: 'manual', signal: AbortSignal.timeout(10000),
			headers: { origin, ...(user && { cookie: user.cookie }), ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
			body: body instanceof Uint8Array ? body : JSON.stringify(body),
		});
	}
	async function login({ username, password }) {
		const res = await request('/api/auth/login', null, { username, password })
			.catch(() => { throw new Error('direct-login'); });
		return readLogin(res, username, diag);
	}
	async function call(user, method, args = {}) {
		const rpcId = randomUUID();
		const res = await request(`/api/${method}`, user, { type: 'client-request', rpcId, method, payload: { args } });
		const body = await res.json().catch(() => { throw new Error(`${method}: invalid response JSON`); });
		if (res.ok) {
			assert.ok(body.type === 'server-response' && body.rpcId === rpcId, `${method}: invalid RPC envelope`);
		}
		return { status: res.status, headers: res.headers, body };
	}
	async function rpc(user, method, args) {
		const { status, body } = await call(user, method, args);
		assert.equal(status, 200, `${method}: ${body.code}`);
		assert.ok(body.result.ok, `${method}: ${body.result.error?.code}`);
		return body.result.value;
	}
	function socket(user, source = origin, query = '') {
		return new WebSocket(`${origin.replace('http:', 'ws:')}/api/remote.mux${query}`, {
			origin: source, headers: user ? { cookie: user.cookie } : {}, handshakeTimeout: 5000,
		});
	}
	async function stream(user, endpoint, args, inspect) {
		const ws = socket(user);
		const signal = AbortSignal.timeout(8000);
		try {
			await once(ws, 'open', { signal });
			const first = once(ws, 'message', { signal });
			ws.send(JSON.stringify({ type: 'open', streamId: 'm3', endpoint, payload: { args } }));
			const frame = JSON.parse((await first)[0]);
			assert.equal(frame.streamId, 'm3');
			if (frame.type === 'error') throw Object.assign(new Error(`${endpoint}: ${frame.error.code}`), { code: frame.error.code });
			assert.equal(frame.type, 'item', `${endpoint}: ${frame.error?.code ?? frame.type}`);
			return await inspect(frame.value, ws);
		} finally { ws.close(); }
	}
	return { origin, root, accounts, login, request, rpc, call, diag, socket, stream,
		follow: (user, endpoint, args = {}) => stream(user, endpoint, args, value => value) };
}

async function deniedSocket(ws, status) {
	const messages = { 401: 'unauthorized', 403: 'forbidden', 503: 'service unavailable' };
	let response;
	try {
		const signal = AbortSignal.timeout(6000);
		[, response] = await once(ws, 'unexpected-response', { signal });
		const { headers } = response;
		assert.ok(response.statusCode === status && headers['cache-control'] === 'no-store'
			&& headers['content-type']?.split(';')[0] === 'text/plain' && headers.connection === 'close'
			&& headers.location === undefined && headers['set-cookie'] === undefined
			&& await text(addAbortSignal(signal, response)) === messages[status]);
	} catch {
		response?.destroy();
		throw new Error('direct-mux-refusal');
	}
}

async function rejectAtAdmission(api, user, admission) {
	const sessionId = randomUUID();
	await rejectOperations(api, user, sessionId, admission);
	await rejectHostCapabilities(api, user, sessionId, api.root, admission);
	await rejectSettingsAtAdmission(api, user, admission);
	await rejectPluginAccess(api, user, { admission });
	await rejectDeployment(api, user, admission);
	await rejectReferenceAccess(api, user, sessionId, '', admission);
}

async function checkRetiredCallbacks(api, user) {
	const marker = randomUUID();
	for (const path of ['/oauth/callback', '/mcp/oauth/callback', '/mcp/oauth/callback/', `/mcp/oauth/callback/${randomBytes(32).toString('hex')}`]) {
		for (const method of ['GET', 'HEAD', 'POST']) {
			const headers = method === 'GET' ? { origin: 'https://untrusted.invalid', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } : {};
			const response = await api.request(`${path}?state=${marker}&code=${marker}`, user, undefined, headers, method);
			assert.equal(response.status, 403, 'retired callback reached a handler');
			assert.equal(response.headers.get('cache-control'), 'private, no-store');
			assert.ok(!response.headers.has('location') && !response.headers.has('set-cookie'));
			assert.equal((await response.bytes()).length, 0);
		}
	}
}

async function admission(api, evidence) {
	const { login, rpc, call, socket, stream } = api;
	const revoked = user => rejectAtAdmission(api, user, { status: 401 });
	await checkGuest(api, password());
	await checkRetiredCallbacks(api);
	await revoked();
	const foreign = 'https://untrusted.invalid';
	const admin = await login(accounts.admin);
	await rejectAtAdmission(api, admin, { status: 403, origin: foreign });
	const scripts = await checkSignedIn(api, admin);
	await checkRetiredCallbacks(api, admin);
	for (const account of [accounts.owner, accounts.reader]) {
		await rpc(admin, 'authAdmin/createUser', { ...account, roles: ['member'] });
	}
	const contenders = [accounts.outsider, { ...accounts.outsider, password: password() }];
	const results = await Promise.all(contenders.map(account => call(admin, 'authAdmin/createUser', { ...account, roles: ['member'] })));
	const winner = results.findIndex(({ status, body }) => status === 200 && body.result?.ok === true);
	assert.ok(winner >= 0, 'missing create winner');
	const loser = results[1 - winner];
	assert.ok(loser.status === 200 && loser.body.result?.ok === false
		&& loser.body.result.error?.code === 'gateway/internal' && loser.body.result.error.message.startsWith('[username-exists]'));
	accounts.outsider = contenders[winner];
	const matches = (await rpc(admin, 'authAdmin/users')).filter(row => row.username === accounts.outsider.username);
	assert.ok(matches.length === 1 && matches[0].userId === results[winner].body.result.value.userId);
	await authError(api.request('/api/auth/login', null, contenders[1 - winner]), 401, 'invalid-credentials');
	await checkSession(api, await login(accounts.outsider), true);
	const member = await login(accounts.reader);
	for (const [key, user] of [['1-admin', admin], ['1-reader', member]]) {
		const response = await call(user, 'authAdmin/users', {});
		evidence.record(key, usersOutcome(response, member.principal.userId, accounts.reader.username));
	}
	await deniedSocket(socket(), 401);
	await deniedSocket(socket(admin, foreign), 403);
	await stream(admin, '$events', {}, async (value, ws) => {
		assert.ok(value.type === 'ready' && value.clientId);
		const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
		await checkLogout(api, admin);
		assert.equal((await closed)[0], 1001);
	});
	await checkLogout(api, undefined);
	await checkInvalidated(api, admin, scripts);
	await checkRetiredCallbacks(api, admin);
	await deniedSocket(socket(admin), 401);
	await revoked(admin);
	const fresh = await login(accounts.admin);
	await stream(fresh, '$events', {}, value => assert.equal(value.type, 'ready'));
	const update = disabled => rpc(fresh, 'authAdmin/updateUser', { userId: member.principal.userId, patch: { disabled } });
	await stream(member, '$events', {}, async (value, ws) => {
		assert.equal(value.type, 'ready');
		const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
		await update(true);
		assert.equal((await closed)[0], 1001);
	});
	await checkInvalidated(api, member, scripts);
	await revoked(member);
	await checkSession(api, fresh, true);
	await checkShell(api, fresh);
	await update(false);
	await checkInvalidated(api, member, scripts);
	await revoked(member);
	const restored = await login(accounts.reader);
	await checkSession(api, restored, true);
	const otherTab = await login(accounts.reader);
	const next = password();
	const badChange = await call(restored, 'authAdmin/changeOwnPassword', { current: password(), next });
	assert.ok(badChange.status === 200 && badChange.body.result.ok === false);
	await checkSession(api, otherTab, true);
	await rpc(restored, 'authAdmin/changeOwnPassword', { current: accounts.reader.password, next });
	await checkSession(api, restored, false);
	await checkSession(api, otherTab, false);
	await authError(api.request('/api/auth/login', null, accounts.reader), 401, 'invalid-credentials');
	accounts.reader.password = next;
	await checkSession(api, await login(accounts.reader), true);
}

async function withoutAccess(api) {
	const user = await api.login(accounts.owner);
	await checkUnavailable(api, user);
	await rejectAtAdmission(api, user, { status: 503 });
	await deniedSocket(api.socket(user), 503);
}

// Separate from the attended release receipt. This exercises the actual
// shipped package, including its form, cookie and roster after a reload.
async function loginSmoke(t) {
	let stage = 'install';
	let status;
	try {
		const diag = message => t.diagnostic(message);
		const { integrity } = install(diag);
		t.diagnostic(`${process.platform}/${process.arch} Node ${process.version} DSH rc.1 ${integrity}`);
		stage = 'boot';
		await boot(diag, async api => {
			stage = 'guest and origin checks';
			await checkGuest(api, password());
			stage = 'browser startup';
			const browser = await chromium.launch({ executablePath: process.env.RC1_CHROMIUM });
			try {
				t.diagnostic(`Chromium ${browser.version()}`);
				const page = await browser.newPage();
				page.setDefaultTimeout(15000);
				const { origin } = api;
				stage = 'login page';
				const form = await page.goto(`${origin}/login`);
				assert.equal(form.status(), 200);
				await page.locator('#username').fill(accounts.admin.username);
				await page.locator('#password').fill(accounts.admin.password);
				stage = 'submit';
				const [response] = await Promise.all([
					page.waitForResponse(`${origin}/api/auth/login`),
					page.locator('#submit').click(),
				]);
				status = response.status();
				assert.equal(status, 200);
				status = undefined;
				stage = 'cookie and shell';
				await page.waitForURL(`${origin}/`);
				const cookie = (await page.context().cookies(origin)).find(c => c.name === 'dsh_session');
				assert.ok(cookie?.httpOnly && cookie.sameSite === 'Strict');
				// Navigation can discard the login POST body. Check the principal
				// restored by the browser's own cookie jar instead.
				const session = await page.request.get(`${origin}/api/auth/session`);
				const user = { cookie: `${cookie.name}=${cookie.value}`, principal: (await session.json()).principal };
				assert.equal(user.principal.username, 'admin');
				await checkSession(api, user, true);
				stage = 'authenticated reload';
				await page.reload();
				await page.locator('div[aria-label$=" 管理员"]').getByText('admin', { exact: true }).waitFor();
				await page.locator('[data-composer-input]:visible').waitFor();
				stage = 'logout and revocation';
				await checkLogout(api, user);
				await checkSession(api, user, false);
				assert.equal((await page.reload()).status(), 401);
			} finally { await browser.close(); }
		});
	} catch {
		// Do not forward a browser call log, submitted credentials or headers.
		throw new Error(`Login smoke failed: ${stage}${status ? ` (HTTP ${status})` : ''}`);
	}
}

if (process.env.RC1_LOGIN_SMOKE === '1') test('installed local account login', loginSmoke);
else test('packed rc.1 web profile', async t => {
	const caches = new Map();
	const diag = (message, cache) => {
		if (cache === undefined) return t.diagnostic(message);
		if (caches.has(message)) return;
		caches.set(message, cache);
		t.diagnostic(`Direct ${message} cache: ${cache}`);
	};
	const boots = [];
	async function runBoot(id, ...args) {
		await boot(diag, ...args);
		boots.push(id);
	}
	const evidence = createRoleEvidence(roleCases);
	const installed = install(diag);
	await runBoot('admission', api => admission(api, evidence));
	diag('HTTP authentication, admin permissions, mux and revocation passed');
	await runBoot('without-access', withoutAccess, [{ id: 'session-access', disabled: true }]);
	diag('Missing access provider: protected RPC, uploads, exports and mux refused');
	const marker = () => ({ id: randomUUID(), text: `marker${randomBytes(10).toString('hex')}` });
	const markers = {
		personal: marker(), group: marker(), reader: { id: randomUUID() }, outsider: { id: randomUUID() }, admin: { id: randomUUID() },
		triggers: triggers(),
	};
	const referenceFixture = mode => ({
		id: 'm11-reference', name: new URL('./rc1-reference-fixture.mjs', import.meta.url).href,
		config: { mode, personal: markers.personal, group: markers.group },
	});
	const hex = () => randomBytes(16).toString('hex');
	const settings = {
		label: hex(), token: hex(), marker: hex(), present: `M9_PRESENT_${hex()}`, absent: `M9_ABSENT_${hex()}`,
	};
	const privateText = [markers.personal.text, markers.group.text];
	let state;
	await runBoot('seeded', async api => {
		await checkTrustedHost(api);
		state = await sessions(api, markers, settings, evidence);
	}, [
		{ id: 'session-query-sqlite', config: { path: ':memory:', openAt: 'first-search' } },
		// An isolated negative control: even with the native manager present,
		// web requests may not reach it. Default boots check tool restrictions.
		{ id: 'plugin-recommendations', disabled: false },
		{ id: 'ui-plugin-manager', disabled: false, config: { registryProbeEnabled: false } },
		{ id: 'session-reference', disabled: false, config: { maxReferenceBytes: 65536 } },
		{ insert: [
			{ id: 'm3-search', name: new URL('./rc1-search.mjs', import.meta.url).href, config: markers },
			{ id: 'm9-settings', name: new URL('./rc1-settings-fixture.mjs', import.meta.url).href,
				config: { label: settings.label, token: settings.token } },
			referenceFixture('enabled'),
		] },
	], { waitForImages: true, settings, trustedHost: 'm13.invalid', markers: privateText });
	await runBoot('registrations', api => defaultReferences(api, state), [{ insert: [
		referenceFixture('default'),
		{ id: 'm12-unary', name: new URL('./rc1-unary-fixture.mjs', import.meta.url).href },
		{ id: 'm13-direct', name: new URL('./rc1-direct-fixture.mjs', import.meta.url).href },
	] }], { unary: true, direct: true, markers: privateText });
	diag('Direct WebServer registrations and idle listener counts matched');
	diag('Observed default web configuration: unary registrations match the reviewed bindings');
	diag('Reference discovery refused; private seed expanded only with the resolver re-enabled');
	let browserEvidence;
	await runBoot('restart', async api => {
		await persisted(api, state, settings.present, evidence);
		await checkRetiredCallbacks(api);
		await rejectDeployment(api, await api.login(accounts.admin));
		diag('Restart without fixtures: persisted projections, mixed library and clean settings passed');
		browserEvidence = await browser(api, state);
	}, undefined, { markers: privateText });
	evidence.finish();
	diag('Unary role decisions passed, including removal, restoration and restart');
	const { contexts, captures } = browserEvidence;
	const receipt = { ...installed, cache: Object.fromEntries(caches), boots, contexts, captures };
	validateReceipt(receipt);
	t.log('rc1: packed evidence', receipt);
});
