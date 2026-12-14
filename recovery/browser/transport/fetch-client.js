import {
	sessionListValueSchema,
	sessionSearchValueSchema,
	sessionCreateValueSchema,
	sessionHistoryValueSchema,
	sessionModelsValueSchema,
	sessionSelectModelValueSchema,
	sessionRenameValueSchema,
	sessionForkValueSchema,
	sessionPromptValueSchema,
	sessionAttachmentValueSchema,
	sessionUpdateQueueValueSchema,
	sessionCancelValueSchema,
} from "./sessions.js";
import {
	subagentListValueSchema,
	subagentHistoryValueSchema,
	subagentInterruptValueSchema,
	hostDescribeValueSchema,
	hostPickDirectoryValueSchema,
	hostListDirectoryValueSchema,
	hostCreateDirectoryValueSchema,
	hostOpenPathValueSchema,
	workspaceListValueSchema,
	workspaceCreateValueSchema,
	workspaceRenameValueSchema,
	workspaceDeleteValueSchema,
	workspaceInsertBeforeValueSchema,
	workspaceInsertSessionBeforeValueSchema,
	workspaceArchiveSessionValueSchema,
	skillListValueSchema,
	agentPresetListValueSchema,
	agentPresetSelectValueSchema,
	agentPresetReadValueSchema,
	agentPresetCopyValueSchema,
	agentPresetOpenDocumentValueSchema,
	agentPresetRemoveValueSchema,
	goalCreateValueSchema,
	goalEditValueSchema,
	goalPauseValueSchema,
	goalResumeValueSchema,
	goalCompleteValueSchema,
	goalClearValueSchema,
	settingsDescribeValueSchema,
	settingsOpenDocumentValueSchema,
	settingsUpdateValueSchema,
	settingsReplaceValueSchema,
	settingsMutateValueSchema,
	credentialsDescribeValueSchema,
	credentialsSetValueSchema,
	credentialsUnsetValueSchema,
	llmProvidersValueSchema,
	llmModelsValueSchema,
	llmDiscoverModelsValueSchema,
} from "./operations.js";
import { object, string } from "zod";
import { RpcId } from "./rpc.js";
import { serverResponseSchema, rpcReceiptSchema } from "./envelope.js";

/**
 * Client side of the fetch carrier. AbstractApiClient holds every protocol invariant: rpcId minting,
 * four-quadrant envelope wrap/unwrap, zod parsing, in-process SSE frame decoding, and the payload-direct
 * IApiClient domain methods (business code never mints). Platform differences ride two aspects:
 * abstract doFetch (transport) + overridable onEnvelope (tap). ApiProxy (the impl face) is untouched.
 */
/**
 * S→C second-level parse table: value schema by method (the response-path
 * mirror of the handler's request table; key coverage compiler-enforced against RpcMethodMap).
 */
const UNARY_VALUE_SCHEMAS = {
	"session.list": sessionListValueSchema,
	"session.search": sessionSearchValueSchema,
	"session.create": sessionCreateValueSchema,
	"session.history": sessionHistoryValueSchema,
	"session.models": sessionModelsValueSchema,
	"session.selectModel": sessionSelectModelValueSchema,
	"session.rename": sessionRenameValueSchema,
	"session.fork": sessionForkValueSchema,
	"session.prompt": sessionPromptValueSchema,
	"session.attachment": sessionAttachmentValueSchema,
	"session.updateQueue": sessionUpdateQueueValueSchema,
	"session.cancel": sessionCancelValueSchema,
	"subagent.list": subagentListValueSchema,
	"subagent.history": subagentHistoryValueSchema,
	"subagent.prompt": object({ messageId: string() }),
	"subagent.interrupt": subagentInterruptValueSchema,
	"host.describe": hostDescribeValueSchema,
	"host.pickDirectory": hostPickDirectoryValueSchema,
	"host.listDirectory": hostListDirectoryValueSchema,
	"host.createDirectory": hostCreateDirectoryValueSchema,
	"host.openPath": hostOpenPathValueSchema,
	"workspace.list": workspaceListValueSchema,
	"workspace.create": workspaceCreateValueSchema,
	"workspace.rename": workspaceRenameValueSchema,
	"workspace.delete": workspaceDeleteValueSchema,
	"workspace.insertBefore": workspaceInsertBeforeValueSchema,
	"workspace.insertSessionBefore": workspaceInsertSessionBeforeValueSchema,
	"workspace.archiveSession": workspaceArchiveSessionValueSchema,
	"skill.list": skillListValueSchema,
	"agentPreset.list": agentPresetListValueSchema,
	"agentPreset.select": agentPresetSelectValueSchema,
	"agentPreset.read": agentPresetReadValueSchema,
	"agentPreset.copy": agentPresetCopyValueSchema,
	"agentPreset.openDocument": agentPresetOpenDocumentValueSchema,
	"agentPreset.remove": agentPresetRemoveValueSchema,
	"goal.create": goalCreateValueSchema,
	"goal.edit": goalEditValueSchema,
	"goal.pause": goalPauseValueSchema,
	"goal.resume": goalResumeValueSchema,
	"goal.complete": goalCompleteValueSchema,
	"goal.clear": goalClearValueSchema,
	"settings.describe": settingsDescribeValueSchema,
	"settings.openDocument": settingsOpenDocumentValueSchema,
	"settings.update": settingsUpdateValueSchema,
	"settings.replace": settingsReplaceValueSchema,
	"settings.mutate": settingsMutateValueSchema,
	"credentials.describe": credentialsDescribeValueSchema,
	"credentials.set": credentialsSetValueSchema,
	"credentials.unset": credentialsUnsetValueSchema,
	"llm.providers": llmProvidersValueSchema,
	"llm.models": llmModelsValueSchema,
	"llm.discoverModels": llmDiscoverModelsValueSchema,
};

/** Default timeout for bounded unary calls (rpc-compare 2026-07-19: a hung host must not leave callers pending forever). */
const DEFAULT_TIMEOUT_MS = 3e4;

/** URL base for in-process handler injection (fake authority, opencode precedent). */
const TRANSPORT_BASE = "http://dsh.internal";

/**
 * Abstract fetch-carrier client. Subclasses supply the transport (doFetch) and may refine the
 * per-message tap (onEnvelope) — platform aspects stay in subclasses, protocol invariants stay
 * here. Envelope observation is a first-class aspect of this data middle layer: the instance
 * owns a microtask-batched buffer (frame storms must not cost one consumer update per frame),
 * and observers subscribe via subscribeEnvelopes. The isomorphic point survives: an in-process
 * subclass whose doFetch is toFetchHandler(api).fetch never touches the network.
 */
class AbstractApiClient {
	timeoutMs;
	/** Instance-owned observation buffer (module-level state would leak across instances/tests). */
	envelopeBatch = [];
	flushScheduled = false;
	envelopeListeners = new Set();
	/** @param timeoutMs - timeout for bounded unary calls; user-paced calls and streams do not use it. */
	constructor(timeoutMs = DEFAULT_TIMEOUT_MS) {
		this.timeoutMs = timeoutMs;
	}
	/**
	 * Subscribe to batched envelope observation (diagnostics/logging consumers).
	 * Batches follow microtask boundaries; a listener throw is isolated (observation
	 * must never break the carrier).
	 * @param listener - receives each flushed batch in arrival order.
	 * @returns unsubscribe function.
	 */
	subscribeEnvelopes(listener) {
		this.envelopeListeners.add(listener);
		return () => {
			this.envelopeListeners.delete(listener);
		};
	}
	/** Per-message tap: feeds the instance buffer. Subclasses may override to observe unbatched (call super to keep batching). */
	onEnvelope(message) {
		if (this.envelopeListeners.size === 0) return;
		this.envelopeBatch.push(message);
		if (this.flushScheduled) return;
		this.flushScheduled = true;
		queueMicrotask(() => {
			this.flushScheduled = false;
			const batch = this.envelopeBatch;
			this.envelopeBatch = [];
			for (const notify of this.envelopeListeners)
				try {
					notify(batch);
				} catch (error) {
					console.error("[apiproxy] envelope listener threw:", error);
				}
		});
	}
	/** Browser = same-origin (a fake authority would fail DNS on real requests); no-location env (Node) = fake authority. */
	resolveBase() {
		const loc = globalThis.location;
		return loc?.origin !== undefined && loc.origin !== "null" ? loc.origin : TRANSPORT_BASE;
	}
	mintRpcId() {
		return RpcId(crypto.randomUUID());
	}
	/**
	 * Shared POST leg of both C→S carriers (callUnary/respond): JSON body,
	 * optional default timeout merged with the caller's external signal, non-2xx → transport throw.
	 */
	async postJson(path, body, signal, timeoutPolicy = "default") {
		const requestSignal =
			timeoutPolicy === "default"
				? signal === undefined
					? AbortSignal.timeout(this.timeoutMs)
					: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), signal])
				: signal;
		const response = await this.doFetch(new URL(path, this.resolveBase()), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			...(requestSignal === undefined ? {} : { signal: requestSignal }),
		});
		if (!response.ok) throw new Error(`transport failure for ${path}: HTTP ${response.status}`);
		return response;
	}
	/**
	 * Unary protocol path: mint → tap → POST full form → envelope parse → verify
	 * echo → value parse → tap → narrow. Virtual so a fake carrier (fixture) can
	 * override transport at this layer.
	 */
	async callUnary(method, payload, signal, timeoutPolicy = "default") {
		const message = {
			type: "client-request",
			rpcId: this.mintRpcId(),
			method,
			payload,
		};
		this.onEnvelope(message);
		const response = await this.postJson(`/api/${method}`, message, signal, timeoutPolicy);
		const full = serverResponseSchema.parse(await response.json());
		this.onEnvelope(full);
		if (full.rpcId !== message.rpcId)
			throw new Error(`rpcId mismatch for ${method}: sent ${message.rpcId}, got ${full.rpcId}`);
		if (!full.result.ok)
			return {
				rpcId: full.rpcId,
				result: full.result,
			};
		const value = UNARY_VALUE_SCHEMAS[method].parse(full.result.value);
		return {
			rpcId: full.rpcId,
			result: {
				ok: true,
				value,
			},
		};
	}
	sessions = {
		list: (payload, signal) => this.callUnary("session.list", payload, signal),
		search: (payload, signal) => this.callUnary("session.search", payload, signal),
		create: (payload, signal) => this.callUnary("session.create", payload, signal),
		history: (payload, signal) => this.callUnary("session.history", payload, signal),
		models: (payload, signal) => this.callUnary("session.models", payload, signal),
		selectModel: (payload, signal) => this.callUnary("session.selectModel", payload, signal),
		rename: (payload, signal) => this.callUnary("session.rename", payload, signal),
		fork: (payload, signal) => this.callUnary("session.fork", payload, signal),
		prompt: (payload, signal) => this.callUnary("session.prompt", payload, signal),
		attachment: (payload, signal) => this.callUnary("session.attachment", payload, signal),
		updateQueue: (payload, signal) => this.callUnary("session.updateQueue", payload, signal),
		cancel: (payload, signal) => this.callUnary("session.cancel", payload, signal),
	};
	subagents = {
		list: (payload, signal) => this.callUnary("subagent.list", payload, signal),
		history: (payload, signal) => this.callUnary("subagent.history", payload, signal),
		prompt: (payload, signal) => this.callUnary("subagent.prompt", payload, signal),
		interrupt: (payload, signal) => this.callUnary("subagent.interrupt", payload, signal),
	};
	host = {
		describe: (payload, signal) => this.callUnary("host.describe", payload, signal),
		pickDirectory: (payload, signal) =>
			this.callUnary("host.pickDirectory", payload, signal, "caller-signal-only"),
		listDirectory: (payload, signal) => this.callUnary("host.listDirectory", payload, signal),
		createDirectory: (payload, signal) => this.callUnary("host.createDirectory", payload, signal),
		openPath: (payload, signal) => this.callUnary("host.openPath", payload, signal),
	};
	workspace = {
		list: (payload, signal) => this.callUnary("workspace.list", payload, signal),
		create: (payload, signal) => this.callUnary("workspace.create", payload, signal),
		rename: (payload, signal) => this.callUnary("workspace.rename", payload, signal),
		delete: (payload, signal) => this.callUnary("workspace.delete", payload, signal),
		insertBefore: (payload, signal) => this.callUnary("workspace.insertBefore", payload, signal),
		insertSessionBefore: (payload, signal) => this.callUnary("workspace.insertSessionBefore", payload, signal),
		archiveSession: (payload, signal) => this.callUnary("workspace.archiveSession", payload, signal),
	};
	skills = { list: (payload, signal) => this.callUnary("skill.list", payload, signal) };
	agentPresets = {
		list: (payload, signal) => this.callUnary("agentPreset.list", payload, signal),
		select: (payload, signal) => this.callUnary("agentPreset.select", payload, signal),
		read: (payload, signal) => this.callUnary("agentPreset.read", payload, signal),
		copy: (payload, signal) => this.callUnary("agentPreset.copy", payload, signal),
		openDocument: (payload, signal) => this.callUnary("agentPreset.openDocument", payload, signal),
		remove: (payload, signal) => this.callUnary("agentPreset.remove", payload, signal),
	};
	goals = {
		create: (payload, signal) => this.callUnary("goal.create", payload, signal),
		edit: (payload, signal) => this.callUnary("goal.edit", payload, signal),
		pause: (payload, signal) => this.callUnary("goal.pause", payload, signal),
		resume: (payload, signal) => this.callUnary("goal.resume", payload, signal),
		complete: (payload, signal) => this.callUnary("goal.complete", payload, signal),
		clear: (payload, signal) => this.callUnary("goal.clear", payload, signal),
	};
	settings = {
		describe: (payload, signal) => this.callUnary("settings.describe", payload, signal),
		openDocument: (payload, signal) => this.callUnary("settings.openDocument", payload, signal),
		update: (payload, signal) => this.callUnary("settings.update", payload, signal),
		replace: (payload, signal) => this.callUnary("settings.replace", payload, signal),
		mutate: (payload, signal) => this.callUnary("settings.mutate", payload, signal),
	};
	credentials = {
		describe: (payload, signal) => this.callUnary("credentials.describe", payload, signal),
		set: (payload, signal) => this.callUnary("credentials.set", payload, signal),
		unset: (payload, signal) => this.callUnary("credentials.unset", payload, signal),
	};
	llm = {
		providers: (payload, signal) => this.callUnary("llm.providers", payload, signal),
		models: (payload, signal) => this.callUnary("llm.models", payload, signal),
		discoverModels: (payload, signal) => this.callUnary("llm.discoverModels", payload, signal),
	};
	async respond(message, signal) {
		this.onEnvelope(message);
		const response = await this.postJson("/api/respond", message, signal);
		return rpcReceiptSchema.parse(await response.json());
	}
}

export { AbstractApiClient };
