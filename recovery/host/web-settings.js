import { nonemptyId } from "./stream-access.js";

// The rc.1 first-run form needs one successful edit even on a read-only host.
// This is a preview preference, not a deployment setting or a consent record.
export const NOTICE_NAMESPACE = "ui-settings-general";
const NOTICE_VERSION = "2026-09-28.1";

const catalogs = new Map([
	["agentPresets/list", presetRoster],
	["permissionPresets/catalog", permissionCatalog],
	["llm/listProviders", (value) => catalogRows(value, llmProvider)],
	["llm/listConfigurableProviders", (value) => catalogRows(value, configurableProvider)],
	["web/listProviders", webProviders],
]);

export function isWebCatalog(endpoint) {
	return catalogs.has(endpoint);
}

export function isWebSettingsEndpoint(endpoint) {
	return (
		endpoint.startsWith("settings/") ||
		endpoint.startsWith("credentials/") ||
		endpoint.startsWith("models/") ||
		isWebCatalog(endpoint)
	);
}

export function isWebSettingsOperation(endpoint) {
	return (
		endpoint === "settings/describe" ||
		endpoint === "credentials/describe" ||
		endpoint === "models/catalog" ||
		endpoint === "settings/mutate" ||
		isWebCatalog(endpoint)
	);
}

export function isWebSettingsRequest(endpoint, request, url) {
	return request.method === "POST" && !url.href.includes("?") && isWebSettingsOperation(endpoint);
}

function record(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exact(value, keys) {
	return (
		record(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}

function revision(value) {
	return Number.isSafeInteger(value) && value >= 0;
}

export function noticeRevision(args) {
	if (
		!exact(args, ["ns", "ops", "expectedRevision"]) ||
		args.ns !== NOTICE_NAMESPACE ||
		!revision(args.expectedRevision) ||
		!Array.isArray(args.ops) ||
		args.ops.length !== 1
	)
		return;
	const op = args.ops[0];
	if (
		exact(op, ["op", "path", "value"]) &&
		op.op === "set" &&
		op.value === NOTICE_VERSION &&
		Array.isArray(op.path) &&
		op.path.length === 1 &&
		op.path[0] === "welcomeNoticeVersion"
	)
		return args.expectedRevision;
}

function noticeView(row, acknowledged) {
	if (!revision(row.revision) || !record(row.value)) return;
	let view = row;
	for (const key of ["value", "base", "user"]) {
		if (!Object.hasOwn(row, key)) continue;
		const layer = row[key];
		if (!record(layer)) return;
		const show = key === "value" && acknowledged;
		if (!show && !Object.hasOwn(layer, "welcomeNoticeVersion")) continue;
		if (view === row) view = { ...row };
		view[key] = { ...layer };
		if (show) view[key].welcomeNoticeVersion = NOTICE_VERSION;
		else delete view[key].welcomeNoticeVersion;
	}
	return view;
}

// A malformed row invalidates the whole catalog. Never pass through native
// objects: even an otherwise valid provider can include deployment secrets.
function catalogRows(rows, project) {
	if (!Array.isArray(rows)) return;
	const views = [];
	for (const row of rows) {
		if (!record(row)) return;
		const view = project(row);
		if (!view) return;
		views.push(view);
	}
	return views;
}

function presetRow({ id, name, order, isDefault, broken }) {
	if (
		!nonemptyId(id) ||
		typeof isDefault !== "boolean" ||
		(name !== undefined && typeof name !== "string") ||
		(order !== undefined && !Number.isFinite(order)) ||
		(broken !== undefined && typeof broken !== "string")
	)
		return;
	const view = { id, isDefault };
	if (name !== undefined) view.name = name;
	if (order !== undefined) view.order = order;
	if (broken !== undefined) view.broken = "Preset unavailable.";
	return view;
}

function presetRoster(value) {
	if (!record(value)) return;
	const presets = catalogRows(value.presets, presetRow);
	if (presets) return { presets };
}

function permissionOption({ value, name }) {
	if (nonemptyId(value) && typeof name === "string") return { value, name };
}

function permissionCatalog(value) {
	if (!record(value) || !nonemptyId(value.defaultPreset)) return;
	const options = catalogRows(value.options, permissionOption);
	if (!options) return;
	const defaultOptions = catalogRows(value.defaultOptions, permissionOption);
	if (defaultOptions) return { options, defaultOptions, defaultPreset: value.defaultPreset };
}

function llmProvider({ id, name }) {
	if (nonemptyId(id) && typeof name === "string") return { id, name };
}

function configurableProvider({ provider, displayName, settingsNs, settingsPath, declared }) {
	if (
		!nonemptyId(provider) ||
		!nonemptyId(displayName) ||
		!nonemptyId(settingsNs) ||
		!Array.isArray(settingsPath) ||
		(declared !== undefined && typeof declared !== "boolean")
	)
		return;
	const view = { provider, displayName, settingsNs, settingsPath: [] };
	// Schema keys, not a filesystem path. An empty path names the section root.
	for (const segment of settingsPath) {
		if (!nonemptyId(segment)) return;
		view.settingsPath.push(segment);
	}
	if (declared !== undefined) view.declared = declared;
	return view;
}

function webProvider({ id, title }) {
	if (!nonemptyId(id) || (title !== undefined && typeof title !== "string")) return;
	return title === undefined ? { id } : { id, title };
}

function webProviders(value) {
	if (!record(value)) return;
	const search = catalogRows(value.search, webProvider);
	if (!search) return;
	const fetch = catalogRows(value.fetch, webProvider);
	if (fetch) return { search, fetch };
}

// Only project native reads. The settings controller has already redacted the
// namespace layers; share untouched rows and schemas without cloning them.
export function projectWebSettings(endpoint, value, acknowledged) {
	const catalog = catalogs.get(endpoint);
	if (catalog) return catalog(value);
	if (!record(value)) return;
	if (endpoint === "settings/describe") {
		let { namespaces } = value;
		if (!Array.isArray(namespaces)) return;
		let seen = false;
		for (const [index, row] of namespaces.entries()) {
			if (!record(row) || typeof row.ns !== "string") return;
			if (row.ns !== NOTICE_NAMESPACE) continue;
			if (seen) return;
			seen = true;
			const view = noticeView(row, acknowledged);
			if (!view) return;
			if (view !== row) {
				namespaces = namespaces.slice();
				namespaces[index] = view;
			}
		}
		return { writable: false, hasDocument: false, namespaces };
	}
	if (endpoint === "credentials/describe") {
		const refs = Object.create(null);
		for (const key of Object.keys(value)) {
			const info = value[key];
			if (!record(info) || typeof info.configured !== "boolean") return;
			refs[key] = { configured: info.configured, writable: false };
		}
		return refs;
	}
	if (endpoint === "models/catalog") {
		const { default: selection, routableProviders, groups, failures } = value;
		if (
			!record(selection) ||
			typeof selection.provider !== "string" ||
			typeof selection.model !== "string" ||
			!Array.isArray(routableProviders) ||
			!Array.isArray(groups) ||
			!Array.isArray(failures)
		)
			return;
		const safe = [];
		for (const failure of failures) {
			if (!record(failure) || typeof failure.id !== "string" || typeof failure.name !== "string") return;
			safe.push({ id: failure.id, name: failure.name, message: "Provider unavailable." });
		}
		return { default: selection, routableProviders, groups, failures: safe };
	}
}
