// Merged enterprise client bundle: three module registrations + one composing entry.
// Part 1/3: enterprise /api carrier client half.
window.__ModuleLoader__.load({
	id: "@duiba/dsh-client-connection-enterprise",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		//#region ../../llm/llm/lib/types/brand.js
		/**
		* dsh-llm's owned branded ids: tool-call correlation and provider request
		* diagnostics.
		*
		* The `Branded<B>` primitive itself lives in `@deepseek-ai/dsh-brand` (a
		* zero-dependency type-only package) so every owner of a cross-boundary id can
		* brand it without depending on dsh-llm; see that package's README for the
		* nominal-typing policy.
		*
		* @module @deepseek-ai/dsh-llm/brand
		*/
		/**
		* Brand a message identifier.
		* @param id - the opaque message identifier.
		* @returns the same string, branded; no validation is performed.
		*/
		function MessageId(id) {
			return id;
		}
		/**
		* Brand a string as a {@link CallId}.
		* @param id - the provider-issued (or synthesized) call id.
		* @returns the same string, branded; no validation is performed.
		*/
		function CallId(id) {
			return id;
		}
		//#endregion
		//#region ../../llm/llm/lib/types/call-config.js
		/**
		* Deep-freeze a value in place with an iterative traversal, guarding cycles,
		* so later mutation throws without imposing a JavaScript call-stack depth cap.
		* {@link AbortSignal} objects are deliberately skipped because they are the
		* request's live cancellation channel and freezing them breaks abort.
		* @param value - the value to freeze in place.
		* @returns the same value, frozen.
		*/
		function deepFreeze(value) {
			const seen = /* @__PURE__ */ new WeakSet();
			const pending = [{
				kind: "visit",
				node: value
			}];
			while (pending.length > 0) {
				const task = pending.pop();
				/* v8 ignore next -- the loop condition guarantees one pending task. */
				if (task === void 0) continue;
				if (task.kind === "property") {
					pending.push({
						kind: "visit",
						node: task.source[task.key]
					});
					continue;
				}
				const node = task.node;
				if (node === null || typeof node !== "object") continue;
				if (node instanceof AbortSignal) continue;
				if (seen.has(node)) continue;
				seen.add(node);
				Object.freeze(node);
				const keys = Object.keys(node);
				for (let index = keys.length - 1; index >= 0; index--) {
					const key = keys[index];
					/* v8 ignore next -- the loop is bounded by the captured key count. */
					if (key === void 0) continue;
					pending.push({
						kind: "property",
						source: node,
						key
					});
				}
			}
			return value;
		}
		//#endregion
		//#region ../../llm/llm/lib/types/message.js
		/** Message value types, identity, and immutable construction helpers. */
		/**
		* Detach and deep-freeze a message whose identity already exists.
		* @param message - complete message, including its stable identity.
		* @returns an immutable snapshot that preserves the identity.
		*/
		function freezeMessage(message) {
			return deepFreeze(structuredClone(message));
		}
		/**
		* Create one identified message and freeze it before publication.
		* @param input - complete role, content, and source for a new message.
		* @returns an immutable message with a fresh stable identity.
		*/
		function createMessage(input) {
			return freezeMessage({
				...input,
				id: MessageId(crypto.randomUUID())
			});
		}
		/**
		* Create one identified user-role message and freeze it before publication.
		* @param input - complete content and source for a new user message.
		* @returns an immutable user message with a fresh stable identity.
		*/
		function createUserMessage(input) {
			return createMessage({
				...input,
				role: "user"
			});
		}
		/**
		* Create one identified model-produced assistant message and freeze it before publication.
		* @param input - complete content plus the provider, model, and optional replay state for a new assistant message.
		* @returns an immutable assistant message with fixed role/source tags and a fresh stable identity.
		*/
		function createAssistantMessage(input) {
			return createMessage({
				role: "assistant",
				content: input.content,
				source: {
					kind: "model",
					...input.source
				}
			});
		}
		/**
		* Create and freeze one identified tool-result message.
		* @param input - call identity, raw result blocks, and outcome.
		* @returns an immutable user-role tool-result message.
		*/
		function createToolResultMessage(input) {
			return createUserMessage({
				source: {
					kind: "tool",
					callId: input.callId
				},
				content: [{
					type: "tool-result",
					toolCallId: input.callId,
					content: input.content,
					isError: input.isError
				}]
			});
		}
		/**
		* Whether a stream chunk carries visible model output (the first-token
		* boundary shared by client step timing and the whole-log sessionStats
		* projection). Empty deltas (heartbeats, empty tool-call frames) do not count
		* as a first token.
		* @param chunk - the stream chunk to test.
		* @returns true when the chunk contains a non-empty text/reasoning/tool delta.
		*/
		function isTokenDelta(chunk) {
			switch (chunk.type) {
				case "text-delta":
				case "reasoning-delta": return chunk.text !== "";
				case "tool-call-delta": return chunk.argumentsDelta !== "" || chunk.name !== void 0;
				default: return false;
			}
		}
		//#endregion
		//#region ../../core/session/lib/types/surface.js
		/**
		* Surface layer on top of the session event log: an ordered view of events
		* that produce LLM messages. The append-only log remains the source of truth.
		*
		* Browser-safe: web clients consume this subpath export, so it must stay free
		* of `node:` imports (they break the vite bundle).
		*
		* @module @deepseek-ai/dsh-session/surface
		*/
		/** Runtime counterpart of the message-producing event union. */
		const SURFACE_EVENT_TYPES = new Set([
			"user/message",
			"assistant/message",
			"tool/result"
		]);
		/**
		* Whether an event type can join the model-visible surface.
		* @param type - event type to test.
		* @returns true for one of the three message-producing event types.
		*/
		function isSurfaceEligibleType(type) {
			return SURFACE_EVENT_TYPES.has(type);
		}
		/**
		* Project a single event into the LLM message it derives to, or null when it
		* produces none — a non-surface event (chunk, boundary, log-only record) or an
		* empty-content assistant/message (which exists only to host usage). This is
		* THE per-node projection rule: `Session.deriveMessages` folds it over the
		* live surface, external reconstructors and pure projections fold the same
		* function over a log prefix's surface to rebuild the exact messages any
		* request was built from. The returned message is the already frozen message
		* nested in the event wrapper and shared by delivery, durable history, and
		* model requests.
		* @param event - the event to project.
		* @returns the derived message, or null when the event produces none.
		*/
		function deriveEventMessage(event) {
			switch (event.type) {
				case "user/message": return event.data;
				case "assistant/message":
					if (event.data.message.content.length === 0) return null;
					return event.data.message;
				case "tool/result": return event.data.message;
				default: return null;
			}
		}
		/** Create an empty surface fold state. */
		function createFoldState() {
			return {
				nodes: [],
				replaceGeneration: 0
			};
		}
		/** Whether a runtime value is a non-negative safe event sequence. */
		function isEventSeq(value) {
			return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
		}
		/** Whether a runtime value is the exact positional-replacement shape. */
		function isReplaceOp(value) {
			const op = value;
			return Object.keys(op).length === 3 && Object.hasOwn(op, "op") && Object.hasOwn(op, "start") && Object.hasOwn(op, "end") && op["op"] === "replace" && isEventSeq(op["start"]) && isEventSeq(op["end"]);
		}
		/** Validate event-local surface eligibility and return its operation. */
		function surfaceOpOf(event) {
			const raw = event;
			if (!isSurfaceEligibleType(event.type)) {
				if (raw.surfaceOp !== void 0) throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry surfaceOp`);
				if (raw.sourceEventSeqs !== void 0) throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry sourceEventSeqs`);
				return;
			}
			const op = raw.surfaceOp;
			if (op === void 0) throw new Error(`session event "${event.type}" is surface-eligible and requires a surfaceOp marker`);
			if (op === "append") return op;
			if (op === null || typeof op !== "object" || Array.isArray(op)) throw new Error(`session event "${event.type}" carries an invalid surfaceOp`);
			if (!isReplaceOp(op)) throw new Error(`session event "${event.type}" carries an invalid replace surfaceOp`);
			return op;
		}
		/** Validate cited source-event seqs against prior log entries and the replacement range. */
		function assertProvenance(event, shadowedSeqs) {
			const raw = event.sourceEventSeqs;
			const sources = /* @__PURE__ */ new Set();
			if (raw !== void 0) {
				if (!Array.isArray(raw)) throw new Error(`sourceEventSeqs on event at seq ${event.seq} must be an array when present`);
				if (raw.length === 0 && event.type !== "assistant/message") throw new Error("sourceEventSeqs must not be empty except on assistant/message");
				let nonEarlierSource;
				for (const source of raw) {
					if (!isEventSeq(source)) throw new Error(`session event "${event.type}" sourceEventSeqs must densely contain non-negative safe integers`);
					sources.add(source);
					if (nonEarlierSource === void 0 && source >= event.seq) nonEarlierSource = source;
				}
				if (sources.size !== raw.length) throw new Error("sourceEventSeqs must not contain duplicates");
				if (nonEarlierSource !== void 0) throw new Error(`sourceEventSeqs must reference earlier events: ${nonEarlierSource} >= current seq ${event.seq}`);
			}
			const missing = shadowedSeqs.filter((seq) => !sources.has(seq));
			if (missing.length > 0) throw new Error(`surface replace: sourceEventSeqs must include every shadowed surface node; missing ${missing.join(", ")}`);
		}
		/** Locate one replacement range without mutating the current fold state. */
		function replacementRange(state, op) {
			const startIdx = state.nodes.indexOf(op.start);
			if (startIdx === -1) throw new Error(`surface replace: start seq ${op.start} not found in surface`);
			const endIdx = state.nodes.indexOf(op.end);
			if (endIdx === -1) throw new Error(`surface replace: end seq ${op.end} not found in surface`);
			if (startIdx > endIdx) throw new Error(`surface replace: start seq ${op.start} (index ${startIdx}) is after end seq ${op.end} (index ${endIdx})`);
			return {
				startIdx,
				endIdx,
				shadowedSeqs: state.nodes.slice(startIdx, endIdx + 1)
			};
		}
		/**
		* Deep structural equality over the session-event JSON value domain
		* (null/boolean/number/string, arrays, plain objects). Replaces
		* `node:util`'s isDeepStrictEqual to keep this module browser-safe.
		*/
		function isDeepEqualJson(a, b) {
			if (a === b) return true;
			if (Array.isArray(a) || Array.isArray(b)) {
				if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
				return a.every((item, i) => isDeepEqualJson(item, b[i]));
			}
			if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
			const aKeys = Object.keys(a);
			const bRecord = b;
			if (aKeys.length !== Object.keys(b).length) return false;
			return aKeys.every((key) => Object.hasOwn(b, key) && isDeepEqualJson(a[key], bRecord[key]));
		}
		/** Restrict a tool-result replacement to one current result's content. */
		function assertToolResultRewrite(event, shadowedSeqs, events, baseSeq) {
			if (event.type !== "tool/result") return;
			if (shadowedSeqs.length !== 1) throw new Error("tool/result surface replacement must rewrite exactly one current node");
			for (const originalSeq of shadowedSeqs) {
				const original = events[originalSeq - baseSeq];
				if (original?.type !== "tool/result") throw new Error("tool/result surface replacement must target a current tool/result");
				const originalRest = { ...original.data };
				const replacementRest = { ...event.data };
				const originalResult = original.data.message.content[0];
				const replacementResult = event.data.message.content[0];
				originalRest["message"] = {
					...original.data.message,
					content: [{
						...originalResult,
						content: null
					}]
				};
				replacementRest["message"] = {
					...event.data.message,
					content: [{
						...replacementResult,
						content: null
					}]
				};
				if (!isDeepEqualJson(originalRest, replacementRest)) throw new Error("tool/result surface replacement may change only content");
			}
		}
		/** Validate one event at its replay boundary and prepare its atomic fold transition. */
		function planSurfaceEvent(state, event, expectedSeq, events, baseSeq) {
			if (event.seq !== expectedSeq) throw new Error(`session event seq ${event.seq} is not contiguous; expected ${expectedSeq}`);
			const surfaceOp = surfaceOpOf(event);
			if (surfaceOp === void 0) return;
			if (surfaceOp === "append") {
				assertProvenance(event, []);
				return {
					kind: "append",
					seq: event.seq
				};
			}
			const range = replacementRange(state, surfaceOp);
			assertProvenance(event, range.shadowedSeqs);
			assertToolResultRewrite(event, range.shadowedSeqs, events, baseSeq);
			return {
				kind: "replace",
				seq: event.seq,
				start: surfaceOp.start,
				end: surfaceOp.end,
				...range
			};
		}
		/** Apply one event and return replacement metadata only when one occurred. */
		function applySurfaceEvent(state, event, expectedSeq, events, baseSeq) {
			return applySurfacePlan(state, planSurfaceEvent(state, event, expectedSeq, events, baseSeq));
		}
		/** Commit one previously validated surface transition. */
		function applySurfacePlan(state, plan) {
			if (plan?.kind === "append") state.nodes.push(plan.seq);
			else if (plan?.kind === "replace") {
				state.nodes.splice(plan.startIdx, plan.endIdx - plan.startIdx + 1, plan.seq);
				state.replaceGeneration += 1;
			}
			if (plan?.kind !== "replace") return;
			return {
				seq: plan.seq,
				start: plan.start,
				end: plan.end,
				shadowedSeqs: plan.shadowedSeqs
			};
		}
		/**
		* Replay a complete session log through the canonical surface fold.
		* @param events - session events in contiguous seq order.
		* @returns detached current sequences and replacement history.
		* @throws when an event violates surface metadata, source-event references, range, or tool-result rewrite rules.
		*/
		function foldSurface(events) {
			const state = createFoldState();
			const replacements = [];
			for (const [index, event] of events.entries()) {
				const replacement = applySurfaceEvent(state, event, index, events, 0);
				if (replacement !== void 0) replacements.push(replacement);
			}
			return {
				nodes: [...state.nodes],
				replacements
			};
		}
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/rpc.js
		/**
		* Four-quadrant RPC message model. Channels and messages are decoupled: HTTP,
		* WebSocket, and in-process SSE are physical carriers, while logical messages
		* are channel-independent and form a four-member discriminated union.
		* api/ contract layer: zero Node dependencies, importable from the browser.
		*/
		/**
		* Brands a string as RpcId (same precedent as core `SessionId()`). Minted by the initiator:
		* client-request → client mints; server-request → host mints (answerable frames get a stable
		* logical id, pure pushes mint a fresh one each time).
		* @param id - Raw id string (implementations mint UUIDs; tests may pass fixtures).
		* @returns The same string, branded (compile-time cast, zero runtime cost).
		*/
		function RpcId(id) {
			return id;
		}
		/**
		* Fold a transport exception into the RpcResult error branch (unified error
		* API; 'internal' as the catch-all code). Lives with RpcResult so every
		* carrier consumer folds the same way.
		* @param error - the thrown value from the carrier.
		* @returns the error branch of an RpcResult.
		*/
		function transportError(error) {
			return {
				ok: false,
				error: {
					code: "internal",
					message: error instanceof Error ? error.message : String(error),
					details: {}
				}
			};
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/core.js
		var _a$1;
		function $constructor(name, initializer, params) {
			function init(inst, def) {
				if (!inst._zod) Object.defineProperty(inst, "_zod", {
					value: {
						def,
						constr: _,
						traits: /* @__PURE__ */ new Set()
					},
					enumerable: false
				});
				if (inst._zod.traits.has(name)) return;
				inst._zod.traits.add(name);
				initializer(inst, def);
				const proto = _.prototype;
				const keys = Object.keys(proto);
				for (let i = 0; i < keys.length; i++) {
					const k = keys[i];
					if (!(k in inst)) inst[k] = proto[k].bind(inst);
				}
			}
			const Parent = params?.Parent ?? Object;
			class Definition extends Parent {}
			Object.defineProperty(Definition, "name", { value: name });
			function _(def) {
				var _a;
				const inst = params?.Parent ? new Definition() : this;
				init(inst, def);
				(_a = inst._zod).deferred ?? (_a.deferred = []);
				for (const fn of inst._zod.deferred) fn();
				return inst;
			}
			Object.defineProperty(_, "init", { value: init });
			Object.defineProperty(_, Symbol.hasInstance, { value: (inst) => {
				if (params?.Parent && inst instanceof params.Parent) return true;
				return inst?._zod?.traits?.has(name);
			} });
			Object.defineProperty(_, "name", { value: name });
			return _;
		}
		var $ZodAsyncError = class extends Error {
			constructor() {
				super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
			}
		};
		var $ZodEncodeError = class extends Error {
			constructor(name) {
				super(`Encountered unidirectional transform during encode: ${name}`);
				this.name = "ZodEncodeError";
			}
		};
		(_a$1 = globalThis).__zod_globalConfig ?? (_a$1.__zod_globalConfig = {});
		const globalConfig = globalThis.__zod_globalConfig;
		function config(newConfig) {
			if (newConfig) Object.assign(globalConfig, newConfig);
			return globalConfig;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/util.js
		function getEnumValues(entries) {
			const numericValues = Object.values(entries).filter((v) => typeof v === "number");
			return Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
		}
		function jsonStringifyReplacer(_, value) {
			if (typeof value === "bigint") return value.toString();
			return value;
		}
		function cached(getter) {
			return { get value() {
				{
					const value = getter();
					Object.defineProperty(this, "value", { value });
					return value;
				}
				throw new Error("cached value already set");
			} };
		}
		function nullish(input) {
			return input === null || input === void 0;
		}
		function cleanRegex(source) {
			const start = source.startsWith("^") ? 1 : 0;
			const end = source.endsWith("$") ? source.length - 1 : source.length;
			return source.slice(start, end);
		}
		function floatSafeRemainder(val, step) {
			const ratio = val / step;
			const roundedRatio = Math.round(ratio);
			const tolerance = Number.EPSILON * Math.max(Math.abs(ratio), 1);
			if (Math.abs(ratio - roundedRatio) < tolerance) return 0;
			return ratio - roundedRatio;
		}
		const EVALUATING = /* @__PURE__*/ Symbol("evaluating");
		function defineLazy(object, key, getter) {
			let value = void 0;
			Object.defineProperty(object, key, {
				get() {
					if (value === EVALUATING) return;
					if (value === void 0) {
						value = EVALUATING;
						value = getter();
					}
					return value;
				},
				set(v) {
					Object.defineProperty(object, key, { value: v });
				},
				configurable: true
			});
		}
		function assignProp(target, prop, value) {
			Object.defineProperty(target, prop, {
				value,
				writable: true,
				enumerable: true,
				configurable: true
			});
		}
		function mergeDefs(...defs) {
			const mergedDescriptors = {};
			for (const def of defs) Object.assign(mergedDescriptors, Object.getOwnPropertyDescriptors(def));
			return Object.defineProperties({}, mergedDescriptors);
		}
		function esc(str) {
			return JSON.stringify(str);
		}
		function slugify(input) {
			return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
		}
		const captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
		function isObject(data) {
			return typeof data === "object" && data !== null && !Array.isArray(data);
		}
		const allowsEval = /* @__PURE__*/ cached(() => {
			if (globalConfig.jitless) return false;
			if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) return false;
			try {
				new Function("");
				return true;
			} catch (_) {
				return false;
			}
		});
		function isPlainObject(o) {
			if (isObject(o) === false) return false;
			const ctor = o.constructor;
			if (ctor === void 0) return true;
			if (typeof ctor !== "function") return true;
			const prot = ctor.prototype;
			if (isObject(prot) === false) return false;
			if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) return false;
			return true;
		}
		function shallowClone(o) {
			if (isPlainObject(o)) return { ...o };
			if (Array.isArray(o)) return [...o];
			if (o instanceof Map) return new Map(o);
			if (o instanceof Set) return new Set(o);
			return o;
		}
		const propertyKeyTypes = /* @__PURE__*/ new Set([
			"string",
			"number",
			"symbol"
		]);
		function escapeRegex(str) {
			return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
		function clone(inst, def, params) {
			const cl = new inst._zod.constr(def ?? inst._zod.def);
			if (!def || params?.parent) cl._zod.parent = inst;
			return cl;
		}
		function normalizeParams(_params) {
			const params = _params;
			if (!params) return {};
			if (typeof params === "string") return { error: () => params };
			if (params?.message !== void 0) {
				if (params?.error !== void 0) throw new Error("Cannot specify both `message` and `error` params");
				params.error = params.message;
			}
			delete params.message;
			if (typeof params.error === "string") return {
				...params,
				error: () => params.error
			};
			return params;
		}
		function optionalKeys(shape) {
			return Object.keys(shape).filter((k) => {
				return shape[k]._zod.optin === "optional" && shape[k]._zod.optout === "optional";
			});
		}
		const NUMBER_FORMAT_RANGES = {
			safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
			int32: [-2147483648, 2147483647],
			uint32: [0, 4294967295],
			float32: [-34028234663852886e22, 34028234663852886e22],
			float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
		};
		function pick(schema, mask) {
			const currDef = schema._zod.def;
			const checks = currDef.checks;
			if (checks && checks.length > 0) throw new Error(".pick() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const newShape = {};
					for (const key in mask) {
						if (!(key in currDef.shape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						newShape[key] = currDef.shape[key];
					}
					assignProp(this, "shape", newShape);
					return newShape;
				},
				checks: []
			}));
		}
		function omit(schema, mask) {
			const currDef = schema._zod.def;
			const checks = currDef.checks;
			if (checks && checks.length > 0) throw new Error(".omit() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const newShape = { ...schema._zod.def.shape };
					for (const key in mask) {
						if (!(key in currDef.shape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						delete newShape[key];
					}
					assignProp(this, "shape", newShape);
					return newShape;
				},
				checks: []
			}));
		}
		function extend(schema, shape) {
			if (!isPlainObject(shape)) throw new Error("Invalid input to extend: expected a plain object");
			const checks = schema._zod.def.checks;
			if (checks && checks.length > 0) {
				const existingShape = schema._zod.def.shape;
				for (const key in shape) if (Object.getOwnPropertyDescriptor(existingShape, key) !== void 0) throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
			}
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const _shape = {
					...schema._zod.def.shape,
					...shape
				};
				assignProp(this, "shape", _shape);
				return _shape;
			} }));
		}
		function safeExtend(schema, shape) {
			if (!isPlainObject(shape)) throw new Error("Invalid input to safeExtend: expected a plain object");
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const _shape = {
					...schema._zod.def.shape,
					...shape
				};
				assignProp(this, "shape", _shape);
				return _shape;
			} }));
		}
		function merge(a, b) {
			if (a._zod.def.checks?.length) throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
			return clone(a, mergeDefs(a._zod.def, {
				get shape() {
					const _shape = {
						...a._zod.def.shape,
						...b._zod.def.shape
					};
					assignProp(this, "shape", _shape);
					return _shape;
				},
				get catchall() {
					return b._zod.def.catchall;
				},
				checks: b._zod.def.checks ?? []
			}));
		}
		function partial(Class, schema, mask) {
			const checks = schema._zod.def.checks;
			if (checks && checks.length > 0) throw new Error(".partial() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const oldShape = schema._zod.def.shape;
					const shape = { ...oldShape };
					if (mask) for (const key in mask) {
						if (!(key in oldShape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						shape[key] = Class ? new Class({
							type: "optional",
							innerType: oldShape[key]
						}) : oldShape[key];
					}
					else for (const key in oldShape) shape[key] = Class ? new Class({
						type: "optional",
						innerType: oldShape[key]
					}) : oldShape[key];
					assignProp(this, "shape", shape);
					return shape;
				},
				checks: []
			}));
		}
		function required(Class, schema, mask) {
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const oldShape = schema._zod.def.shape;
				const shape = { ...oldShape };
				if (mask) for (const key in mask) {
					if (!(key in shape)) throw new Error(`Unrecognized key: "${key}"`);
					if (!mask[key]) continue;
					shape[key] = new Class({
						type: "nonoptional",
						innerType: oldShape[key]
					});
				}
				else for (const key in oldShape) shape[key] = new Class({
					type: "nonoptional",
					innerType: oldShape[key]
				});
				assignProp(this, "shape", shape);
				return shape;
			} }));
		}
		function aborted(x, startIndex = 0) {
			if (x.aborted === true) return true;
			for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue !== true) return true;
			return false;
		}
		function explicitlyAborted(x, startIndex = 0) {
			if (x.aborted === true) return true;
			for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue === false) return true;
			return false;
		}
		function prefixIssues(path, issues) {
			return issues.map((iss) => {
				var _a;
				(_a = iss).path ?? (_a.path = []);
				iss.path.unshift(path);
				return iss;
			});
		}
		function unwrapMessage(message) {
			return typeof message === "string" ? message : message?.message;
		}
		function finalizeIssue(iss, ctx, config) {
			const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
			const { inst: _inst, continue: _continue, input: _input, ...rest } = iss;
			rest.path ?? (rest.path = []);
			rest.message = message;
			if (ctx?.reportInput) rest.input = _input;
			return rest;
		}
		function getLengthableOrigin(input) {
			if (Array.isArray(input)) return "array";
			if (typeof input === "string") return "string";
			return "unknown";
		}
		function issue(...args) {
			const [iss, input, inst] = args;
			if (typeof iss === "string") return {
				message: iss,
				code: "custom",
				input,
				inst
			};
			return { ...iss };
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/errors.js
		const initializer$1 = (inst, def) => {
			inst.name = "$ZodError";
			Object.defineProperty(inst, "_zod", {
				value: inst._zod,
				enumerable: false
			});
			Object.defineProperty(inst, "issues", {
				value: def,
				enumerable: false
			});
			inst.message = JSON.stringify(def, jsonStringifyReplacer, 2);
			Object.defineProperty(inst, "toString", {
				value: () => inst.message,
				enumerable: false
			});
		};
		const $ZodError = $constructor("$ZodError", initializer$1);
		const $ZodRealError = $constructor("$ZodError", initializer$1, { Parent: Error });
		function flattenError(error, mapper = (issue) => issue.message) {
			const fieldErrors = {};
			const formErrors = [];
			for (const sub of error.issues) if (sub.path.length > 0) {
				fieldErrors[sub.path[0]] = fieldErrors[sub.path[0]] || [];
				fieldErrors[sub.path[0]].push(mapper(sub));
			} else formErrors.push(mapper(sub));
			return {
				formErrors,
				fieldErrors
			};
		}
		function formatError(error, mapper = (issue) => issue.message) {
			const fieldErrors = { _errors: [] };
			const processError = (error, path = []) => {
				for (const issue of error.issues) if (issue.code === "invalid_union" && issue.errors.length) issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
				else if (issue.code === "invalid_key") processError({ issues: issue.issues }, [...path, ...issue.path]);
				else if (issue.code === "invalid_element") processError({ issues: issue.issues }, [...path, ...issue.path]);
				else {
					const fullpath = [...path, ...issue.path];
					if (fullpath.length === 0) fieldErrors._errors.push(mapper(issue));
					else {
						let curr = fieldErrors;
						let i = 0;
						while (i < fullpath.length) {
							const el = fullpath[i];
							if (!(i === fullpath.length - 1)) curr[el] = curr[el] || { _errors: [] };
							else {
								curr[el] = curr[el] || { _errors: [] };
								curr[el]._errors.push(mapper(issue));
							}
							curr = curr[el];
							i++;
						}
					}
				}
			};
			processError(error);
			return fieldErrors;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/parse.js
		const _parse = (_Err) => (schema, value, _ctx, _params) => {
			const ctx = _ctx ? {
				..._ctx,
				async: false
			} : { async: false };
			const result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) throw new $ZodAsyncError();
			if (result.issues.length) {
				const e = new ((_params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
				captureStackTrace(e, _params?.callee);
				throw e;
			}
			return result.value;
		};
		const _parseAsync = (_Err) => async (schema, value, _ctx, params) => {
			const ctx = _ctx ? {
				..._ctx,
				async: true
			} : { async: true };
			let result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) result = await result;
			if (result.issues.length) {
				const e = new ((params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
				captureStackTrace(e, params?.callee);
				throw e;
			}
			return result.value;
		};
		const _safeParse = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				async: false
			} : { async: false };
			const result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) throw new $ZodAsyncError();
			return result.issues.length ? {
				success: false,
				error: new (_Err ?? $ZodError)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			} : {
				success: true,
				data: result.value
			};
		};
		const safeParse$1 = /* @__PURE__*/ _safeParse($ZodRealError);
		const _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				async: true
			} : { async: true };
			let result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) result = await result;
			return result.issues.length ? {
				success: false,
				error: new _Err(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			} : {
				success: true,
				data: result.value
			};
		};
		const safeParseAsync$1 = /* @__PURE__*/ _safeParseAsync($ZodRealError);
		const _encode = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _parse(_Err)(schema, value, ctx);
		};
		const _decode = (_Err) => (schema, value, _ctx) => {
			return _parse(_Err)(schema, value, _ctx);
		};
		const _encodeAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _parseAsync(_Err)(schema, value, ctx);
		};
		const _decodeAsync = (_Err) => async (schema, value, _ctx) => {
			return _parseAsync(_Err)(schema, value, _ctx);
		};
		const _safeEncode = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _safeParse(_Err)(schema, value, ctx);
		};
		const _safeDecode = (_Err) => (schema, value, _ctx) => {
			return _safeParse(_Err)(schema, value, _ctx);
		};
		const _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _safeParseAsync(_Err)(schema, value, ctx);
		};
		const _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
			return _safeParseAsync(_Err)(schema, value, _ctx);
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/regexes.js
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link cuid2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const cuid = /^[cC][0-9a-z]{6,}$/;
		const cuid2 = /^[0-9a-z]+$/;
		const ulid = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;
		const xid = /^[0-9a-vA-V]{20}$/;
		const ksuid = /^[A-Za-z0-9]{27}$/;
		const nanoid = /^[a-zA-Z0-9_-]{21}$/;
		/** ISO 8601-1 duration regex. Does not support the 8601-2 extensions like negative durations or fractional/negative components. */
		const duration$1 = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
		/** A regex for any UUID-like identifier: 8-4-4-4-12 hex pattern */
		const guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
		/** Returns a regex for validating an RFC 9562/4122 UUID.
		*
		* @param version Optionally specify a version 1-8. If no version is specified, all versions are supported. */
		const uuid = (version) => {
			if (!version) return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
			return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
		};
		/** Practical email validation */
		const email = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
		const _emoji$1 = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
		function emoji() {
			return new RegExp(_emoji$1, "u");
		}
		const ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
		const ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
		const cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
		const cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::|([0-9a-fA-F]{1,4})?::([0-9a-fA-F]{1,4}:?){0,6})\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
		const base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
		const base64url = /^[A-Za-z0-9_-]*$/;
		const httpProtocol = /^https?$/;
		const e164 = /^\+[1-9]\d{6,14}$/;
		const dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
		const date$1 = /*@__PURE__*/ new RegExp(`^${dateSource}$`);
		function timeSource(args) {
			const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
			return typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
		}
		function time$1(args) {
			return new RegExp(`^${timeSource(args)}$`);
		}
		function datetime$1(args) {
			const time = timeSource({ precision: args.precision });
			const opts = ["Z"];
			if (args.local) opts.push("");
			if (args.offset) opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
			const timeRegex = `${time}(?:${opts.join("|")})`;
			return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
		}
		const string$1 = (params) => {
			const regex = params ? `[\\s\\S]{${params?.minimum ?? 0},${params?.maximum ?? ""}}` : `[\\s\\S]*`;
			return new RegExp(`^${regex}$`);
		};
		const integer = /^-?\d+$/;
		const number$1 = /^-?\d+(?:\.\d+)?$/;
		const boolean$1 = /^(?:true|false)$/i;
		const lowercase = /^[^A-Z]*$/;
		const uppercase = /^[^a-z]*$/;
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/checks.js
		const $ZodCheck = /*@__PURE__*/ $constructor("$ZodCheck", (inst, def) => {
			var _a;
			inst._zod ?? (inst._zod = {});
			inst._zod.def = def;
			(_a = inst._zod).onattach ?? (_a.onattach = []);
		});
		const numericOriginMap = {
			number: "number",
			bigint: "bigint",
			object: "date"
		};
		const $ZodCheckLessThan = /*@__PURE__*/ $constructor("$ZodCheckLessThan", (inst, def) => {
			$ZodCheck.init(inst, def);
			const origin = numericOriginMap[typeof def.value];
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				const curr = (def.inclusive ? bag.maximum : bag.exclusiveMaximum) ?? Number.POSITIVE_INFINITY;
				if (def.value < curr) if (def.inclusive) bag.maximum = def.value;
				else bag.exclusiveMaximum = def.value;
			});
			inst._zod.check = (payload) => {
				if (def.inclusive ? payload.value <= def.value : payload.value < def.value) return;
				payload.issues.push({
					origin,
					code: "too_big",
					maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
					input: payload.value,
					inclusive: def.inclusive,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckGreaterThan = /*@__PURE__*/ $constructor("$ZodCheckGreaterThan", (inst, def) => {
			$ZodCheck.init(inst, def);
			const origin = numericOriginMap[typeof def.value];
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				const curr = (def.inclusive ? bag.minimum : bag.exclusiveMinimum) ?? Number.NEGATIVE_INFINITY;
				if (def.value > curr) if (def.inclusive) bag.minimum = def.value;
				else bag.exclusiveMinimum = def.value;
			});
			inst._zod.check = (payload) => {
				if (def.inclusive ? payload.value >= def.value : payload.value > def.value) return;
				payload.issues.push({
					origin,
					code: "too_small",
					minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
					input: payload.value,
					inclusive: def.inclusive,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckMultipleOf = /*@__PURE__*/ $constructor("$ZodCheckMultipleOf", (inst, def) => {
			$ZodCheck.init(inst, def);
			inst._zod.onattach.push((inst) => {
				var _a;
				(_a = inst._zod.bag).multipleOf ?? (_a.multipleOf = def.value);
			});
			inst._zod.check = (payload) => {
				if (typeof payload.value !== typeof def.value) throw new Error("Cannot mix number and bigint in multiple_of check.");
				if (typeof payload.value === "bigint" ? payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0) return;
				payload.issues.push({
					origin: typeof payload.value,
					code: "not_multiple_of",
					divisor: def.value,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckNumberFormat = /*@__PURE__*/ $constructor("$ZodCheckNumberFormat", (inst, def) => {
			$ZodCheck.init(inst, def);
			def.format = def.format || "float64";
			const isInt = def.format?.includes("int");
			const origin = isInt ? "int" : "number";
			const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.format = def.format;
				bag.minimum = minimum;
				bag.maximum = maximum;
				if (isInt) bag.pattern = integer;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				if (isInt) {
					if (!Number.isInteger(input)) {
						payload.issues.push({
							expected: origin,
							format: def.format,
							code: "invalid_type",
							continue: false,
							input,
							inst
						});
						return;
					}
					if (!Number.isSafeInteger(input)) {
						if (input > 0) payload.issues.push({
							input,
							code: "too_big",
							maximum: Number.MAX_SAFE_INTEGER,
							note: "Integers must be within the safe integer range.",
							inst,
							origin,
							inclusive: true,
							continue: !def.abort
						});
						else payload.issues.push({
							input,
							code: "too_small",
							minimum: Number.MIN_SAFE_INTEGER,
							note: "Integers must be within the safe integer range.",
							inst,
							origin,
							inclusive: true,
							continue: !def.abort
						});
						return;
					}
				}
				if (input < minimum) payload.issues.push({
					origin: "number",
					input,
					code: "too_small",
					minimum,
					inclusive: true,
					inst,
					continue: !def.abort
				});
				if (input > maximum) payload.issues.push({
					origin: "number",
					input,
					code: "too_big",
					maximum,
					inclusive: true,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckMaxLength = /*@__PURE__*/ $constructor("$ZodCheckMaxLength", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const curr = inst._zod.bag.maximum ?? Number.POSITIVE_INFINITY;
				if (def.maximum < curr) inst._zod.bag.maximum = def.maximum;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				if (input.length <= def.maximum) return;
				const origin = getLengthableOrigin(input);
				payload.issues.push({
					origin,
					code: "too_big",
					maximum: def.maximum,
					inclusive: true,
					input,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckMinLength = /*@__PURE__*/ $constructor("$ZodCheckMinLength", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const curr = inst._zod.bag.minimum ?? Number.NEGATIVE_INFINITY;
				if (def.minimum > curr) inst._zod.bag.minimum = def.minimum;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				if (input.length >= def.minimum) return;
				const origin = getLengthableOrigin(input);
				payload.issues.push({
					origin,
					code: "too_small",
					minimum: def.minimum,
					inclusive: true,
					input,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckLengthEquals = /*@__PURE__*/ $constructor("$ZodCheckLengthEquals", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.minimum = def.length;
				bag.maximum = def.length;
				bag.length = def.length;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				const length = input.length;
				if (length === def.length) return;
				const origin = getLengthableOrigin(input);
				const tooBig = length > def.length;
				payload.issues.push({
					origin,
					...tooBig ? {
						code: "too_big",
						maximum: def.length
					} : {
						code: "too_small",
						minimum: def.length
					},
					inclusive: true,
					exact: true,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckStringFormat = /*@__PURE__*/ $constructor("$ZodCheckStringFormat", (inst, def) => {
			var _a, _b;
			$ZodCheck.init(inst, def);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.format = def.format;
				if (def.pattern) {
					bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
					bag.patterns.add(def.pattern);
				}
			});
			if (def.pattern) (_a = inst._zod).check ?? (_a.check = (payload) => {
				def.pattern.lastIndex = 0;
				if (def.pattern.test(payload.value)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: def.format,
					input: payload.value,
					...def.pattern ? { pattern: def.pattern.toString() } : {},
					inst,
					continue: !def.abort
				});
			});
			else (_b = inst._zod).check ?? (_b.check = () => {});
		});
		const $ZodCheckRegex = /*@__PURE__*/ $constructor("$ZodCheckRegex", (inst, def) => {
			$ZodCheckStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				def.pattern.lastIndex = 0;
				if (def.pattern.test(payload.value)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "regex",
					input: payload.value,
					pattern: def.pattern.toString(),
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckLowerCase = /*@__PURE__*/ $constructor("$ZodCheckLowerCase", (inst, def) => {
			def.pattern ?? (def.pattern = lowercase);
			$ZodCheckStringFormat.init(inst, def);
		});
		const $ZodCheckUpperCase = /*@__PURE__*/ $constructor("$ZodCheckUpperCase", (inst, def) => {
			def.pattern ?? (def.pattern = uppercase);
			$ZodCheckStringFormat.init(inst, def);
		});
		const $ZodCheckIncludes = /*@__PURE__*/ $constructor("$ZodCheckIncludes", (inst, def) => {
			$ZodCheck.init(inst, def);
			const escapedRegex = escapeRegex(def.includes);
			const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position}}${escapedRegex}` : escapedRegex);
			def.pattern = pattern;
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.includes(def.includes, def.position)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "includes",
					includes: def.includes,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckStartsWith = /*@__PURE__*/ $constructor("$ZodCheckStartsWith", (inst, def) => {
			$ZodCheck.init(inst, def);
			const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
			def.pattern ?? (def.pattern = pattern);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.startsWith(def.prefix)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "starts_with",
					prefix: def.prefix,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckEndsWith = /*@__PURE__*/ $constructor("$ZodCheckEndsWith", (inst, def) => {
			$ZodCheck.init(inst, def);
			const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
			def.pattern ?? (def.pattern = pattern);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.endsWith(def.suffix)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "ends_with",
					suffix: def.suffix,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckOverwrite = /*@__PURE__*/ $constructor("$ZodCheckOverwrite", (inst, def) => {
			$ZodCheck.init(inst, def);
			inst._zod.check = (payload) => {
				payload.value = def.tx(payload.value);
			};
		});
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/doc.js
		var Doc = class {
			constructor(args = []) {
				this.content = [];
				this.indent = 0;
				if (this) this.args = args;
			}
			indented(fn) {
				this.indent += 1;
				fn(this);
				this.indent -= 1;
			}
			write(arg) {
				if (typeof arg === "function") {
					arg(this, { execution: "sync" });
					arg(this, { execution: "async" });
					return;
				}
				const lines = arg.split("\n").filter((x) => x);
				const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
				const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
				for (const line of dedented) this.content.push(line);
			}
			compile() {
				const F = Function;
				const args = this?.args;
				const lines = [...(this?.content ?? [``]).map((x) => `  ${x}`)];
				return new F(...args, lines.join("\n"));
			}
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/versions.js
		const version = {
			major: 4,
			minor: 4,
			patch: 3
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/schemas.js
		const $ZodType = /*@__PURE__*/ $constructor("$ZodType", (inst, def) => {
			var _a;
			inst ?? (inst = {});
			inst._zod.def = def;
			inst._zod.bag = inst._zod.bag || {};
			inst._zod.version = version;
			const checks = [...inst._zod.def.checks ?? []];
			if (inst._zod.traits.has("$ZodCheck")) checks.unshift(inst);
			for (const ch of checks) for (const fn of ch._zod.onattach) fn(inst);
			if (checks.length === 0) {
				(_a = inst._zod).deferred ?? (_a.deferred = []);
				inst._zod.deferred?.push(() => {
					inst._zod.run = inst._zod.parse;
				});
			} else {
				const runChecks = (payload, checks, ctx) => {
					let isAborted = aborted(payload);
					let asyncResult;
					for (const ch of checks) {
						if (ch._zod.def.when) {
							if (explicitlyAborted(payload)) continue;
							if (!ch._zod.def.when(payload)) continue;
						} else if (isAborted) continue;
						const currLen = payload.issues.length;
						const _ = ch._zod.check(payload);
						if (_ instanceof Promise && ctx?.async === false) throw new $ZodAsyncError();
						if (asyncResult || _ instanceof Promise) asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
							await _;
							if (payload.issues.length === currLen) return;
							if (!isAborted) isAborted = aborted(payload, currLen);
						});
						else {
							if (payload.issues.length === currLen) continue;
							if (!isAborted) isAborted = aborted(payload, currLen);
						}
					}
					if (asyncResult) return asyncResult.then(() => {
						return payload;
					});
					return payload;
				};
				const handleCanaryResult = (canary, payload, ctx) => {
					if (aborted(canary)) {
						canary.aborted = true;
						return canary;
					}
					const checkResult = runChecks(payload, checks, ctx);
					if (checkResult instanceof Promise) {
						if (ctx.async === false) throw new $ZodAsyncError();
						return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
					}
					return inst._zod.parse(checkResult, ctx);
				};
				inst._zod.run = (payload, ctx) => {
					if (ctx.skipChecks) return inst._zod.parse(payload, ctx);
					if (ctx.direction === "backward") {
						const canary = inst._zod.parse({
							value: payload.value,
							issues: []
						}, {
							...ctx,
							skipChecks: true
						});
						if (canary instanceof Promise) return canary.then((canary) => {
							return handleCanaryResult(canary, payload, ctx);
						});
						return handleCanaryResult(canary, payload, ctx);
					}
					const result = inst._zod.parse(payload, ctx);
					if (result instanceof Promise) {
						if (ctx.async === false) throw new $ZodAsyncError();
						return result.then((result) => runChecks(result, checks, ctx));
					}
					return runChecks(result, checks, ctx);
				};
			}
			defineLazy(inst, "~standard", () => ({
				validate: (value) => {
					try {
						const r = safeParse$1(inst, value);
						return r.success ? { value: r.data } : { issues: r.error?.issues };
					} catch (_) {
						return safeParseAsync$1(inst, value).then((r) => r.success ? { value: r.data } : { issues: r.error?.issues });
					}
				},
				vendor: "zod",
				version: 1
			}));
		});
		const $ZodString = /*@__PURE__*/ $constructor("$ZodString", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.pattern = [...inst?._zod.bag?.patterns ?? []].pop() ?? string$1(inst._zod.bag);
			inst._zod.parse = (payload, _) => {
				if (def.coerce) try {
					payload.value = String(payload.value);
				} catch (_) {}
				if (typeof payload.value === "string") return payload;
				payload.issues.push({
					expected: "string",
					code: "invalid_type",
					input: payload.value,
					inst
				});
				return payload;
			};
		});
		const $ZodStringFormat = /*@__PURE__*/ $constructor("$ZodStringFormat", (inst, def) => {
			$ZodCheckStringFormat.init(inst, def);
			$ZodString.init(inst, def);
		});
		const $ZodGUID = /*@__PURE__*/ $constructor("$ZodGUID", (inst, def) => {
			def.pattern ?? (def.pattern = guid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodUUID = /*@__PURE__*/ $constructor("$ZodUUID", (inst, def) => {
			if (def.version) {
				const v = {
					v1: 1,
					v2: 2,
					v3: 3,
					v4: 4,
					v5: 5,
					v6: 6,
					v7: 7,
					v8: 8
				}[def.version];
				if (v === void 0) throw new Error(`Invalid UUID version: "${def.version}"`);
				def.pattern ?? (def.pattern = uuid(v));
			} else def.pattern ?? (def.pattern = uuid());
			$ZodStringFormat.init(inst, def);
		});
		const $ZodEmail = /*@__PURE__*/ $constructor("$ZodEmail", (inst, def) => {
			def.pattern ?? (def.pattern = email);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodURL = /*@__PURE__*/ $constructor("$ZodURL", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				try {
					const trimmed = payload.value.trim();
					if (!def.normalize && def.protocol?.source === httpProtocol.source) {
						if (!/^https?:\/\//i.test(trimmed)) {
							payload.issues.push({
								code: "invalid_format",
								format: "url",
								note: "Invalid URL format",
								input: payload.value,
								inst,
								continue: !def.abort
							});
							return;
						}
					}
					const url = new URL(trimmed);
					if (def.hostname) {
						def.hostname.lastIndex = 0;
						if (!def.hostname.test(url.hostname)) payload.issues.push({
							code: "invalid_format",
							format: "url",
							note: "Invalid hostname",
							pattern: def.hostname.source,
							input: payload.value,
							inst,
							continue: !def.abort
						});
					}
					if (def.protocol) {
						def.protocol.lastIndex = 0;
						if (!def.protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol)) payload.issues.push({
							code: "invalid_format",
							format: "url",
							note: "Invalid protocol",
							pattern: def.protocol.source,
							input: payload.value,
							inst,
							continue: !def.abort
						});
					}
					if (def.normalize) payload.value = url.href;
					else payload.value = trimmed;
					return;
				} catch (_) {
					payload.issues.push({
						code: "invalid_format",
						format: "url",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		const $ZodEmoji = /*@__PURE__*/ $constructor("$ZodEmoji", (inst, def) => {
			def.pattern ?? (def.pattern = emoji());
			$ZodStringFormat.init(inst, def);
		});
		const $ZodNanoID = /*@__PURE__*/ $constructor("$ZodNanoID", (inst, def) => {
			def.pattern ?? (def.pattern = nanoid);
			$ZodStringFormat.init(inst, def);
		});
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link $ZodCUID2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const $ZodCUID = /*@__PURE__*/ $constructor("$ZodCUID", (inst, def) => {
			def.pattern ?? (def.pattern = cuid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodCUID2 = /*@__PURE__*/ $constructor("$ZodCUID2", (inst, def) => {
			def.pattern ?? (def.pattern = cuid2);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodULID = /*@__PURE__*/ $constructor("$ZodULID", (inst, def) => {
			def.pattern ?? (def.pattern = ulid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodXID = /*@__PURE__*/ $constructor("$ZodXID", (inst, def) => {
			def.pattern ?? (def.pattern = xid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodKSUID = /*@__PURE__*/ $constructor("$ZodKSUID", (inst, def) => {
			def.pattern ?? (def.pattern = ksuid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODateTime = /*@__PURE__*/ $constructor("$ZodISODateTime", (inst, def) => {
			def.pattern ?? (def.pattern = datetime$1(def));
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODate = /*@__PURE__*/ $constructor("$ZodISODate", (inst, def) => {
			def.pattern ?? (def.pattern = date$1);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISOTime = /*@__PURE__*/ $constructor("$ZodISOTime", (inst, def) => {
			def.pattern ?? (def.pattern = time$1(def));
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODuration = /*@__PURE__*/ $constructor("$ZodISODuration", (inst, def) => {
			def.pattern ?? (def.pattern = duration$1);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodIPv4 = /*@__PURE__*/ $constructor("$ZodIPv4", (inst, def) => {
			def.pattern ?? (def.pattern = ipv4);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.format = `ipv4`;
		});
		const $ZodIPv6 = /*@__PURE__*/ $constructor("$ZodIPv6", (inst, def) => {
			def.pattern ?? (def.pattern = ipv6);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.format = `ipv6`;
			inst._zod.check = (payload) => {
				try {
					new URL(`http://[${payload.value}]`);
				} catch {
					payload.issues.push({
						code: "invalid_format",
						format: "ipv6",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		const $ZodCIDRv4 = /*@__PURE__*/ $constructor("$ZodCIDRv4", (inst, def) => {
			def.pattern ?? (def.pattern = cidrv4);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodCIDRv6 = /*@__PURE__*/ $constructor("$ZodCIDRv6", (inst, def) => {
			def.pattern ?? (def.pattern = cidrv6);
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				const parts = payload.value.split("/");
				try {
					if (parts.length !== 2) throw new Error();
					const [address, prefix] = parts;
					if (!prefix) throw new Error();
					const prefixNum = Number(prefix);
					if (`${prefixNum}` !== prefix) throw new Error();
					if (prefixNum < 0 || prefixNum > 128) throw new Error();
					new URL(`http://[${address}]`);
				} catch {
					payload.issues.push({
						code: "invalid_format",
						format: "cidrv6",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		function isValidBase64(data) {
			if (data === "") return true;
			if (/\s/.test(data)) return false;
			if (data.length % 4 !== 0) return false;
			try {
				atob(data);
				return true;
			} catch {
				return false;
			}
		}
		const $ZodBase64 = /*@__PURE__*/ $constructor("$ZodBase64", (inst, def) => {
			def.pattern ?? (def.pattern = base64);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.contentEncoding = "base64";
			inst._zod.check = (payload) => {
				if (isValidBase64(payload.value)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "base64",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		function isValidBase64URL(data) {
			if (!base64url.test(data)) return false;
			const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
			return isValidBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
		}
		const $ZodBase64URL = /*@__PURE__*/ $constructor("$ZodBase64URL", (inst, def) => {
			def.pattern ?? (def.pattern = base64url);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.contentEncoding = "base64url";
			inst._zod.check = (payload) => {
				if (isValidBase64URL(payload.value)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "base64url",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodE164 = /*@__PURE__*/ $constructor("$ZodE164", (inst, def) => {
			def.pattern ?? (def.pattern = e164);
			$ZodStringFormat.init(inst, def);
		});
		function isValidJWT(token, algorithm = null) {
			try {
				const tokensParts = token.split(".");
				if (tokensParts.length !== 3) return false;
				const [header] = tokensParts;
				if (!header) return false;
				const parsedHeader = JSON.parse(atob(header));
				if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT") return false;
				if (!parsedHeader.alg) return false;
				if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm)) return false;
				return true;
			} catch {
				return false;
			}
		}
		const $ZodJWT = /*@__PURE__*/ $constructor("$ZodJWT", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				if (isValidJWT(payload.value, def.alg)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "jwt",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodNumber = /*@__PURE__*/ $constructor("$ZodNumber", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.pattern = inst._zod.bag.pattern ?? number$1;
			inst._zod.parse = (payload, _ctx) => {
				if (def.coerce) try {
					payload.value = Number(payload.value);
				} catch (_) {}
				const input = payload.value;
				if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) return payload;
				const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? "Infinity" : void 0 : void 0;
				payload.issues.push({
					expected: "number",
					code: "invalid_type",
					input,
					inst,
					...received ? { received } : {}
				});
				return payload;
			};
		});
		const $ZodNumberFormat = /*@__PURE__*/ $constructor("$ZodNumberFormat", (inst, def) => {
			$ZodCheckNumberFormat.init(inst, def);
			$ZodNumber.init(inst, def);
		});
		const $ZodBoolean = /*@__PURE__*/ $constructor("$ZodBoolean", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.pattern = boolean$1;
			inst._zod.parse = (payload, _ctx) => {
				if (def.coerce) try {
					payload.value = Boolean(payload.value);
				} catch (_) {}
				const input = payload.value;
				if (typeof input === "boolean") return payload;
				payload.issues.push({
					expected: "boolean",
					code: "invalid_type",
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodUnknown = /*@__PURE__*/ $constructor("$ZodUnknown", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload) => payload;
		});
		const $ZodNever = /*@__PURE__*/ $constructor("$ZodNever", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, _ctx) => {
				payload.issues.push({
					expected: "never",
					code: "invalid_type",
					input: payload.value,
					inst
				});
				return payload;
			};
		});
		function handleArrayResult(result, final, index) {
			if (result.issues.length) final.issues.push(...prefixIssues(index, result.issues));
			final.value[index] = result.value;
		}
		const $ZodArray = /*@__PURE__*/ $constructor("$ZodArray", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				if (!Array.isArray(input)) {
					payload.issues.push({
						expected: "array",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				payload.value = Array(input.length);
				const proms = [];
				for (let i = 0; i < input.length; i++) {
					const item = input[i];
					const result = def.element._zod.run({
						value: item,
						issues: []
					}, ctx);
					if (result instanceof Promise) proms.push(result.then((result) => handleArrayResult(result, payload, i)));
					else handleArrayResult(result, payload, i);
				}
				if (proms.length) return Promise.all(proms).then(() => payload);
				return payload;
			};
		});
		function handlePropertyResult(result, final, key, input, isOptionalIn, isOptionalOut) {
			const isPresent = key in input;
			if (result.issues.length) {
				if (isOptionalIn && isOptionalOut && !isPresent) return;
				final.issues.push(...prefixIssues(key, result.issues));
			}
			if (!isPresent && !isOptionalIn) {
				if (!result.issues.length) final.issues.push({
					code: "invalid_type",
					expected: "nonoptional",
					input: void 0,
					path: [key]
				});
				return;
			}
			if (result.value === void 0) {
				if (isPresent) final.value[key] = void 0;
			} else final.value[key] = result.value;
		}
		function normalizeDef(def) {
			const keys = Object.keys(def.shape);
			for (const k of keys) if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) throw new Error(`Invalid element at key "${k}": expected a Zod schema`);
			const okeys = optionalKeys(def.shape);
			return {
				...def,
				keys,
				keySet: new Set(keys),
				numKeys: keys.length,
				optionalKeys: new Set(okeys)
			};
		}
		function handleCatchall(proms, input, payload, ctx, def, inst) {
			const unrecognized = [];
			const keySet = def.keySet;
			const _catchall = def.catchall._zod;
			const t = _catchall.def.type;
			const isOptionalIn = _catchall.optin === "optional";
			const isOptionalOut = _catchall.optout === "optional";
			for (const key in input) {
				if (key === "__proto__") continue;
				if (keySet.has(key)) continue;
				if (t === "never") {
					unrecognized.push(key);
					continue;
				}
				const r = _catchall.run({
					value: input[key],
					issues: []
				}, ctx);
				if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
				else handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
			}
			if (unrecognized.length) payload.issues.push({
				code: "unrecognized_keys",
				keys: unrecognized,
				input,
				inst
			});
			if (!proms.length) return payload;
			return Promise.all(proms).then(() => {
				return payload;
			});
		}
		const $ZodObject = /*@__PURE__*/ $constructor("$ZodObject", (inst, def) => {
			$ZodType.init(inst, def);
			if (!Object.getOwnPropertyDescriptor(def, "shape")?.get) {
				const sh = def.shape;
				Object.defineProperty(def, "shape", { get: () => {
					const newSh = { ...sh };
					Object.defineProperty(def, "shape", { value: newSh });
					return newSh;
				} });
			}
			const _normalized = cached(() => normalizeDef(def));
			defineLazy(inst._zod, "propValues", () => {
				const shape = def.shape;
				const propValues = {};
				for (const key in shape) {
					const field = shape[key]._zod;
					if (field.values) {
						propValues[key] ?? (propValues[key] = /* @__PURE__ */ new Set());
						for (const v of field.values) propValues[key].add(v);
					}
				}
				return propValues;
			});
			const isObject$1 = isObject;
			const catchall = def.catchall;
			let value;
			inst._zod.parse = (payload, ctx) => {
				value ?? (value = _normalized.value);
				const input = payload.value;
				if (!isObject$1(input)) {
					payload.issues.push({
						expected: "object",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				payload.value = {};
				const proms = [];
				const shape = value.shape;
				for (const key of value.keys) {
					const el = shape[key];
					const isOptionalIn = el._zod.optin === "optional";
					const isOptionalOut = el._zod.optout === "optional";
					const r = el._zod.run({
						value: input[key],
						issues: []
					}, ctx);
					if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
					else handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
				}
				if (!catchall) return proms.length ? Promise.all(proms).then(() => payload) : payload;
				return handleCatchall(proms, input, payload, ctx, _normalized.value, inst);
			};
		});
		const $ZodObjectJIT = /*@__PURE__*/ $constructor("$ZodObjectJIT", (inst, def) => {
			$ZodObject.init(inst, def);
			const superParse = inst._zod.parse;
			const _normalized = cached(() => normalizeDef(def));
			const generateFastpass = (shape) => {
				const doc = new Doc([
					"shape",
					"payload",
					"ctx"
				]);
				const normalized = _normalized.value;
				const parseStr = (key) => {
					const k = esc(key);
					return `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
				};
				doc.write(`const input = payload.value;`);
				const ids = Object.create(null);
				let counter = 0;
				for (const key of normalized.keys) ids[key] = `key_${counter++}`;
				doc.write(`const newResult = {};`);
				for (const key of normalized.keys) {
					const id = ids[key];
					const k = esc(key);
					const schema = shape[key];
					const isOptionalIn = schema?._zod?.optin === "optional";
					const isOptionalOut = schema?._zod?.optout === "optional";
					doc.write(`const ${id} = ${parseStr(key)};`);
					if (isOptionalIn && isOptionalOut) doc.write(`
        if (${id}.issues.length) {
          if (${k} in input) {
            payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
              ...iss,
              path: iss.path ? [${k}, ...iss.path] : [${k}]
            })));
          }
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
					else if (!isOptionalIn) doc.write(`
        const ${id}_present = ${k} in input;
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
        }

        if (${id}_present) {
          if (${id}.value === undefined) {
            newResult[${k}] = undefined;
          } else {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
					else doc.write(`
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
				}
				doc.write(`payload.value = newResult;`);
				doc.write(`return payload;`);
				const fn = doc.compile();
				return (payload, ctx) => fn(shape, payload, ctx);
			};
			let fastpass;
			const isObject$2 = isObject;
			const jit = !globalConfig.jitless;
			const fastEnabled = jit && allowsEval.value;
			const catchall = def.catchall;
			let value;
			inst._zod.parse = (payload, ctx) => {
				value ?? (value = _normalized.value);
				const input = payload.value;
				if (!isObject$2(input)) {
					payload.issues.push({
						expected: "object",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
					if (!fastpass) fastpass = generateFastpass(def.shape);
					payload = fastpass(payload, ctx);
					if (!catchall) return payload;
					return handleCatchall([], input, payload, ctx, value, inst);
				}
				return superParse(payload, ctx);
			};
		});
		function handleUnionResults(results, final, inst, ctx) {
			for (const result of results) if (result.issues.length === 0) {
				final.value = result.value;
				return final;
			}
			const nonaborted = results.filter((r) => !aborted(r));
			if (nonaborted.length === 1) {
				final.value = nonaborted[0].value;
				return nonaborted[0];
			}
			final.issues.push({
				code: "invalid_union",
				input: final.value,
				inst,
				errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			});
			return final;
		}
		const $ZodUnion = /*@__PURE__*/ $constructor("$ZodUnion", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "optin", () => def.options.some((o) => o._zod.optin === "optional") ? "optional" : void 0);
			defineLazy(inst._zod, "optout", () => def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
			defineLazy(inst._zod, "values", () => {
				if (def.options.every((o) => o._zod.values)) return new Set(def.options.flatMap((option) => Array.from(option._zod.values)));
			});
			defineLazy(inst._zod, "pattern", () => {
				if (def.options.every((o) => o._zod.pattern)) {
					const patterns = def.options.map((o) => o._zod.pattern);
					return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
				}
			});
			const first = def.options.length === 1 ? def.options[0]._zod.run : null;
			inst._zod.parse = (payload, ctx) => {
				if (first) return first(payload, ctx);
				let async = false;
				const results = [];
				for (const option of def.options) {
					const result = option._zod.run({
						value: payload.value,
						issues: []
					}, ctx);
					if (result instanceof Promise) {
						results.push(result);
						async = true;
					} else {
						if (result.issues.length === 0) return result;
						results.push(result);
					}
				}
				if (!async) return handleUnionResults(results, payload, inst, ctx);
				return Promise.all(results).then((results) => {
					return handleUnionResults(results, payload, inst, ctx);
				});
			};
		});
		const $ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("$ZodDiscriminatedUnion", (inst, def) => {
			def.inclusive = false;
			$ZodUnion.init(inst, def);
			const _super = inst._zod.parse;
			defineLazy(inst._zod, "propValues", () => {
				const propValues = {};
				for (const option of def.options) {
					const pv = option._zod.propValues;
					if (!pv || Object.keys(pv).length === 0) throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(option)}"`);
					for (const [k, v] of Object.entries(pv)) {
						if (!propValues[k]) propValues[k] = /* @__PURE__ */ new Set();
						for (const val of v) propValues[k].add(val);
					}
				}
				return propValues;
			});
			const disc = cached(() => {
				const opts = def.options;
				const map = /* @__PURE__ */ new Map();
				for (const o of opts) {
					const values = o._zod.propValues?.[def.discriminator];
					if (!values || values.size === 0) throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(o)}"`);
					for (const v of values) {
						if (map.has(v)) throw new Error(`Duplicate discriminator value "${String(v)}"`);
						map.set(v, o);
					}
				}
				return map;
			});
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				if (!isObject(input)) {
					payload.issues.push({
						code: "invalid_type",
						expected: "object",
						input,
						inst
					});
					return payload;
				}
				const opt = disc.value.get(input?.[def.discriminator]);
				if (opt) return opt._zod.run(payload, ctx);
				if (def.unionFallback || ctx.direction === "backward") return _super(payload, ctx);
				payload.issues.push({
					code: "invalid_union",
					errors: [],
					note: "No matching discriminator",
					discriminator: def.discriminator,
					options: Array.from(disc.value.keys()),
					input,
					path: [def.discriminator],
					inst
				});
				return payload;
			};
		});
		const $ZodIntersection = /*@__PURE__*/ $constructor("$ZodIntersection", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				const left = def.left._zod.run({
					value: input,
					issues: []
				}, ctx);
				const right = def.right._zod.run({
					value: input,
					issues: []
				}, ctx);
				if (left instanceof Promise || right instanceof Promise) return Promise.all([left, right]).then(([left, right]) => {
					return handleIntersectionResults(payload, left, right);
				});
				return handleIntersectionResults(payload, left, right);
			};
		});
		function mergeValues(a, b) {
			if (a === b) return {
				valid: true,
				data: a
			};
			if (a instanceof Date && b instanceof Date && +a === +b) return {
				valid: true,
				data: a
			};
			if (isPlainObject(a) && isPlainObject(b)) {
				const bKeys = Object.keys(b);
				const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
				const newObj = {
					...a,
					...b
				};
				for (const key of sharedKeys) {
					const sharedValue = mergeValues(a[key], b[key]);
					if (!sharedValue.valid) return {
						valid: false,
						mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
					};
					newObj[key] = sharedValue.data;
				}
				return {
					valid: true,
					data: newObj
				};
			}
			if (Array.isArray(a) && Array.isArray(b)) {
				if (a.length !== b.length) return {
					valid: false,
					mergeErrorPath: []
				};
				const newArray = [];
				for (let index = 0; index < a.length; index++) {
					const itemA = a[index];
					const itemB = b[index];
					const sharedValue = mergeValues(itemA, itemB);
					if (!sharedValue.valid) return {
						valid: false,
						mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
					};
					newArray.push(sharedValue.data);
				}
				return {
					valid: true,
					data: newArray
				};
			}
			return {
				valid: false,
				mergeErrorPath: []
			};
		}
		function handleIntersectionResults(result, left, right) {
			const unrecKeys = /* @__PURE__ */ new Map();
			let unrecIssue;
			for (const iss of left.issues) if (iss.code === "unrecognized_keys") {
				unrecIssue ?? (unrecIssue = iss);
				for (const k of iss.keys) {
					if (!unrecKeys.has(k)) unrecKeys.set(k, {});
					unrecKeys.get(k).l = true;
				}
			} else result.issues.push(iss);
			for (const iss of right.issues) if (iss.code === "unrecognized_keys") for (const k of iss.keys) {
				if (!unrecKeys.has(k)) unrecKeys.set(k, {});
				unrecKeys.get(k).r = true;
			}
			else result.issues.push(iss);
			const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
			if (bothKeys.length && unrecIssue) result.issues.push({
				...unrecIssue,
				keys: bothKeys
			});
			if (aborted(result)) return result;
			const merged = mergeValues(left.value, right.value);
			if (!merged.valid) throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
			result.value = merged.data;
			return result;
		}
		const $ZodRecord = /*@__PURE__*/ $constructor("$ZodRecord", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				if (!isPlainObject(input)) {
					payload.issues.push({
						expected: "record",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				const proms = [];
				const values = def.keyType._zod.values;
				if (values) {
					payload.value = {};
					const recordKeys = /* @__PURE__ */ new Set();
					for (const key of values) if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
						recordKeys.add(typeof key === "number" ? key.toString() : key);
						const keyResult = def.keyType._zod.run({
							value: key,
							issues: []
						}, ctx);
						if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
						if (keyResult.issues.length) {
							payload.issues.push({
								code: "invalid_key",
								origin: "record",
								issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
								input: key,
								path: [key],
								inst
							});
							continue;
						}
						const outKey = keyResult.value;
						const result = def.valueType._zod.run({
							value: input[key],
							issues: []
						}, ctx);
						if (result instanceof Promise) proms.push(result.then((result) => {
							if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
							payload.value[outKey] = result.value;
						}));
						else {
							if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
							payload.value[outKey] = result.value;
						}
					}
					let unrecognized;
					for (const key in input) if (!recordKeys.has(key)) {
						unrecognized = unrecognized ?? [];
						unrecognized.push(key);
					}
					if (unrecognized && unrecognized.length > 0) payload.issues.push({
						code: "unrecognized_keys",
						input,
						inst,
						keys: unrecognized
					});
				} else {
					payload.value = {};
					for (const key of Reflect.ownKeys(input)) {
						if (key === "__proto__") continue;
						if (!Object.prototype.propertyIsEnumerable.call(input, key)) continue;
						let keyResult = def.keyType._zod.run({
							value: key,
							issues: []
						}, ctx);
						if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
						if (typeof key === "string" && number$1.test(key) && keyResult.issues.length) {
							const retryResult = def.keyType._zod.run({
								value: Number(key),
								issues: []
							}, ctx);
							if (retryResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
							if (retryResult.issues.length === 0) keyResult = retryResult;
						}
						if (keyResult.issues.length) {
							if (def.mode === "loose") payload.value[key] = input[key];
							else payload.issues.push({
								code: "invalid_key",
								origin: "record",
								issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
								input: key,
								path: [key],
								inst
							});
							continue;
						}
						const result = def.valueType._zod.run({
							value: input[key],
							issues: []
						}, ctx);
						if (result instanceof Promise) proms.push(result.then((result) => {
							if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
							payload.value[keyResult.value] = result.value;
						}));
						else {
							if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
							payload.value[keyResult.value] = result.value;
						}
					}
				}
				if (proms.length) return Promise.all(proms).then(() => payload);
				return payload;
			};
		});
		const $ZodEnum = /*@__PURE__*/ $constructor("$ZodEnum", (inst, def) => {
			$ZodType.init(inst, def);
			const values = getEnumValues(def.entries);
			const valuesSet = new Set(values);
			inst._zod.values = valuesSet;
			inst._zod.pattern = new RegExp(`^(${values.filter((k) => propertyKeyTypes.has(typeof k)).map((o) => typeof o === "string" ? escapeRegex(o) : o.toString()).join("|")})$`);
			inst._zod.parse = (payload, _ctx) => {
				const input = payload.value;
				if (valuesSet.has(input)) return payload;
				payload.issues.push({
					code: "invalid_value",
					values,
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodLiteral = /*@__PURE__*/ $constructor("$ZodLiteral", (inst, def) => {
			$ZodType.init(inst, def);
			if (def.values.length === 0) throw new Error("Cannot create literal schema with no valid values");
			const values = new Set(def.values);
			inst._zod.values = values;
			inst._zod.pattern = new RegExp(`^(${def.values.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$`);
			inst._zod.parse = (payload, _ctx) => {
				const input = payload.value;
				if (values.has(input)) return payload;
				payload.issues.push({
					code: "invalid_value",
					values: def.values,
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodTransform = /*@__PURE__*/ $constructor("$ZodTransform", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
				const _out = def.transform(payload.value, payload);
				if (ctx.async) return (_out instanceof Promise ? _out : Promise.resolve(_out)).then((output) => {
					payload.value = output;
					payload.fallback = true;
					return payload;
				});
				if (_out instanceof Promise) throw new $ZodAsyncError();
				payload.value = _out;
				payload.fallback = true;
				return payload;
			};
		});
		function handleOptionalResult(result, input) {
			if (input === void 0 && (result.issues.length || result.fallback)) return {
				issues: [],
				value: void 0
			};
			return result;
		}
		const $ZodOptional = /*@__PURE__*/ $constructor("$ZodOptional", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			inst._zod.optout = "optional";
			defineLazy(inst._zod, "values", () => {
				return def.innerType._zod.values ? new Set([...def.innerType._zod.values, void 0]) : void 0;
			});
			defineLazy(inst._zod, "pattern", () => {
				const pattern = def.innerType._zod.pattern;
				return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				if (def.innerType._zod.optin === "optional") {
					const input = payload.value;
					const result = def.innerType._zod.run(payload, ctx);
					if (result instanceof Promise) return result.then((r) => handleOptionalResult(r, input));
					return handleOptionalResult(result, input);
				}
				if (payload.value === void 0) return payload;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodExactOptional = /*@__PURE__*/ $constructor("$ZodExactOptional", (inst, def) => {
			$ZodOptional.init(inst, def);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			defineLazy(inst._zod, "pattern", () => def.innerType._zod.pattern);
			inst._zod.parse = (payload, ctx) => {
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodNullable = /*@__PURE__*/ $constructor("$ZodNullable", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "optin", () => def.innerType._zod.optin);
			defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
			defineLazy(inst._zod, "pattern", () => {
				const pattern = def.innerType._zod.pattern;
				return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
			});
			defineLazy(inst._zod, "values", () => {
				return def.innerType._zod.values ? new Set([...def.innerType._zod.values, null]) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				if (payload.value === null) return payload;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodDefault = /*@__PURE__*/ $constructor("$ZodDefault", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				if (payload.value === void 0) {
					payload.value = def.defaultValue;
					/**
					* $ZodDefault returns the default value immediately in forward direction.
					* It doesn't pass the default value into the validator ("prefault"). There's no reason to pass the default value through validation. The validity of the default is enforced by TypeScript statically. Otherwise, it's the responsibility of the user to ensure the default is valid. In the case of pipes with divergent in/out types, you can specify the default on the `in` schema of your ZodPipe to set a "prefault" for the pipe.   */
					return payload;
				}
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => handleDefaultResult(result, def));
				return handleDefaultResult(result, def);
			};
		});
		function handleDefaultResult(payload, def) {
			if (payload.value === void 0) payload.value = def.defaultValue;
			return payload;
		}
		const $ZodPrefault = /*@__PURE__*/ $constructor("$ZodPrefault", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				if (payload.value === void 0) payload.value = def.defaultValue;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodNonOptional = /*@__PURE__*/ $constructor("$ZodNonOptional", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "values", () => {
				const v = def.innerType._zod.values;
				return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => handleNonOptionalResult(result, inst));
				return handleNonOptionalResult(result, inst);
			};
		});
		function handleNonOptionalResult(payload, inst) {
			if (!payload.issues.length && payload.value === void 0) payload.issues.push({
				code: "invalid_type",
				expected: "nonoptional",
				input: payload.value,
				inst
			});
			return payload;
		}
		const $ZodCatch = /*@__PURE__*/ $constructor("$ZodCatch", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => {
					payload.value = result.value;
					if (result.issues.length) {
						payload.value = def.catchValue({
							...payload,
							error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
							input: payload.value
						});
						payload.issues = [];
						payload.fallback = true;
					}
					return payload;
				});
				payload.value = result.value;
				if (result.issues.length) {
					payload.value = def.catchValue({
						...payload,
						error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
						input: payload.value
					});
					payload.issues = [];
					payload.fallback = true;
				}
				return payload;
			};
		});
		const $ZodPipe = /*@__PURE__*/ $constructor("$ZodPipe", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "values", () => def.in._zod.values);
			defineLazy(inst._zod, "optin", () => def.in._zod.optin);
			defineLazy(inst._zod, "optout", () => def.out._zod.optout);
			defineLazy(inst._zod, "propValues", () => def.in._zod.propValues);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") {
					const right = def.out._zod.run(payload, ctx);
					if (right instanceof Promise) return right.then((right) => handlePipeResult(right, def.in, ctx));
					return handlePipeResult(right, def.in, ctx);
				}
				const left = def.in._zod.run(payload, ctx);
				if (left instanceof Promise) return left.then((left) => handlePipeResult(left, def.out, ctx));
				return handlePipeResult(left, def.out, ctx);
			};
		});
		function handlePipeResult(left, next, ctx) {
			if (left.issues.length) {
				left.aborted = true;
				return left;
			}
			return next._zod.run({
				value: left.value,
				issues: left.issues,
				fallback: left.fallback
			}, ctx);
		}
		const $ZodReadonly = /*@__PURE__*/ $constructor("$ZodReadonly", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "propValues", () => def.innerType._zod.propValues);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			defineLazy(inst._zod, "optin", () => def.innerType?._zod?.optin);
			defineLazy(inst._zod, "optout", () => def.innerType?._zod?.optout);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then(handleReadonlyResult);
				return handleReadonlyResult(result);
			};
		});
		function handleReadonlyResult(payload) {
			payload.value = Object.freeze(payload.value);
			return payload;
		}
		const $ZodLazy = /*@__PURE__*/ $constructor("$ZodLazy", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "innerType", () => {
				const d = def;
				if (!d._cachedInner) d._cachedInner = def.getter();
				return d._cachedInner;
			});
			defineLazy(inst._zod, "pattern", () => inst._zod.innerType?._zod?.pattern);
			defineLazy(inst._zod, "propValues", () => inst._zod.innerType?._zod?.propValues);
			defineLazy(inst._zod, "optin", () => inst._zod.innerType?._zod?.optin ?? void 0);
			defineLazy(inst._zod, "optout", () => inst._zod.innerType?._zod?.optout ?? void 0);
			inst._zod.parse = (payload, ctx) => {
				return inst._zod.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodCustom = /*@__PURE__*/ $constructor("$ZodCustom", (inst, def) => {
			$ZodCheck.init(inst, def);
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, _) => {
				return payload;
			};
			inst._zod.check = (payload) => {
				const input = payload.value;
				const r = def.fn(input);
				if (r instanceof Promise) return r.then((r) => handleRefineResult(r, payload, input, inst));
				handleRefineResult(r, payload, input, inst);
			};
		});
		function handleRefineResult(result, payload, input, inst) {
			if (!result) {
				const _iss = {
					code: "custom",
					input,
					inst,
					path: [...inst._zod.def.path ?? []],
					continue: !inst._zod.def.abort
				};
				if (inst._zod.def.params) _iss.params = inst._zod.def.params;
				payload.issues.push(issue(_iss));
			}
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/registries.js
		var _a;
		var $ZodRegistry = class {
			constructor() {
				this._map = /* @__PURE__ */ new WeakMap();
				this._idmap = /* @__PURE__ */ new Map();
			}
			add(schema, ..._meta) {
				const meta = _meta[0];
				this._map.set(schema, meta);
				if (meta && typeof meta === "object" && "id" in meta) this._idmap.set(meta.id, schema);
				return this;
			}
			clear() {
				this._map = /* @__PURE__ */ new WeakMap();
				this._idmap = /* @__PURE__ */ new Map();
				return this;
			}
			remove(schema) {
				const meta = this._map.get(schema);
				if (meta && typeof meta === "object" && "id" in meta) this._idmap.delete(meta.id);
				this._map.delete(schema);
				return this;
			}
			get(schema) {
				const p = schema._zod.parent;
				if (p) {
					const pm = { ...this.get(p) ?? {} };
					delete pm.id;
					const f = {
						...pm,
						...this._map.get(schema)
					};
					return Object.keys(f).length ? f : void 0;
				}
				return this._map.get(schema);
			}
			has(schema) {
				return this._map.has(schema);
			}
		};
		function registry() {
			return new $ZodRegistry();
		}
		(_a = globalThis).__zod_globalRegistry ?? (_a.__zod_globalRegistry = registry());
		const globalRegistry = globalThis.__zod_globalRegistry;
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/api.js
		// @__NO_SIDE_EFFECTS__
		function _string(Class, params) {
			return new Class({
				type: "string",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _email(Class, params) {
			return new Class({
				type: "string",
				format: "email",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _guid(Class, params) {
			return new Class({
				type: "string",
				format: "guid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuid(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv4(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v4",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv6(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v6",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv7(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v7",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _url(Class, params) {
			return new Class({
				type: "string",
				format: "url",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _emoji(Class, params) {
			return new Class({
				type: "string",
				format: "emoji",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _nanoid(Class, params) {
			return new Class({
				type: "string",
				format: "nanoid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link _cuid2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		// @__NO_SIDE_EFFECTS__
		function _cuid(Class, params) {
			return new Class({
				type: "string",
				format: "cuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cuid2(Class, params) {
			return new Class({
				type: "string",
				format: "cuid2",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ulid(Class, params) {
			return new Class({
				type: "string",
				format: "ulid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _xid(Class, params) {
			return new Class({
				type: "string",
				format: "xid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ksuid(Class, params) {
			return new Class({
				type: "string",
				format: "ksuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ipv4(Class, params) {
			return new Class({
				type: "string",
				format: "ipv4",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ipv6(Class, params) {
			return new Class({
				type: "string",
				format: "ipv6",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cidrv4(Class, params) {
			return new Class({
				type: "string",
				format: "cidrv4",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cidrv6(Class, params) {
			return new Class({
				type: "string",
				format: "cidrv6",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _base64(Class, params) {
			return new Class({
				type: "string",
				format: "base64",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _base64url(Class, params) {
			return new Class({
				type: "string",
				format: "base64url",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _e164(Class, params) {
			return new Class({
				type: "string",
				format: "e164",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _jwt(Class, params) {
			return new Class({
				type: "string",
				format: "jwt",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDateTime(Class, params) {
			return new Class({
				type: "string",
				format: "datetime",
				check: "string_format",
				offset: false,
				local: false,
				precision: null,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDate(Class, params) {
			return new Class({
				type: "string",
				format: "date",
				check: "string_format",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoTime(Class, params) {
			return new Class({
				type: "string",
				format: "time",
				check: "string_format",
				precision: null,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDuration(Class, params) {
			return new Class({
				type: "string",
				format: "duration",
				check: "string_format",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _number(Class, params) {
			return new Class({
				type: "number",
				checks: [],
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _int(Class, params) {
			return new Class({
				type: "number",
				check: "number_format",
				abort: false,
				format: "safeint",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _boolean(Class, params) {
			return new Class({
				type: "boolean",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _unknown(Class) {
			return new Class({ type: "unknown" });
		}
		// @__NO_SIDE_EFFECTS__
		function _never(Class, params) {
			return new Class({
				type: "never",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _lt(value, params) {
			return new $ZodCheckLessThan({
				check: "less_than",
				...normalizeParams(params),
				value,
				inclusive: false
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _lte(value, params) {
			return new $ZodCheckLessThan({
				check: "less_than",
				...normalizeParams(params),
				value,
				inclusive: true
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _gt(value, params) {
			return new $ZodCheckGreaterThan({
				check: "greater_than",
				...normalizeParams(params),
				value,
				inclusive: false
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _gte(value, params) {
			return new $ZodCheckGreaterThan({
				check: "greater_than",
				...normalizeParams(params),
				value,
				inclusive: true
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _multipleOf(value, params) {
			return new $ZodCheckMultipleOf({
				check: "multiple_of",
				...normalizeParams(params),
				value
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _maxLength(maximum, params) {
			return new $ZodCheckMaxLength({
				check: "max_length",
				...normalizeParams(params),
				maximum
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _minLength(minimum, params) {
			return new $ZodCheckMinLength({
				check: "min_length",
				...normalizeParams(params),
				minimum
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _length(length, params) {
			return new $ZodCheckLengthEquals({
				check: "length_equals",
				...normalizeParams(params),
				length
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _regex(pattern, params) {
			return new $ZodCheckRegex({
				check: "string_format",
				format: "regex",
				...normalizeParams(params),
				pattern
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _lowercase(params) {
			return new $ZodCheckLowerCase({
				check: "string_format",
				format: "lowercase",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uppercase(params) {
			return new $ZodCheckUpperCase({
				check: "string_format",
				format: "uppercase",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _includes(includes, params) {
			return new $ZodCheckIncludes({
				check: "string_format",
				format: "includes",
				...normalizeParams(params),
				includes
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _startsWith(prefix, params) {
			return new $ZodCheckStartsWith({
				check: "string_format",
				format: "starts_with",
				...normalizeParams(params),
				prefix
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _endsWith(suffix, params) {
			return new $ZodCheckEndsWith({
				check: "string_format",
				format: "ends_with",
				...normalizeParams(params),
				suffix
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _overwrite(tx) {
			return new $ZodCheckOverwrite({
				check: "overwrite",
				tx
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _normalize(form) {
			return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
		}
		// @__NO_SIDE_EFFECTS__
		function _trim() {
			return /* @__PURE__ */ _overwrite((input) => input.trim());
		}
		// @__NO_SIDE_EFFECTS__
		function _toLowerCase() {
			return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
		}
		// @__NO_SIDE_EFFECTS__
		function _toUpperCase() {
			return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
		}
		// @__NO_SIDE_EFFECTS__
		function _slugify() {
			return /* @__PURE__ */ _overwrite((input) => slugify(input));
		}
		// @__NO_SIDE_EFFECTS__
		function _array(Class, element, params) {
			return new Class({
				type: "array",
				element,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _custom(Class, fn, _params) {
			const norm = normalizeParams(_params);
			norm.abort ?? (norm.abort = true);
			return new Class({
				type: "custom",
				check: "custom",
				fn,
				...norm
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _refine(Class, fn, _params) {
			return new Class({
				type: "custom",
				check: "custom",
				fn,
				...normalizeParams(_params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _superRefine(fn, params) {
			const ch = /* @__PURE__ */ _check((payload) => {
				payload.addIssue = (issue$2) => {
					if (typeof issue$2 === "string") payload.issues.push(issue(issue$2, payload.value, ch._zod.def));
					else {
						const _issue = issue$2;
						if (_issue.fatal) _issue.continue = false;
						_issue.code ?? (_issue.code = "custom");
						_issue.input ?? (_issue.input = payload.value);
						_issue.inst ?? (_issue.inst = ch);
						_issue.continue ?? (_issue.continue = !ch._zod.def.abort);
						payload.issues.push(issue(_issue));
					}
				};
				return fn(payload.value, payload);
			}, params);
			return ch;
		}
		// @__NO_SIDE_EFFECTS__
		function _check(fn, params) {
			const ch = new $ZodCheck({
				check: "custom",
				...normalizeParams(params)
			});
			ch._zod.check = fn;
			return ch;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/to-json-schema.js
		function initializeContext(params) {
			let target = params?.target ?? "draft-2020-12";
			if (target === "draft-4") target = "draft-04";
			if (target === "draft-7") target = "draft-07";
			return {
				processors: params.processors ?? {},
				metadataRegistry: params?.metadata ?? globalRegistry,
				target,
				unrepresentable: params?.unrepresentable ?? "throw",
				override: params?.override ?? (() => {}),
				io: params?.io ?? "output",
				counter: 0,
				seen: /* @__PURE__ */ new Map(),
				cycles: params?.cycles ?? "ref",
				reused: params?.reused ?? "inline",
				external: params?.external ?? void 0
			};
		}
		function process(schema, ctx, _params = {
			path: [],
			schemaPath: []
		}) {
			var _a;
			const def = schema._zod.def;
			const seen = ctx.seen.get(schema);
			if (seen) {
				seen.count++;
				if (_params.schemaPath.includes(schema)) seen.cycle = _params.path;
				return seen.schema;
			}
			const result = {
				schema: {},
				count: 1,
				cycle: void 0,
				path: _params.path
			};
			ctx.seen.set(schema, result);
			const overrideSchema = schema._zod.toJSONSchema?.();
			if (overrideSchema) result.schema = overrideSchema;
			else {
				const params = {
					..._params,
					schemaPath: [..._params.schemaPath, schema],
					path: _params.path
				};
				if (schema._zod.processJSONSchema) schema._zod.processJSONSchema(ctx, result.schema, params);
				else {
					const _json = result.schema;
					const processor = ctx.processors[def.type];
					if (!processor) throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
					processor(schema, ctx, _json, params);
				}
				const parent = schema._zod.parent;
				if (parent) {
					if (!result.ref) result.ref = parent;
					process(parent, ctx, params);
					ctx.seen.get(parent).isParent = true;
				}
			}
			const meta = ctx.metadataRegistry.get(schema);
			if (meta) Object.assign(result.schema, meta);
			if (ctx.io === "input" && isTransforming(schema)) {
				delete result.schema.examples;
				delete result.schema.default;
			}
			if (ctx.io === "input" && "_prefault" in result.schema) (_a = result.schema).default ?? (_a.default = result.schema._prefault);
			delete result.schema._prefault;
			return ctx.seen.get(schema).schema;
		}
		function extractDefs(ctx, schema) {
			const root = ctx.seen.get(schema);
			if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
			const idToSchema = /* @__PURE__ */ new Map();
			for (const entry of ctx.seen.entries()) {
				const id = ctx.metadataRegistry.get(entry[0])?.id;
				if (id) {
					const existing = idToSchema.get(id);
					if (existing && existing !== entry[0]) throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
					idToSchema.set(id, entry[0]);
				}
			}
			const makeURI = (entry) => {
				const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
				if (ctx.external) {
					const externalId = ctx.external.registry.get(entry[0])?.id;
					const uriGenerator = ctx.external.uri ?? ((id) => id);
					if (externalId) return { ref: uriGenerator(externalId) };
					const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
					entry[1].defId = id;
					return {
						defId: id,
						ref: `${uriGenerator("__shared")}#/${defsSegment}/${id}`
					};
				}
				if (entry[1] === root) return { ref: "#" };
				const defUriPrefix = `#/${defsSegment}/`;
				const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
				return {
					defId,
					ref: defUriPrefix + defId
				};
			};
			const extractToDef = (entry) => {
				if (entry[1].schema.$ref) return;
				const seen = entry[1];
				const { ref, defId } = makeURI(entry);
				seen.def = { ...seen.schema };
				if (defId) seen.defId = defId;
				const schema = seen.schema;
				for (const key in schema) delete schema[key];
				schema.$ref = ref;
			};
			if (ctx.cycles === "throw") for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (seen.cycle) throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
			}
			for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (schema === entry[0]) {
					extractToDef(entry);
					continue;
				}
				if (ctx.external) {
					const ext = ctx.external.registry.get(entry[0])?.id;
					if (schema !== entry[0] && ext) {
						extractToDef(entry);
						continue;
					}
				}
				if (ctx.metadataRegistry.get(entry[0])?.id) {
					extractToDef(entry);
					continue;
				}
				if (seen.cycle) {
					extractToDef(entry);
					continue;
				}
				if (seen.count > 1) {
					if (ctx.reused === "ref") {
						extractToDef(entry);
						continue;
					}
				}
			}
		}
		function finalize(ctx, schema) {
			const root = ctx.seen.get(schema);
			if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
			const flattenRef = (zodSchema) => {
				const seen = ctx.seen.get(zodSchema);
				if (seen.ref === null) return;
				const schema = seen.def ?? seen.schema;
				const _cached = { ...schema };
				const ref = seen.ref;
				seen.ref = null;
				if (ref) {
					flattenRef(ref);
					const refSeen = ctx.seen.get(ref);
					const refSchema = refSeen.schema;
					if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
						schema.allOf = schema.allOf ?? [];
						schema.allOf.push(refSchema);
					} else Object.assign(schema, refSchema);
					Object.assign(schema, _cached);
					if (zodSchema._zod.parent === ref) for (const key in schema) {
						if (key === "$ref" || key === "allOf") continue;
						if (!(key in _cached)) delete schema[key];
					}
					if (refSchema.$ref && refSeen.def) for (const key in schema) {
						if (key === "$ref" || key === "allOf") continue;
						if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) delete schema[key];
					}
				}
				const parent = zodSchema._zod.parent;
				if (parent && parent !== ref) {
					flattenRef(parent);
					const parentSeen = ctx.seen.get(parent);
					if (parentSeen?.schema.$ref) {
						schema.$ref = parentSeen.schema.$ref;
						if (parentSeen.def) for (const key in schema) {
							if (key === "$ref" || key === "allOf") continue;
							if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) delete schema[key];
						}
					}
				}
				ctx.override({
					zodSchema,
					jsonSchema: schema,
					path: seen.path ?? []
				});
			};
			for (const entry of [...ctx.seen.entries()].reverse()) flattenRef(entry[0]);
			const result = {};
			if (ctx.target === "draft-2020-12") result.$schema = "https://json-schema.org/draft/2020-12/schema";
			else if (ctx.target === "draft-07") result.$schema = "http://json-schema.org/draft-07/schema#";
			else if (ctx.target === "draft-04") result.$schema = "http://json-schema.org/draft-04/schema#";
			else if (ctx.target === "openapi-3.0") {}
			if (ctx.external?.uri) {
				const id = ctx.external.registry.get(schema)?.id;
				if (!id) throw new Error("Schema is missing an `id` property");
				result.$id = ctx.external.uri(id);
			}
			Object.assign(result, root.def ?? root.schema);
			const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
			if (rootMetaId !== void 0 && result.id === rootMetaId) delete result.id;
			const defs = ctx.external?.defs ?? {};
			for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (seen.def && seen.defId) {
					if (seen.def.id === seen.defId) delete seen.def.id;
					defs[seen.defId] = seen.def;
				}
			}
			if (ctx.external) {} else if (Object.keys(defs).length > 0) if (ctx.target === "draft-2020-12") result.$defs = defs;
			else result.definitions = defs;
			try {
				const finalized = JSON.parse(JSON.stringify(result));
				Object.defineProperty(finalized, "~standard", {
					value: {
						...schema["~standard"],
						jsonSchema: {
							input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
							output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
						}
					},
					enumerable: false,
					writable: false
				});
				return finalized;
			} catch (_err) {
				throw new Error("Error converting schema to JSON.");
			}
		}
		function isTransforming(_schema, _ctx) {
			const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
			if (ctx.seen.has(_schema)) return false;
			ctx.seen.add(_schema);
			const def = _schema._zod.def;
			if (def.type === "transform") return true;
			if (def.type === "array") return isTransforming(def.element, ctx);
			if (def.type === "set") return isTransforming(def.valueType, ctx);
			if (def.type === "lazy") return isTransforming(def.getter(), ctx);
			if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault") return isTransforming(def.innerType, ctx);
			if (def.type === "intersection") return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
			if (def.type === "record" || def.type === "map") return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
			if (def.type === "pipe") {
				if (_schema._zod.traits.has("$ZodCodec")) return true;
				return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
			}
			if (def.type === "object") {
				for (const key in def.shape) if (isTransforming(def.shape[key], ctx)) return true;
				return false;
			}
			if (def.type === "union") {
				for (const option of def.options) if (isTransforming(option, ctx)) return true;
				return false;
			}
			if (def.type === "tuple") {
				for (const item of def.items) if (isTransforming(item, ctx)) return true;
				if (def.rest && isTransforming(def.rest, ctx)) return true;
				return false;
			}
			return false;
		}
		/**
		* Creates a toJSONSchema method for a schema instance.
		* This encapsulates the logic of initializing context, processing, extracting defs, and finalizing.
		*/
		const createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
			const ctx = initializeContext({
				...params,
				processors
			});
			process(schema, ctx);
			extractDefs(ctx, schema);
			return finalize(ctx, schema);
		};
		const createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
			const { libraryOptions, target } = params ?? {};
			const ctx = initializeContext({
				...libraryOptions ?? {},
				target,
				io,
				processors
			});
			process(schema, ctx);
			extractDefs(ctx, schema);
			return finalize(ctx, schema);
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/json-schema-processors.js
		const formatMap = {
			guid: "uuid",
			url: "uri",
			datetime: "date-time",
			json_string: "json-string",
			regex: ""
		};
		const stringProcessor = (schema, ctx, _json, _params) => {
			const json = _json;
			json.type = "string";
			const { minimum, maximum, format, patterns, contentEncoding } = schema._zod.bag;
			if (typeof minimum === "number") json.minLength = minimum;
			if (typeof maximum === "number") json.maxLength = maximum;
			if (format) {
				json.format = formatMap[format] ?? format;
				if (json.format === "") delete json.format;
				if (format === "time") delete json.format;
			}
			if (contentEncoding) json.contentEncoding = contentEncoding;
			if (patterns && patterns.size > 0) {
				const regexes = [...patterns];
				if (regexes.length === 1) json.pattern = regexes[0].source;
				else if (regexes.length > 1) json.allOf = [...regexes.map((regex) => ({
					...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
					pattern: regex.source
				}))];
			}
		};
		const numberProcessor = (schema, ctx, _json, _params) => {
			const json = _json;
			const { minimum, maximum, format, multipleOf, exclusiveMaximum, exclusiveMinimum } = schema._zod.bag;
			if (typeof format === "string" && format.includes("int")) json.type = "integer";
			else json.type = "number";
			const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
			const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
			const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
			if (exMin) if (legacy) {
				json.minimum = exclusiveMinimum;
				json.exclusiveMinimum = true;
			} else json.exclusiveMinimum = exclusiveMinimum;
			else if (typeof minimum === "number") json.minimum = minimum;
			if (exMax) if (legacy) {
				json.maximum = exclusiveMaximum;
				json.exclusiveMaximum = true;
			} else json.exclusiveMaximum = exclusiveMaximum;
			else if (typeof maximum === "number") json.maximum = maximum;
			if (typeof multipleOf === "number") json.multipleOf = multipleOf;
		};
		const booleanProcessor = (_schema, _ctx, json, _params) => {
			json.type = "boolean";
		};
		const neverProcessor = (_schema, _ctx, json, _params) => {
			json.not = {};
		};
		const enumProcessor = (schema, _ctx, json, _params) => {
			const def = schema._zod.def;
			const values = getEnumValues(def.entries);
			if (values.every((v) => typeof v === "number")) json.type = "number";
			if (values.every((v) => typeof v === "string")) json.type = "string";
			json.enum = values;
		};
		const literalProcessor = (schema, ctx, json, _params) => {
			const def = schema._zod.def;
			const vals = [];
			for (const val of def.values) if (val === void 0) {
				if (ctx.unrepresentable === "throw") throw new Error("Literal `undefined` cannot be represented in JSON Schema");
			} else if (typeof val === "bigint") if (ctx.unrepresentable === "throw") throw new Error("BigInt literals cannot be represented in JSON Schema");
			else vals.push(Number(val));
			else vals.push(val);
			if (vals.length === 0) {} else if (vals.length === 1) {
				const val = vals[0];
				json.type = val === null ? "null" : typeof val;
				if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") json.enum = [val];
				else json.const = val;
			} else {
				if (vals.every((v) => typeof v === "number")) json.type = "number";
				if (vals.every((v) => typeof v === "string")) json.type = "string";
				if (vals.every((v) => typeof v === "boolean")) json.type = "boolean";
				if (vals.every((v) => v === null)) json.type = "null";
				json.enum = vals;
			}
		};
		const customProcessor = (_schema, ctx, _json, _params) => {
			if (ctx.unrepresentable === "throw") throw new Error("Custom types cannot be represented in JSON Schema");
		};
		const transformProcessor = (_schema, ctx, _json, _params) => {
			if (ctx.unrepresentable === "throw") throw new Error("Transforms cannot be represented in JSON Schema");
		};
		const arrayProcessor = (schema, ctx, _json, params) => {
			const json = _json;
			const def = schema._zod.def;
			const { minimum, maximum } = schema._zod.bag;
			if (typeof minimum === "number") json.minItems = minimum;
			if (typeof maximum === "number") json.maxItems = maximum;
			json.type = "array";
			json.items = process(def.element, ctx, {
				...params,
				path: [...params.path, "items"]
			});
		};
		const objectProcessor = (schema, ctx, _json, params) => {
			const json = _json;
			const def = schema._zod.def;
			json.type = "object";
			json.properties = {};
			const shape = def.shape;
			for (const key in shape) json.properties[key] = process(shape[key], ctx, {
				...params,
				path: [
					...params.path,
					"properties",
					key
				]
			});
			const allKeys = new Set(Object.keys(shape));
			const requiredKeys = new Set([...allKeys].filter((key) => {
				const v = def.shape[key]._zod;
				if (ctx.io === "input") return v.optin === void 0;
				else return v.optout === void 0;
			}));
			if (requiredKeys.size > 0) json.required = Array.from(requiredKeys);
			if (def.catchall?._zod.def.type === "never") json.additionalProperties = false;
			else if (!def.catchall) {
				if (ctx.io === "output") json.additionalProperties = false;
			} else if (def.catchall) json.additionalProperties = process(def.catchall, ctx, {
				...params,
				path: [...params.path, "additionalProperties"]
			});
		};
		const unionProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const isExclusive = def.inclusive === false;
			const options = def.options.map((x, i) => process(x, ctx, {
				...params,
				path: [
					...params.path,
					isExclusive ? "oneOf" : "anyOf",
					i
				]
			}));
			if (isExclusive) json.oneOf = options;
			else json.anyOf = options;
		};
		const intersectionProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const a = process(def.left, ctx, {
				...params,
				path: [
					...params.path,
					"allOf",
					0
				]
			});
			const b = process(def.right, ctx, {
				...params,
				path: [
					...params.path,
					"allOf",
					1
				]
			});
			const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
			json.allOf = [...isSimpleIntersection(a) ? a.allOf : [a], ...isSimpleIntersection(b) ? b.allOf : [b]];
		};
		const recordProcessor = (schema, ctx, _json, params) => {
			const json = _json;
			const def = schema._zod.def;
			json.type = "object";
			const keyType = def.keyType;
			const patterns = keyType._zod.bag?.patterns;
			if (def.mode === "loose" && patterns && patterns.size > 0) {
				const valueSchema = process(def.valueType, ctx, {
					...params,
					path: [
						...params.path,
						"patternProperties",
						"*"
					]
				});
				json.patternProperties = {};
				for (const pattern of patterns) json.patternProperties[pattern.source] = valueSchema;
			} else {
				if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") json.propertyNames = process(def.keyType, ctx, {
					...params,
					path: [...params.path, "propertyNames"]
				});
				json.additionalProperties = process(def.valueType, ctx, {
					...params,
					path: [...params.path, "additionalProperties"]
				});
			}
			const keyValues = keyType._zod.values;
			if (keyValues) {
				const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
				if (validKeyValues.length > 0) json.required = validKeyValues;
			}
		};
		const nullableProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const inner = process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			if (ctx.target === "openapi-3.0") {
				seen.ref = def.innerType;
				json.nullable = true;
			} else json.anyOf = [inner, { type: "null" }];
		};
		const nonoptionalProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
		};
		const defaultProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			json.default = JSON.parse(JSON.stringify(def.defaultValue));
		};
		const prefaultProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			if (ctx.io === "input") json._prefault = JSON.parse(JSON.stringify(def.defaultValue));
		};
		const catchProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			let catchValue;
			try {
				catchValue = def.catchValue(void 0);
			} catch {
				throw new Error("Dynamic catch values are not supported in JSON Schema");
			}
			json.default = catchValue;
		};
		const pipeProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			const inIsTransform = def.in._zod.traits.has("$ZodTransform");
			const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
			process(innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = innerType;
		};
		const readonlyProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			json.readOnly = true;
		};
		const optionalProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
		};
		const lazyProcessor = (schema, ctx, _json, params) => {
			const innerType = schema._zod.innerType;
			process(innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = innerType;
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/iso.js
		const ZodISODateTime = /*@__PURE__*/ $constructor("ZodISODateTime", (inst, def) => {
			$ZodISODateTime.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function datetime(params) {
			return /* @__PURE__ */ _isoDateTime(ZodISODateTime, params);
		}
		const ZodISODate = /*@__PURE__*/ $constructor("ZodISODate", (inst, def) => {
			$ZodISODate.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function date(params) {
			return /* @__PURE__ */ _isoDate(ZodISODate, params);
		}
		const ZodISOTime = /*@__PURE__*/ $constructor("ZodISOTime", (inst, def) => {
			$ZodISOTime.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function time(params) {
			return /* @__PURE__ */ _isoTime(ZodISOTime, params);
		}
		const ZodISODuration = /*@__PURE__*/ $constructor("ZodISODuration", (inst, def) => {
			$ZodISODuration.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function duration(params) {
			return /* @__PURE__ */ _isoDuration(ZodISODuration, params);
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/errors.js
		const initializer = (inst, issues) => {
			$ZodError.init(inst, issues);
			inst.name = "ZodError";
			Object.defineProperties(inst, {
				format: { value: (mapper) => formatError(inst, mapper) },
				flatten: { value: (mapper) => flattenError(inst, mapper) },
				addIssue: { value: (issue) => {
					inst.issues.push(issue);
					inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
				} },
				addIssues: { value: (issues) => {
					inst.issues.push(...issues);
					inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
				} },
				isEmpty: { get() {
					return inst.issues.length === 0;
				} }
			});
		};
		const ZodRealError = /*@__PURE__*/ $constructor("ZodError", initializer, { Parent: Error });
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/parse.js
		const parse = /* @__PURE__ */ _parse(ZodRealError);
		const parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
		const safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
		const safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
		const encode = /* @__PURE__ */ _encode(ZodRealError);
		const decode = /* @__PURE__ */ _decode(ZodRealError);
		const encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
		const decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
		const safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
		const safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
		const safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
		const safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/schemas.js
		const _installedGroups = /* @__PURE__ */ new WeakMap();
		function _installLazyMethods(inst, group, methods) {
			const proto = Object.getPrototypeOf(inst);
			let installed = _installedGroups.get(proto);
			if (!installed) {
				installed = /* @__PURE__ */ new Set();
				_installedGroups.set(proto, installed);
			}
			if (installed.has(group)) return;
			installed.add(group);
			for (const key in methods) {
				const fn = methods[key];
				Object.defineProperty(proto, key, {
					configurable: true,
					enumerable: false,
					get() {
						const bound = fn.bind(this);
						Object.defineProperty(this, key, {
							configurable: true,
							writable: true,
							enumerable: true,
							value: bound
						});
						return bound;
					},
					set(v) {
						Object.defineProperty(this, key, {
							configurable: true,
							writable: true,
							enumerable: true,
							value: v
						});
					}
				});
			}
		}
		const ZodType = /*@__PURE__*/ $constructor("ZodType", (inst, def) => {
			$ZodType.init(inst, def);
			Object.assign(inst["~standard"], { jsonSchema: {
				input: createStandardJSONSchemaMethod(inst, "input"),
				output: createStandardJSONSchemaMethod(inst, "output")
			} });
			inst.toJSONSchema = createToJSONSchemaMethod(inst, {});
			inst.def = def;
			inst.type = def.type;
			Object.defineProperty(inst, "_def", { value: def });
			inst.parse = (data, params) => parse(inst, data, params, { callee: inst.parse });
			inst.safeParse = (data, params) => safeParse(inst, data, params);
			inst.parseAsync = async (data, params) => parseAsync(inst, data, params, { callee: inst.parseAsync });
			inst.safeParseAsync = async (data, params) => safeParseAsync(inst, data, params);
			inst.spa = inst.safeParseAsync;
			inst.encode = (data, params) => encode(inst, data, params);
			inst.decode = (data, params) => decode(inst, data, params);
			inst.encodeAsync = async (data, params) => encodeAsync(inst, data, params);
			inst.decodeAsync = async (data, params) => decodeAsync(inst, data, params);
			inst.safeEncode = (data, params) => safeEncode(inst, data, params);
			inst.safeDecode = (data, params) => safeDecode(inst, data, params);
			inst.safeEncodeAsync = async (data, params) => safeEncodeAsync(inst, data, params);
			inst.safeDecodeAsync = async (data, params) => safeDecodeAsync(inst, data, params);
			_installLazyMethods(inst, "ZodType", {
				check(...chks) {
					const def = this.def;
					return this.clone(mergeDefs(def, { checks: [...def.checks ?? [], ...chks.map((ch) => typeof ch === "function" ? { _zod: {
						check: ch,
						def: { check: "custom" },
						onattach: []
					} } : ch)] }), { parent: true });
				},
				with(...chks) {
					return this.check(...chks);
				},
				clone(def, params) {
					return clone(this, def, params);
				},
				brand() {
					return this;
				},
				register(reg, meta) {
					reg.add(this, meta);
					return this;
				},
				refine(check, params) {
					return this.check(refine(check, params));
				},
				superRefine(refinement, params) {
					return this.check(superRefine(refinement, params));
				},
				overwrite(fn) {
					return this.check(/* @__PURE__ */ _overwrite(fn));
				},
				optional() {
					return optional(this);
				},
				exactOptional() {
					return exactOptional(this);
				},
				nullable() {
					return nullable(this);
				},
				nullish() {
					return optional(nullable(this));
				},
				nonoptional(params) {
					return nonoptional(this, params);
				},
				array() {
					return array(this);
				},
				or(arg) {
					return union([this, arg]);
				},
				and(arg) {
					return intersection(this, arg);
				},
				transform(tx) {
					return pipe(this, transform(tx));
				},
				default(d) {
					return _default(this, d);
				},
				prefault(d) {
					return prefault(this, d);
				},
				catch(params) {
					return _catch(this, params);
				},
				pipe(target) {
					return pipe(this, target);
				},
				readonly() {
					return readonly(this);
				},
				describe(description) {
					const cl = this.clone();
					globalRegistry.add(cl, { description });
					return cl;
				},
				meta(...args) {
					if (args.length === 0) return globalRegistry.get(this);
					const cl = this.clone();
					globalRegistry.add(cl, args[0]);
					return cl;
				},
				isOptional() {
					return this.safeParse(void 0).success;
				},
				isNullable() {
					return this.safeParse(null).success;
				},
				apply(fn) {
					return fn(this);
				}
			});
			Object.defineProperty(inst, "description", {
				get() {
					return globalRegistry.get(inst)?.description;
				},
				configurable: true
			});
			return inst;
		});
		/** @internal */
		const _ZodString = /*@__PURE__*/ $constructor("_ZodString", (inst, def) => {
			$ZodString.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
			const bag = inst._zod.bag;
			inst.format = bag.format ?? null;
			inst.minLength = bag.minimum ?? null;
			inst.maxLength = bag.maximum ?? null;
			_installLazyMethods(inst, "_ZodString", {
				regex(...args) {
					return this.check(/* @__PURE__ */ _regex(...args));
				},
				includes(...args) {
					return this.check(/* @__PURE__ */ _includes(...args));
				},
				startsWith(...args) {
					return this.check(/* @__PURE__ */ _startsWith(...args));
				},
				endsWith(...args) {
					return this.check(/* @__PURE__ */ _endsWith(...args));
				},
				min(...args) {
					return this.check(/* @__PURE__ */ _minLength(...args));
				},
				max(...args) {
					return this.check(/* @__PURE__ */ _maxLength(...args));
				},
				length(...args) {
					return this.check(/* @__PURE__ */ _length(...args));
				},
				nonempty(...args) {
					return this.check(/* @__PURE__ */ _minLength(1, ...args));
				},
				lowercase(params) {
					return this.check(/* @__PURE__ */ _lowercase(params));
				},
				uppercase(params) {
					return this.check(/* @__PURE__ */ _uppercase(params));
				},
				trim() {
					return this.check(/* @__PURE__ */ _trim());
				},
				normalize(...args) {
					return this.check(/* @__PURE__ */ _normalize(...args));
				},
				toLowerCase() {
					return this.check(/* @__PURE__ */ _toLowerCase());
				},
				toUpperCase() {
					return this.check(/* @__PURE__ */ _toUpperCase());
				},
				slugify() {
					return this.check(/* @__PURE__ */ _slugify());
				}
			});
		});
		const ZodString = /*@__PURE__*/ $constructor("ZodString", (inst, def) => {
			$ZodString.init(inst, def);
			_ZodString.init(inst, def);
			inst.email = (params) => inst.check(/* @__PURE__ */ _email(ZodEmail, params));
			inst.url = (params) => inst.check(/* @__PURE__ */ _url(ZodURL, params));
			inst.jwt = (params) => inst.check(/* @__PURE__ */ _jwt(ZodJWT, params));
			inst.emoji = (params) => inst.check(/* @__PURE__ */ _emoji(ZodEmoji, params));
			inst.guid = (params) => inst.check(/* @__PURE__ */ _guid(ZodGUID, params));
			inst.uuid = (params) => inst.check(/* @__PURE__ */ _uuid(ZodUUID, params));
			inst.uuidv4 = (params) => inst.check(/* @__PURE__ */ _uuidv4(ZodUUID, params));
			inst.uuidv6 = (params) => inst.check(/* @__PURE__ */ _uuidv6(ZodUUID, params));
			inst.uuidv7 = (params) => inst.check(/* @__PURE__ */ _uuidv7(ZodUUID, params));
			inst.nanoid = (params) => inst.check(/* @__PURE__ */ _nanoid(ZodNanoID, params));
			inst.guid = (params) => inst.check(/* @__PURE__ */ _guid(ZodGUID, params));
			inst.cuid = (params) => inst.check(/* @__PURE__ */ _cuid(ZodCUID, params));
			inst.cuid2 = (params) => inst.check(/* @__PURE__ */ _cuid2(ZodCUID2, params));
			inst.ulid = (params) => inst.check(/* @__PURE__ */ _ulid(ZodULID, params));
			inst.base64 = (params) => inst.check(/* @__PURE__ */ _base64(ZodBase64, params));
			inst.base64url = (params) => inst.check(/* @__PURE__ */ _base64url(ZodBase64URL, params));
			inst.xid = (params) => inst.check(/* @__PURE__ */ _xid(ZodXID, params));
			inst.ksuid = (params) => inst.check(/* @__PURE__ */ _ksuid(ZodKSUID, params));
			inst.ipv4 = (params) => inst.check(/* @__PURE__ */ _ipv4(ZodIPv4, params));
			inst.ipv6 = (params) => inst.check(/* @__PURE__ */ _ipv6(ZodIPv6, params));
			inst.cidrv4 = (params) => inst.check(/* @__PURE__ */ _cidrv4(ZodCIDRv4, params));
			inst.cidrv6 = (params) => inst.check(/* @__PURE__ */ _cidrv6(ZodCIDRv6, params));
			inst.e164 = (params) => inst.check(/* @__PURE__ */ _e164(ZodE164, params));
			inst.datetime = (params) => inst.check(datetime(params));
			inst.date = (params) => inst.check(date(params));
			inst.time = (params) => inst.check(time(params));
			inst.duration = (params) => inst.check(duration(params));
		});
		function string(params) {
			return /* @__PURE__ */ _string(ZodString, params);
		}
		const ZodStringFormat = /*@__PURE__*/ $constructor("ZodStringFormat", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			_ZodString.init(inst, def);
		});
		const ZodEmail = /*@__PURE__*/ $constructor("ZodEmail", (inst, def) => {
			$ZodEmail.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodGUID = /*@__PURE__*/ $constructor("ZodGUID", (inst, def) => {
			$ZodGUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodUUID = /*@__PURE__*/ $constructor("ZodUUID", (inst, def) => {
			$ZodUUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodURL = /*@__PURE__*/ $constructor("ZodURL", (inst, def) => {
			$ZodURL.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodEmoji = /*@__PURE__*/ $constructor("ZodEmoji", (inst, def) => {
			$ZodEmoji.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodNanoID = /*@__PURE__*/ $constructor("ZodNanoID", (inst, def) => {
			$ZodNanoID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link ZodCUID2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const ZodCUID = /*@__PURE__*/ $constructor("ZodCUID", (inst, def) => {
			$ZodCUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCUID2 = /*@__PURE__*/ $constructor("ZodCUID2", (inst, def) => {
			$ZodCUID2.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodULID = /*@__PURE__*/ $constructor("ZodULID", (inst, def) => {
			$ZodULID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodXID = /*@__PURE__*/ $constructor("ZodXID", (inst, def) => {
			$ZodXID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodKSUID = /*@__PURE__*/ $constructor("ZodKSUID", (inst, def) => {
			$ZodKSUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodIPv4 = /*@__PURE__*/ $constructor("ZodIPv4", (inst, def) => {
			$ZodIPv4.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodIPv6 = /*@__PURE__*/ $constructor("ZodIPv6", (inst, def) => {
			$ZodIPv6.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCIDRv4 = /*@__PURE__*/ $constructor("ZodCIDRv4", (inst, def) => {
			$ZodCIDRv4.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCIDRv6 = /*@__PURE__*/ $constructor("ZodCIDRv6", (inst, def) => {
			$ZodCIDRv6.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodBase64 = /*@__PURE__*/ $constructor("ZodBase64", (inst, def) => {
			$ZodBase64.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodBase64URL = /*@__PURE__*/ $constructor("ZodBase64URL", (inst, def) => {
			$ZodBase64URL.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodE164 = /*@__PURE__*/ $constructor("ZodE164", (inst, def) => {
			$ZodE164.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodJWT = /*@__PURE__*/ $constructor("ZodJWT", (inst, def) => {
			$ZodJWT.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodNumber = /*@__PURE__*/ $constructor("ZodNumber", (inst, def) => {
			$ZodNumber.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
			_installLazyMethods(inst, "ZodNumber", {
				gt(value, params) {
					return this.check(/* @__PURE__ */ _gt(value, params));
				},
				gte(value, params) {
					return this.check(/* @__PURE__ */ _gte(value, params));
				},
				min(value, params) {
					return this.check(/* @__PURE__ */ _gte(value, params));
				},
				lt(value, params) {
					return this.check(/* @__PURE__ */ _lt(value, params));
				},
				lte(value, params) {
					return this.check(/* @__PURE__ */ _lte(value, params));
				},
				max(value, params) {
					return this.check(/* @__PURE__ */ _lte(value, params));
				},
				int(params) {
					return this.check(int(params));
				},
				safe(params) {
					return this.check(int(params));
				},
				positive(params) {
					return this.check(/* @__PURE__ */ _gt(0, params));
				},
				nonnegative(params) {
					return this.check(/* @__PURE__ */ _gte(0, params));
				},
				negative(params) {
					return this.check(/* @__PURE__ */ _lt(0, params));
				},
				nonpositive(params) {
					return this.check(/* @__PURE__ */ _lte(0, params));
				},
				multipleOf(value, params) {
					return this.check(/* @__PURE__ */ _multipleOf(value, params));
				},
				step(value, params) {
					return this.check(/* @__PURE__ */ _multipleOf(value, params));
				},
				finite() {
					return this;
				}
			});
			const bag = inst._zod.bag;
			inst.minValue = Math.max(bag.minimum ?? Number.NEGATIVE_INFINITY, bag.exclusiveMinimum ?? Number.NEGATIVE_INFINITY) ?? null;
			inst.maxValue = Math.min(bag.maximum ?? Number.POSITIVE_INFINITY, bag.exclusiveMaximum ?? Number.POSITIVE_INFINITY) ?? null;
			inst.isInt = (bag.format ?? "").includes("int") || Number.isSafeInteger(bag.multipleOf ?? .5);
			inst.isFinite = true;
			inst.format = bag.format ?? null;
		});
		function number(params) {
			return /* @__PURE__ */ _number(ZodNumber, params);
		}
		const ZodNumberFormat = /*@__PURE__*/ $constructor("ZodNumberFormat", (inst, def) => {
			$ZodNumberFormat.init(inst, def);
			ZodNumber.init(inst, def);
		});
		function int(params) {
			return /* @__PURE__ */ _int(ZodNumberFormat, params);
		}
		const ZodBoolean = /*@__PURE__*/ $constructor("ZodBoolean", (inst, def) => {
			$ZodBoolean.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
		});
		function boolean(params) {
			return /* @__PURE__ */ _boolean(ZodBoolean, params);
		}
		const ZodUnknown = /*@__PURE__*/ $constructor("ZodUnknown", (inst, def) => {
			$ZodUnknown.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => void 0;
		});
		function unknown() {
			return /* @__PURE__ */ _unknown(ZodUnknown);
		}
		const ZodNever = /*@__PURE__*/ $constructor("ZodNever", (inst, def) => {
			$ZodNever.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
		});
		function never(params) {
			return /* @__PURE__ */ _never(ZodNever, params);
		}
		const ZodArray = /*@__PURE__*/ $constructor("ZodArray", (inst, def) => {
			$ZodArray.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
			inst.element = def.element;
			_installLazyMethods(inst, "ZodArray", {
				min(n, params) {
					return this.check(/* @__PURE__ */ _minLength(n, params));
				},
				nonempty(params) {
					return this.check(/* @__PURE__ */ _minLength(1, params));
				},
				max(n, params) {
					return this.check(/* @__PURE__ */ _maxLength(n, params));
				},
				length(n, params) {
					return this.check(/* @__PURE__ */ _length(n, params));
				},
				unwrap() {
					return this.element;
				}
			});
		});
		function array(element, params) {
			return /* @__PURE__ */ _array(ZodArray, element, params);
		}
		const ZodObject = /*@__PURE__*/ $constructor("ZodObject", (inst, def) => {
			$ZodObjectJIT.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
			defineLazy(inst, "shape", () => {
				return def.shape;
			});
			_installLazyMethods(inst, "ZodObject", {
				keyof() {
					return _enum(Object.keys(this._zod.def.shape));
				},
				catchall(catchall) {
					return this.clone({
						...this._zod.def,
						catchall
					});
				},
				passthrough() {
					return this.clone({
						...this._zod.def,
						catchall: unknown()
					});
				},
				loose() {
					return this.clone({
						...this._zod.def,
						catchall: unknown()
					});
				},
				strict() {
					return this.clone({
						...this._zod.def,
						catchall: never()
					});
				},
				strip() {
					return this.clone({
						...this._zod.def,
						catchall: void 0
					});
				},
				extend(incoming) {
					return extend(this, incoming);
				},
				safeExtend(incoming) {
					return safeExtend(this, incoming);
				},
				merge(other) {
					return merge(this, other);
				},
				pick(mask) {
					return pick(this, mask);
				},
				omit(mask) {
					return omit(this, mask);
				},
				partial(...args) {
					return partial(ZodOptional, this, args[0]);
				},
				required(...args) {
					return required(ZodNonOptional, this, args[0]);
				}
			});
		});
		function object(shape, params) {
			return new ZodObject({
				type: "object",
				shape: shape ?? {},
				...normalizeParams(params)
			});
		}
		function looseObject(shape, params) {
			return new ZodObject({
				type: "object",
				shape,
				catchall: unknown(),
				...normalizeParams(params)
			});
		}
		const ZodUnion = /*@__PURE__*/ $constructor("ZodUnion", (inst, def) => {
			$ZodUnion.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
			inst.options = def.options;
		});
		function union(options, params) {
			return new ZodUnion({
				type: "union",
				options,
				...normalizeParams(params)
			});
		}
		const ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("ZodDiscriminatedUnion", (inst, def) => {
			ZodUnion.init(inst, def);
			$ZodDiscriminatedUnion.init(inst, def);
		});
		function discriminatedUnion(discriminator, options, params) {
			return new ZodDiscriminatedUnion({
				type: "union",
				options,
				discriminator,
				...normalizeParams(params)
			});
		}
		const ZodIntersection = /*@__PURE__*/ $constructor("ZodIntersection", (inst, def) => {
			$ZodIntersection.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
		});
		function intersection(left, right) {
			return new ZodIntersection({
				type: "intersection",
				left,
				right
			});
		}
		const ZodRecord = /*@__PURE__*/ $constructor("ZodRecord", (inst, def) => {
			$ZodRecord.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => recordProcessor(inst, ctx, json, params);
			inst.keyType = def.keyType;
			inst.valueType = def.valueType;
		});
		function record(keyType, valueType, params) {
			if (!valueType || !valueType._zod) return new ZodRecord({
				type: "record",
				keyType: string(),
				valueType: keyType,
				...normalizeParams(valueType)
			});
			return new ZodRecord({
				type: "record",
				keyType,
				valueType,
				...normalizeParams(params)
			});
		}
		const ZodEnum = /*@__PURE__*/ $constructor("ZodEnum", (inst, def) => {
			$ZodEnum.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
			inst.enum = def.entries;
			inst.options = Object.values(def.entries);
			const keys = new Set(Object.keys(def.entries));
			inst.extract = (values, params) => {
				const newEntries = {};
				for (const value of values) if (keys.has(value)) newEntries[value] = def.entries[value];
				else throw new Error(`Key ${value} not found in enum`);
				return new ZodEnum({
					...def,
					checks: [],
					...normalizeParams(params),
					entries: newEntries
				});
			};
			inst.exclude = (values, params) => {
				const newEntries = { ...def.entries };
				for (const value of values) if (keys.has(value)) delete newEntries[value];
				else throw new Error(`Key ${value} not found in enum`);
				return new ZodEnum({
					...def,
					checks: [],
					...normalizeParams(params),
					entries: newEntries
				});
			};
		});
		function _enum(values, params) {
			return new ZodEnum({
				type: "enum",
				entries: Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values,
				...normalizeParams(params)
			});
		}
		const ZodLiteral = /*@__PURE__*/ $constructor("ZodLiteral", (inst, def) => {
			$ZodLiteral.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
			inst.values = new Set(def.values);
			Object.defineProperty(inst, "value", { get() {
				if (def.values.length > 1) throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
				return def.values[0];
			} });
		});
		function literal(value, params) {
			return new ZodLiteral({
				type: "literal",
				values: Array.isArray(value) ? value : [value],
				...normalizeParams(params)
			});
		}
		const ZodTransform = /*@__PURE__*/ $constructor("ZodTransform", (inst, def) => {
			$ZodTransform.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
			inst._zod.parse = (payload, _ctx) => {
				if (_ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
				payload.addIssue = (issue$1) => {
					if (typeof issue$1 === "string") payload.issues.push(issue(issue$1, payload.value, def));
					else {
						const _issue = issue$1;
						if (_issue.fatal) _issue.continue = false;
						_issue.code ?? (_issue.code = "custom");
						_issue.input ?? (_issue.input = payload.value);
						_issue.inst ?? (_issue.inst = inst);
						payload.issues.push(issue(_issue));
					}
				};
				const output = def.transform(payload.value, payload);
				if (output instanceof Promise) return output.then((output) => {
					payload.value = output;
					payload.fallback = true;
					return payload;
				});
				payload.value = output;
				payload.fallback = true;
				return payload;
			};
		});
		function transform(fn) {
			return new ZodTransform({
				type: "transform",
				transform: fn
			});
		}
		const ZodOptional = /*@__PURE__*/ $constructor("ZodOptional", (inst, def) => {
			$ZodOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function optional(innerType) {
			return new ZodOptional({
				type: "optional",
				innerType
			});
		}
		const ZodExactOptional = /*@__PURE__*/ $constructor("ZodExactOptional", (inst, def) => {
			$ZodExactOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function exactOptional(innerType) {
			return new ZodExactOptional({
				type: "optional",
				innerType
			});
		}
		const ZodNullable = /*@__PURE__*/ $constructor("ZodNullable", (inst, def) => {
			$ZodNullable.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function nullable(innerType) {
			return new ZodNullable({
				type: "nullable",
				innerType
			});
		}
		const ZodDefault = /*@__PURE__*/ $constructor("ZodDefault", (inst, def) => {
			$ZodDefault.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
			inst.removeDefault = inst.unwrap;
		});
		function _default(innerType, defaultValue) {
			return new ZodDefault({
				type: "default",
				innerType,
				get defaultValue() {
					return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
				}
			});
		}
		const ZodPrefault = /*@__PURE__*/ $constructor("ZodPrefault", (inst, def) => {
			$ZodPrefault.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function prefault(innerType, defaultValue) {
			return new ZodPrefault({
				type: "prefault",
				innerType,
				get defaultValue() {
					return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
				}
			});
		}
		const ZodNonOptional = /*@__PURE__*/ $constructor("ZodNonOptional", (inst, def) => {
			$ZodNonOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function nonoptional(innerType, params) {
			return new ZodNonOptional({
				type: "nonoptional",
				innerType,
				...normalizeParams(params)
			});
		}
		const ZodCatch = /*@__PURE__*/ $constructor("ZodCatch", (inst, def) => {
			$ZodCatch.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
			inst.removeCatch = inst.unwrap;
		});
		function _catch(innerType, catchValue) {
			return new ZodCatch({
				type: "catch",
				innerType,
				catchValue: typeof catchValue === "function" ? catchValue : () => catchValue
			});
		}
		const ZodPipe = /*@__PURE__*/ $constructor("ZodPipe", (inst, def) => {
			$ZodPipe.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
			inst.in = def.in;
			inst.out = def.out;
		});
		function pipe(in_, out) {
			return new ZodPipe({
				type: "pipe",
				in: in_,
				out
			});
		}
		const ZodReadonly = /*@__PURE__*/ $constructor("ZodReadonly", (inst, def) => {
			$ZodReadonly.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function readonly(innerType) {
			return new ZodReadonly({
				type: "readonly",
				innerType
			});
		}
		const ZodLazy = /*@__PURE__*/ $constructor("ZodLazy", (inst, def) => {
			$ZodLazy.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => lazyProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.getter();
		});
		function lazy(getter) {
			return new ZodLazy({
				type: "lazy",
				getter
			});
		}
		const ZodCustom = /*@__PURE__*/ $constructor("ZodCustom", (inst, def) => {
			$ZodCustom.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
		});
		function custom(fn, _params) {
			return /* @__PURE__ */ _custom(ZodCustom, fn ?? (() => true), _params);
		}
		function refine(fn, _params = {}) {
			return /* @__PURE__ */ _refine(ZodCustom, fn, _params);
		}
		function superRefine(fn, params) {
			return /* @__PURE__ */ _superRefine(fn, params);
		}
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/rpc.schema.js
		/**
		* Message-layer zod schemas: the four wire full forms + error body +
		* carrier receipt. The payload slot is unknown in the full-form schemas — business payloads
		* get a second parse dispatched by method (two-level parse discipline).
		* Brand cast point: rpcIdSchema, and only there.
		*/
		/**
		* RpcId: one brand cast after schema validation (the only cast point in this
		* file). No min-length: the id is an opaque echo token, and rejecting values
		* here would only turn a correlatable error report into a client-side parse
		* failure (the handler substitutes a sentinel when a request's id is unreadable).
		*/
		const rpcIdSchema = string();
		/** Error body: discriminated by code, per-branch details aligned to RpcErrorDetailsMap; details is required. */
		const rpcErrorSchema = discriminatedUnion("code", [
			object({
				code: literal("gateway/bad-request"),
				message: string(),
				details: object({})
			}),
			object({
				code: literal("gateway/internal"),
				message: string(),
				details: object({})
			}),
			object({
				code: literal("settings/conflict"),
				message: string(),
				details: object({ ns: string(), expected: number(), actual: number() })
			}),
			object({
				code: literal("bad-request"),
				message: string(),
				details: object({ issues: array(custom()) })
			}),
			object({
				code: literal("cancelled"),
				message: string(),
				details: object({})
			}),
			object({
				code: literal("session-not-found"),
				message: string(),
				details: object({ sessionId: string() })
			}),
			object({
				code: literal("model-unavailable"),
				message: string(),
				details: object({
					provider: string(),
					model: string()
				})
			}),
			object({
				code: literal("session-conflict"),
				message: string(),
				details: object({
					sessionId: string(),
					requestedCwd: string(),
					existingCwd: string().optional()
				})
			}),
			object({
				code: literal("invalid-time-zone"),
				message: string(),
				details: object({ value: string() })
			}),
			object({
				code: literal("workspace-attach-failed"),
				message: string(),
				details: object({
					sessionId: string(),
					workspaceId: string()
				})
			}),
			object({
				code: literal("workspace-not-found"),
				message: string(),
				details: object({ workspaceId: string() })
			}),
			object({
				code: literal("workspace-invalid-path"),
				message: string(),
				details: object({ path: string() })
			}),
			object({
				code: literal("workspace-name-conflict"),
				message: string(),
				details: object({ name: string() })
			}),
			object({
				code: literal("workspace-move-invalid"),
				message: string(),
				details: object({
					workspaceId: string(),
					sessionId: string(),
					beforeSessionId: string().optional()
				})
			}),
			object({
				code: literal("directory-unreadable"),
				message: string(),
				details: object({ path: string() })
			}),
			object({
				code: literal("directory-exists"),
				message: string(),
				details: object({ path: string() })
			}),
			object({
				code: literal("directory-create-failed"),
				message: string(),
				details: object({ path: string() })
			}),
			object({
				code: literal("directory-picker-unavailable"),
				message: string(),
				details: object({ capability: string() })
			}),
			object({
				code: literal("agent-preset-read-only"),
				message: string(),
				details: object({
					agentPreset: string(),
					reason: string()
				})
			}),
			object({
				code: literal("agent-preset-locked"),
				message: string(),
				details: object({
					sessionId: string(),
					agentPreset: string()
				})
			}),
			object({
				code: literal("agent-preset-conflict"),
				message: string(),
				details: object({
					sessionId: string(),
					requestedPreset: string(),
					existingPreset: string().optional()
				})
			}),
			object({
				code: literal("agent-preset-not-found"),
				message: string(),
				details: object({
					agentPreset: string(),
					available: array(string())
				})
			}),
			object({
				code: literal("agent-preset-invalid"),
				message: string(),
				details: object({
					agentPreset: string(),
					reason: string()
				})
			}),
			object({
				code: literal("agent-busy"),
				message: string(),
				details: object({ reason: string() })
			}),
			object({
				code: literal("attachment-error"),
				message: string(),
				details: object({ reason: string() })
			}),
			object({
				code: literal("queue-item-not-found"),
				message: string(),
				details: object({ itemId: string() })
			}),
			object({
				code: literal("steer-unavailable"),
				message: string(),
				details: object({ itemId: string() })
			}),
			object({
				code: literal("command-error"),
				message: string(),
				details: object({})
			}),
			object({
				code: literal("unknown-command"),
				message: string(),
				details: object({})
			}),
			object({
				code: literal("settings-rejected"),
				message: string(),
				details: object({ ns: string() })
			}),
			object({
				code: literal("settings-not-exposed"),
				message: string(),
				details: object({ ns: string() })
			}),
			object({
				code: literal("settings-conflict"),
				message: string(),
				details: object({
					ns: string(),
					expected: number(),
					actual: number()
				})
			}),
			object({
				code: literal("credential-rejected"),
				message: string(),
				details: object({ ref: string() })
			}),
			object({
				code: literal("model-discovery-failed"),
				message: string(),
				details: object({
					settingsNs: string(),
					baseURL: string().optional()
				})
			}),
			object({
				code: literal("title-invalid"),
				message: string(),
				details: object({ sessionId: string() })
			}),
			object({
				code: literal("fork-unavailable"),
				message: string(),
				details: object({ sessionId: string() })
			}),
			object({
				code: literal("subagent-parent-unavailable"),
				message: string(),
				details: object({ parentSessionId: string() })
			}),
			object({
				code: literal("subagent-not-found"),
				message: string(),
				details: object({
					parentSessionId: string(),
					childSessionId: string()
				})
			}),
			object({
				code: literal("subagent-catalog-diagnostic"),
				message: string(),
				details: object({
					parentSessionId: string(),
					childSessionId: string(),
					reason: union([
						literal("corrupt"),
						literal("unsupported"),
						literal("unavailable")
					])
				})
			}),
			object({
				code: literal("subagent-not-resumable"),
				message: string(),
				details: object({ childSessionId: string() })
			}),
			object({
				code: literal("subagent-unauthorized"),
				message: string(),
				details: object({ childSessionId: string() })
			}),
			object({
				code: literal("subagent-delivery-unavailable"),
				message: string(),
				details: object({ childSessionId: string() })
			}),
			object({
				code: literal("internal"),
				message: string(),
				details: object({})
			})
		]);
		/**
		* Business success/failure result schema (generic, reusable).
		* @param value - Schema for the business value.
		* @returns Schema for RpcResult<T>.
		*/
		function rpcResultSchema(value) {
			return union([object({
				ok: literal(true),
				value
			}), object({
				ok: literal(false),
				error: rpcErrorSchema
			})]);
		}
		/** ClientRequest full form (payload stays wide — the business layer runs the second parse). */
		const clientRequestSchema = object({
			type: literal("client-request"),
			rpcId: rpcIdSchema,
			method: string(),
			payload: unknown()
		});
		/** ServerResponse full form (result.value stays wide). */
		const serverResponseSchema = object({
			type: literal("server-response"),
			rpcId: rpcIdSchema,
			result: rpcResultSchema(unknown().optional())
		});
		/** ServerRequest full form (payload stays wide). */
		const serverRequestSchema = object({
			type: literal("server-request"),
			rpcId: rpcIdSchema,
			method: string(),
			payload: unknown()
		});
		discriminatedUnion("type", [
			clientRequestSchema,
			serverResponseSchema,
			serverRequestSchema,
			object({
				type: literal("client-response"),
				rpcId: rpcIdSchema,
				result: rpcResultSchema(unknown().optional())
			})
		]);
		/** Carrier receipt schema. */
		const rpcReceiptSchema = union([object({ accepted: literal(true) }), object({
			accepted: literal(false),
			reason: union([literal("not-pending"), literal("bad-response")])
		})]);
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/session-search.js
		/**
		* Return the longest prefix containing at most `maximum` Unicode code points.
		* @param value - text to bound.
		* @param maximum - non-negative code-point limit.
		* @returns `value` unchanged when it fits, otherwise a code-point-safe prefix.
		*/
		function truncateUnicodeCodePoints(value, maximum) {
			let count = 0;
			let end = 0;
			for (const codePoint of value) {
				if (count === maximum) return value.slice(0, end);
				count++;
				end += codePoint.length;
			}
			return value;
		}
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/sessions.schema.js
		/**
		* sessions domain zod schemas (names derived from map keys: sessionListRequestSchema /
		* sessionListValueSchema). SessionEvent passthrough = strict envelope (type/seq/time) + wide
		* data: the merge-extensible event API keeps an unknown-type branch at the union level,
		* with no field-level passthrough. SessionId brand cast point: sessionIdSchema, and only there.
		*/
		/** SessionId: one brand cast after schema validation (the only cast point in this domain). */
		const sessionIdSchema = string().min(1);
		/** MessageId: one brand cast after non-empty string validation. */
		const messageIdSchema$1 = string().min(1);
		/**
		* WorkspaceId: the workspace domain's one brand cast. Hosted here rather
		* than in workspace.schema because session.create references it while
		* workspace.schema references sessionIdSchema — schema modules must stay a
		* DAG (both casts used at module top level; a cycle is a load-time TDZ).
		*/
		const workspaceIdSchema = string().min(1);
		/** SessionEvent passthrough: strict envelope, wide data (the client fold handles unknown types via its documented default). */
		const sessionEventSchema = object({
			type: string(),
			seq: number().int().nonnegative(),
			time: number(),
			data: unknown(),
			sourceEventSeqs: array(number()).optional(),
			surfaceOp: unknown().optional(),
			ignorable: literal(true).optional()
		});
		/** SessionSummary row of session.list (`projections` reuses the history block's shape and schema). */
		const sessionSummarySchema = object({
			sessionId: sessionIdSchema,
			updatedAt: number(),
			running: boolean(),
			blank: boolean(),
			parentSessionId: sessionIdSchema.optional(),
			origin: literal("subagent").optional(),
			cwd: string().optional(),
			agentPreset: string().optional(),
			projections: lazy(() => sessionProjectionsBlockSchema).optional()
		});
		object({ cursor: string().optional() });
		/** session.list response value. */
		const sessionListValueSchema = object({ items: array(sessionSummarySchema) });
		object({ query: string().trim().min(1).max(500).refine((query) => !query.includes("\0"), { message: "search query must not contain NUL" }) });
		/** session.search response value. */
		const sessionSearchValueSchema = object({
			items: array(object({
				sessionId: sessionIdSchema,
				snippet: string().refine((snippet) => truncateUnicodeCodePoints(snippet, 240) === snippet, { message: `search snippet must contain at most 240 Unicode code points` })
			})).max(20),
			hasMore: boolean()
		});
		object({
			workspaceId: workspaceIdSchema.optional(),
			cwd: string().optional(),
			sessionId: sessionIdSchema.optional(),
			agentPreset: string().optional()
		}).refine((payload) => payload.workspaceId === void 0 || payload.cwd === void 0, { message: "session.create accepts workspaceId or cwd, not both" });
		/** session.create response value. */
		const sessionCreateValueSchema = object({
			sessionId: sessionIdSchema,
			agentPreset: string().optional()
		});
		object({
			sessionId: sessionIdSchema,
			title: string()
		});
		/** session.rename response value (the normalized accepted title and its event seq). */
		const sessionRenameValueSchema = object({
			title: string().min(1),
			seq: number().int().nonnegative()
		});
		object({
			sessionId: sessionIdSchema,
			atSeq: number().int().nonnegative().optional()
		});
		/** session.fork response value (the child session id). */
		const sessionForkValueSchema = object({ sessionId: sessionIdSchema });
		object({
			sessionId: sessionIdSchema,
			beforeSeq: number().int().nonnegative().optional(),
			maxMessages: number().int().positive().optional()
		});
		/** Complete provider/model selection. */
		const modelSelectionSchema = object({
			provider: string().min(1),
			model: string().min(1),
			reasoningEffort: string().min(1).optional()
		});
		/** Exact-model reasoning metadata. */
		const modelReasoningSchema = object({
			efforts: array(object({
				id: string().min(1),
				name: string().min(1),
				description: string().optional()
			})).min(1),
			defaultEffort: string().min(1).optional()
		});
		/** One advisory model entry inside a provider group. */
		const modelCatalogModelSchema = object({
			id: string().min(1),
			name: string().min(1),
			description: string().optional(),
			reasoning: modelReasoningSchema.optional()
		});
		/** One successfully loaded provider group. */
		const modelProviderGroupSchema = object({
			id: string().min(1),
			name: string().min(1),
			models: array(modelCatalogModelSchema)
		});
		/** One provider-local catalog failure. */
		const modelCatalogFailureSchema = object({
			id: string().min(1),
			name: string().min(1),
			message: string()
		});
		/**
		* ToolEventView passthrough: lock only the `for` discriminant and the presence
		* of a card-tagged `view` object. The view interior is a host-computed product
		* the client reads without echoing back; deep-validating it would hand-copy
		* the dsh-tools vocabulary into this schema and drift with it.
		*/
		const toolEventViewSchema = discriminatedUnion("for", [object({
			for: literal("call"),
			view: looseObject({ card: string() })
		}), object({
			for: literal("result"),
			view: looseObject({ card: string() })
		})]);
		/** One session.history item: the session event plus its optional host-computed tool view. */
		const historyEntrySchema = object({
			event: sessionEventSchema,
			view: toolEventViewSchema.optional()
		});
		/**
		* Projection baseline passthrough: `values` stays a wide record — each value
		* was already parsed by its provider's own schema on the host side, and
		* deep-validating here would import every domain's schema into the carrier.
		*/
		const sessionProjectionsBlockSchema = object({
			asOfSeq: number().int().min(-1),
			values: record(string(), unknown())
		});
		object({
			blank: boolean(),
			lastPromptAt: number().nullable()
		});
		object({
			maxImageBytes: number().int().positive(),
			maxImagesPerMessage: number().int().positive(),
			maxMessageImageBytes: number().int().positive(),
			maxImagePixels: number().int().positive(),
			mediaTypes: array(string())
		});
		/** session.history response value (projections rides the tail page only). */
		const sessionHistoryValueSchema = object({
			events: array(historyEntrySchema),
			hasMore: boolean(),
			projections: sessionProjectionsBlockSchema.optional()
		});
		object({ sessionId: sessionIdSchema });
		/** session.models response value. */
		const sessionModelsValueSchema = object({
			current: modelSelectionSchema,
			routable: boolean(),
			groups: array(modelProviderGroupSchema),
			failures: array(modelCatalogFailureSchema)
		});
		object({
			sessionId: sessionIdSchema,
			provider: string().min(1),
			model: string().min(1),
			reasoningEffort: string().min(1).optional()
		});
		/** session.selectModel response value. */
		const sessionSelectModelValueSchema = object({ selected: modelSelectionSchema });
		/** ContentBlock passthrough: core is merge-extensible — the type discriminant envelope is strict, the rest stays wide. */
		const contentBlockSchema = looseObject({ type: string() });
		/** Raster image media types accepted by the version-one browser wire. */
		const imageMediaTypeSchema = union([
			literal("image/png"),
			literal("image/jpeg"),
			literal("image/webp"),
			literal("image/gif")
		]);
		/** Prompt wire content is intentionally narrower than merge-extensible durable core content. */
		const promptContentPartSchema = discriminatedUnion("type", [object({
			type: literal("text"),
			text: string()
		}), object({
			type: literal("image"),
			mediaType: imageMediaTypeSchema,
			data: string(),
			name: string().optional()
		})]);
		object({
			sessionId: sessionIdSchema,
			mode: union([literal("queue"), literal("steer")]),
			content: array(promptContentPartSchema),
			clientTimeZone: string().optional()
		});
		/** session.prompt response value (the command slot appears only when the prompt dispatched a slash command). */
		const sessionPromptValueSchema = object({
			accepted: literal(true),
			command: object({
				kind: literal("success"),
				text: string().optional()
			}).optional()
		});
		/** Opaque attachment id after string-shape validation. */
		const attachmentIdSchema = string().min(1);
		/** Durable image reference returned from the authenticated session lookup. */
		const imageAttachmentRefSchema = object({
			attachmentId: attachmentIdSchema,
			mediaType: imageMediaTypeSchema,
			bytes: number().int().positive(),
			width: number().int().positive(),
			height: number().int().positive(),
			name: string().optional()
		});
		object({
			sessionId: sessionIdSchema,
			attachmentId: attachmentIdSchema
		});
		/** session.attachment response value. */
		const sessionAttachmentValueSchema = object({
			attachment: imageAttachmentRefSchema,
			data: string()
		});
		object({
			sessionId: sessionIdSchema,
			itemId: messageIdSchema$1,
			action: discriminatedUnion("kind", [
				object({
					kind: literal("edit"),
					content: array(contentBlockSchema)
				}),
				object({ kind: literal("remove") }),
				object({ kind: literal("steer") })
			])
		});
		/** session.updateQueue response value. */
		const sessionUpdateQueueValueSchema = object({ accepted: literal(true) });
		object({ sessionId: sessionIdSchema });
		/** session.cancel response value. */
		const sessionCancelValueSchema = object({ accepted: literal(true) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/approvals.schema.js
		/**
		* approvals domain zod schemas (respond is a client-response; the payload schema serves
		* the /api/respond endpoint's second parse after routing via the pending table).
		* ApprovalRequestId brand cast point: one.
		*/
		/** ApprovalRequestId: one brand cast after schema validation (the only cast point in this domain). */
		const approvalRequestIdSchema = string().min(1);
		object({
			sessionId: sessionIdSchema,
			approvalId: approvalRequestIdSchema,
			outcome: union([literal("allowed-once"), literal("rejected")])
		});
		/**
		* One wire task view. `kind` stays an open string because producer plugins
		* extend the registry's kind map by declaration merging, so the closed set is
		* not knowable at this boundary.
		*/
		const taskViewSchema = object({
			id: string().min(1),
			kind: string().min(1),
			label: string().min(1),
			status: union([
				literal("running"),
				literal("stopping"),
				literal("completed"),
				literal("killed"),
				literal("failed")
			]),
			detail: string().optional(),
			startedAt: number().int().nonnegative(),
			finishedAt: number().int().nonnegative().optional()
		});
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/workspace.schema.js
		/**
		* workspace domain zod schemas (names derived from map keys). The
		* WorkspaceId brand cast lives in sessions.schema (see the note there) and
		* is re-exported here as the domain-local name.
		*/
		/** WorkspaceView row of every workspace.* response. */
		const workspaceViewSchema = object({
			workspaceId: workspaceIdSchema,
			path: string(),
			title: string(),
			sessionIds: array(sessionIdSchema),
			createdAt: string(),
			updatedAt: string()
		});
		object({});
		/** workspace.list response value. */
		const workspaceListValueSchema = object({
			items: array(workspaceViewSchema),
			archivedSessionIds: array(sessionIdSchema)
		});
		object({ path: string() });
		/** workspace.create response value. */
		const workspaceCreateValueSchema = object({
			workspace: workspaceViewSchema,
			created: boolean()
		});
		object({
			workspaceId: workspaceIdSchema,
			title: string()
		}).refine((payload) => payload.title.trim() !== "", { message: "workspace.rename requires a non-blank title" });
		/** workspace.rename response value. */
		const workspaceRenameValueSchema = object({ workspace: workspaceViewSchema });
		object({ workspaceId: workspaceIdSchema });
		/** workspace.delete response value. */
		const workspaceDeleteValueSchema = object({ deleted: literal(true) });
		object({
			workspaceId: workspaceIdSchema,
			beforeWorkspaceId: workspaceIdSchema.optional()
		});
		/** workspace.insertBefore response value: the complete durable display order. */
		const workspaceInsertBeforeValueSchema = object({ workspaceIds: array(workspaceIdSchema) });
		object({
			workspaceId: workspaceIdSchema,
			sessionId: sessionIdSchema,
			beforeSessionId: sessionIdSchema.optional()
		});
		/** workspace.insertSessionBefore response value. */
		const workspaceInsertSessionBeforeValueSchema = object({ workspace: workspaceViewSchema });
		object({ sessionId: sessionIdSchema });
		/** workspace.archiveSession response value: the full updated archive set. */
		const workspaceArchiveSessionValueSchema = object({ archivedSessionIds: array(sessionIdSchema) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/events.schema.js
		/**
		* events domain zod schemas: MuxFrame / HostFrame unions (discriminatedUnion('type')).
		* A frame is the payload slot of the ServerRequest full form; the SessionEvent inside
		* a session/event frame reuses sessions.schema's strict-envelope + wide-data passthrough branch.
		*/
		/** Question fields validated strictly against core dsh-user-questions. */
		const askUserQuestionItemSchema = object({
			id: string(),
			question: string(),
			header: string().optional(),
			detail: string().optional(),
			options: array(object({
				label: string(),
				description: string().optional()
			})).optional(),
			multiSelect: boolean().optional(),
			intent: discriminatedUnion("kind", [object({
				kind: literal("plan-review"),
				approve: string()
			})]).optional()
		});
		/** Unified message envelope carried by transient queue frames. */
		const messageSchema = object({
			id: string().min(1),
			role: union([
				literal("system"),
				literal("user"),
				literal("assistant")
			]),
			content: array(contentBlockSchema),
			source: looseObject({ kind: string() })
		});
		object({});
		/** host.describe response value. */
		const hostDescribeValueSchema = object({
			version: string(),
			cwd: string(),
			provider: string().optional(),
			model: string().optional(),
			attachedSessions: number().int().nonnegative(),
			canOpenPath: boolean()
		});
		object({});
		/** host.pickDirectory response value; null means the user cancelled. */
		const hostPickDirectoryValueSchema = object({ path: string().nullable() });
		/** Directory row shared by listing entries and breadcrumb crumbs. */
		const directoryEntrySchema = object({
			name: string(),
			path: string(),
			hidden: boolean()
		});
		object({ path: string().optional() });
		/** host.listDirectory response value. */
		const hostListDirectoryValueSchema = object({
			path: string(),
			home: string(),
			crumbs: array(directoryEntrySchema),
			entries: array(directoryEntrySchema),
			truncated: boolean()
		});
		object({
			path: string(),
			name: string()
		}).refine((payload) => payload.name.trim() !== "" && payload.name !== "." && payload.name !== ".." && !/[/\\]/.test(payload.name), { message: "host.createDirectory requires a single non-blank path segment name" });
		/** host.createDirectory response value: the created directory's absolute path. */
		const hostCreateDirectoryValueSchema = object({ path: string() });
		object({ path: string().min(1) });
		/** host.openPath response value. */
		const hostOpenPathValueSchema = object({ opened: literal(true) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/skills.schema.js
		/**
		* skills domain zod schemas (names derived from map keys: skillListRequestSchema /
		* skillListValueSchema).
		*/
		/** SkillEntry row of skill.list. */
		const skillEntrySchema = object({
			name: string().min(1),
			description: string(),
			whenToUse: string().optional(),
			modelInvocable: boolean()
		});
		object({ sessionId: sessionIdSchema });
		/** skill.list response value. */
		const skillListValueSchema = object({ skills: array(skillEntrySchema) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/agent-presets.schema.js
		/**
		* agent-presets domain zod schemas (names derived from map keys:
		* agentPresetListRequestSchema / agentPresetListValueSchema).
		*/
		/** AgentPresetEntry row of agentPreset.list. */
		const agentPresetEntrySchema = object({
			id: string().min(1),
			trust: union([literal("system"), literal("user")]),
			isDefault: boolean(),
			name: string().optional(),
			description: string().optional(),
			broken: string().min(1).optional()
		});
		object({});
		/** agentPreset.list response value. */
		const agentPresetListValueSchema = object({
			presets: array(agentPresetEntrySchema),
			authorable: boolean(),
			hasDocument: boolean()
		});
		object({
			sessionId: sessionIdSchema,
			agentPreset: string().min(1)
		});
		/** agentPreset.select response value. */
		const agentPresetSelectValueSchema = object({ agentPreset: string() });
		object({ agentPreset: string().min(1) });
		/** agentPreset.read response value. */
		const agentPresetReadValueSchema = object({
			agentPreset: string(),
			trust: union([literal("system"), literal("user")]),
			content: string(),
			name: string().optional(),
			description: string().optional()
		});
		object({
			from: string().min(1),
			agentPreset: string().min(1),
			name: string().optional()
		});
		/** agentPreset.copy response value. */
		const agentPresetCopyValueSchema = object({ agentPreset: string() });
		object({ agentPreset: string().min(1) });
		/** agentPreset.openDocument response value. */
		const agentPresetOpenDocumentValueSchema = union([object({ opened: literal(true) }), object({
			opened: literal(false),
			path: string()
		})]);
		object({ agentPreset: string().min(1) });
		/** agentPreset.remove response value. */
		const agentPresetRemoveValueSchema = object({});
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/goals.schema.js
		/**
		* goals domain zod schemas. Mutation-only shapes: every value schema is a
		* `{ ref }` acknowledgement (clear: `{ cleared }`) — the current goal state
		* travels exclusively on the 'goal' session projection.
		*/
		/** GoalRef schema. */
		const goalRefSchema = object({
			id: string(),
			revision: number().int().positive()
		});
		/** Shared `{ ref }` acknowledgement value of every non-clear mutation. */
		const goalRefValueSchema = object({ ref: goalRefSchema });
		object({
			sessionId: string(),
			objective: string().min(1),
			maxGoalRounds: number().int().positive().optional()
		});
		/** goal.create response value. */
		const goalCreateValueSchema = goalRefValueSchema;
		object({
			sessionId: string(),
			ref: goalRefSchema,
			objective: string().min(1).optional(),
			maxGoalRounds: number().int().positive().optional()
		}).refine((value) => value.objective !== void 0 || value.maxGoalRounds !== void 0, { message: "goal.edit requires objective or maxGoalRounds" });
		/** goal.edit response value. */
		const goalEditValueSchema = goalRefValueSchema;
		object({
			sessionId: string(),
			ref: goalRefSchema
		});
		/** goal.pause response value. */
		const goalPauseValueSchema = goalRefValueSchema;
		object({
			sessionId: string(),
			ref: goalRefSchema
		});
		/** goal.resume response value. */
		const goalResumeValueSchema = goalRefValueSchema;
		object({
			sessionId: string(),
			ref: goalRefSchema
		});
		/** goal.complete response value. */
		const goalCompleteValueSchema = goalRefValueSchema;
		object({
			sessionId: string(),
			ref: goalRefSchema
		});
		/** goal.clear response value. */
		const goalClearValueSchema = object({ cleared: literal(true) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/settings.schema.js
		/**
		* settings domain zod schemas (names derived from map keys: settingsDescribeRequestSchema /
		* settingsDescribeValueSchema / settingsUpdate* / settingsReplace*).
		*/
		/** One redacted secret slot. */
		const settingsSecretViewSchema = object({
			path: array(string()),
			set: boolean()
		});
		/** SettingsNamespaceView row of settings.describe and the write responses. */
		const settingsNamespaceViewSchema = object({
			ns: string().min(1),
			schema: unknown(),
			value: unknown(),
			base: unknown().optional(),
			user: unknown().optional(),
			applies: union([literal("live"), literal("restart")]),
			secrets: array(settingsSecretViewSchema),
			revision: number()
		});
		object({});
		/** settings.describe response value. */
		const settingsDescribeValueSchema = object({
			writable: boolean(),
			hasDocument: boolean(),
			namespaces: array(settingsNamespaceViewSchema)
		});
		object({});
		/** settings.openDocument response value. */
		const settingsOpenDocumentValueSchema = object({ opened: literal(true) });
		object({
			ns: string().min(1),
			patch: record(string(), unknown()),
			expectedRevision: number().optional()
		});
		/** settings.update response value: the namespace's new redacted view. */
		const settingsUpdateValueSchema = settingsNamespaceViewSchema;
		object({
			ns: string().min(1),
			section: record(string(), unknown()),
			expectedRevision: number().optional()
		});
		/** One path-addressed edit of settings.mutate. */
		const settingsPathOpSchema = discriminatedUnion("op", [object({
			op: literal("set"),
			path: array(string()),
			value: unknown()
		}), object({
			op: literal("unset"),
			path: array(string())
		})]);
		object({
			ns: string().min(1),
			ops: array(settingsPathOpSchema),
			expectedRevision: number().optional()
		});
		/** settings.mutate response value: the namespace's new redacted view. */
		const settingsMutateValueSchema = settingsNamespaceViewSchema;
		/** settings.replace response value. */
		const settingsReplaceValueSchema = settingsNamespaceViewSchema;
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/credentials.schema.js
		/**
		* credentials domain zod schemas (names derived from map keys:
		* credentialsDescribeRequestSchema / credentialsDescribeValueSchema / …).
		* The reference-name pattern mirrors the seam's `credentialRef` guard so an
		* invalid name fails as `bad-request` before reaching the service.
		*/
		/** POSIX-portable environment-variable name (the seam's `credentialRef` pattern). */
		const credentialRefNameSchema = string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
		/** CredentialView entry of credentials.describe. */
		const credentialViewSchema = object({
			configured: boolean(),
			source: string().optional(),
			writable: boolean()
		});
		object({ refs: array(credentialRefNameSchema).max(64) });
		/** credentials.describe response value. */
		const credentialsDescribeValueSchema = object({ credentials: record(string(), credentialViewSchema) });
		object({
			ref: credentialRefNameSchema,
			value: string().min(1)
		});
		/** credentials.set response value. */
		const credentialsSetValueSchema = object({});
		object({ ref: credentialRefNameSchema });
		/** credentials.unset response value. */
		const credentialsUnsetValueSchema = object({});
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/llm.schema.js
		/**
		* llm domain zod schemas (names derived from map keys: llmProvidersRequestSchema /
		* llmProvidersValueSchema / llmModelsRequestSchema / llmModelsValueSchema).
		*/
		/** ConfigurableProviderView row of llm.providers. */
		const configurableProviderViewSchema = object({
			provider: string().min(1),
			displayName: string().min(1),
			settingsNs: string(),
			settingsPath: array(string()),
			active: boolean(),
			declared: boolean().optional()
		});
		object({});
		/** llm.providers response value. */
		const llmProvidersValueSchema = object({ providers: array(configurableProviderViewSchema) });
		object({});
		/** llm.models response value. */
		const llmModelsValueSchema = object({
			groups: array(modelProviderGroupSchema),
			failures: array(modelCatalogFailureSchema)
		});
		/** DiscoveredModelView row of llm.discoverModels. */
		const discoveredModelViewSchema = object({
			id: string().min(1),
			name: string().min(1).optional(),
			contextWindow: number().int().positive().optional(),
			maxTokens: number().int().positive().optional()
		});
		object({
			settingsNs: string().min(1),
			provider: string().min(1).optional(),
			baseURL: string().min(1).optional(),
			api: string().min(1).optional(),
			apiKey: string().min(1).optional()
		});
		/** llm.discoverModels response value. */
		const llmDiscoverModelsValueSchema = object({ models: array(discoveredModelViewSchema) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/api/subagents.schema.js
		/** Zod schemas for the browser-safe subagent domain. */
		/** Healthy and diagnostic durable catalog rows. */
		const subagentListEntrySchema = union([
			object({
				kind: literal("child"),
				id: sessionIdSchema,
				mode: literal("one-shot"),
				activity: union([literal("running"), literal("inactive")]),
				hasChildren: boolean(),
				label: string().optional()
			}),
			object({
				kind: literal("child"),
				id: sessionIdSchema,
				mode: literal("continuable"),
				activity: union([literal("running"), literal("inactive")]),
				hasChildren: boolean(),
				label: string()
			}),
			object({
				kind: literal("diagnostic"),
				id: sessionIdSchema,
				reason: union([
					literal("corrupt"),
					literal("unsupported"),
					literal("unavailable")
				])
			})
		]);
		object({ parentSessionId: sessionIdSchema });
		/** subagent.list response value. */
		const subagentListValueSchema = object({
			entries: array(subagentListEntrySchema),
			parentAvailable: boolean()
		});
		object({
			parentSessionId: sessionIdSchema,
			childSessionId: sessionIdSchema,
			mode: union([literal("one-shot"), literal("continuable")]),
			beforeSeq: number().int().nonnegative().optional(),
			maxMessages: number().int().positive().optional()
		});
		/** subagent.history response value. */
		const subagentHistoryValueSchema = object({
			events: array(historyEntrySchema),
			hasMore: boolean(),
			projections: sessionProjectionsBlockSchema.optional()
		});
		object({
			parentSessionId: sessionIdSchema,
			childSessionId: sessionIdSchema,
			mode: literal("continuable"),
			content: array(contentBlockSchema),
			clientTimeZone: string().optional()
		});
		object({
			parentSessionId: sessionIdSchema,
			childSessionId: sessionIdSchema,
			mode: literal("continuable")
		});
		/** subagent.interrupt response value. */
		const subagentInterruptValueSchema = object({ accepted: literal(true) });
		//#endregion
		//#region ../../host/apiproxy/lib/types/fetch/client.js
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
			"llm.discoverModels": llmDiscoverModelsValueSchema
		};
		/** Default timeout for bounded unary calls (rpc-compare 2026-07-19: a hung host must not leave callers pending forever). */
		const DEFAULT_TIMEOUT_MS = 3e4;
		/** URL base for in-process handler injection (fake authority, opencode precedent). */
		const INTERNAL_BASE$1 = "http://dsh.internal";
		/**
		* Abstract fetch-carrier client. Subclasses supply the transport (doFetch) and may refine the
		* per-message tap (onEnvelope) — platform aspects stay in subclasses, protocol invariants stay
		* here. Envelope observation is a first-class aspect of this data middle layer: the instance
		* owns a microtask-batched buffer (frame storms must not cost one consumer update per frame),
		* and observers subscribe via subscribeEnvelopes. The isomorphic point survives: an in-process
		* subclass whose doFetch is toFetchHandler(api).fetch never touches the network.
		*/
		var AbstractApiClient = class {
			timeoutMs;
			/** Instance-owned observation buffer (module-level state would leak across instances/tests). */
			envelopeBatch = [];
			flushScheduled = false;
			envelopeListeners = /* @__PURE__ */ new Set();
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
					for (const notify of this.envelopeListeners) try {
						notify(batch);
					} catch (error) {
						console.error("[apiproxy] envelope listener threw:", error);
					}
				});
			}
			/** Browser = same-origin (a fake authority would fail DNS on real requests); no-location env (Node) = fake authority. */
			resolveBase() {
				const loc = globalThis.location;
				return loc?.origin !== void 0 && loc.origin !== "null" ? loc.origin : INTERNAL_BASE$1;
			}
			mintRpcId() {
				return RpcId(crypto.randomUUID());
			}
			/**
			* Shared POST leg of both C→S carriers (callUnary/respond): JSON body,
			* optional default timeout merged with the caller's external signal, non-2xx → transport throw.
			*/
			async postJson(path, body, signal, timeoutPolicy = "default") {
				const requestSignal = timeoutPolicy === "default" ? signal === void 0 ? AbortSignal.timeout(this.timeoutMs) : AbortSignal.any([AbortSignal.timeout(this.timeoutMs), signal]) : signal;
				const response = await this.doFetch(new URL(path, this.resolveBase()), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
					...requestSignal === void 0 ? {} : { signal: requestSignal }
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
					payload
				};
				this.onEnvelope(message);
				const response = await this.postJson(`/api/${method}`, message, signal, timeoutPolicy);
				const full = serverResponseSchema.parse(await response.json());
				this.onEnvelope(full);
				if (full.rpcId !== message.rpcId) throw new Error(`rpcId mismatch for ${method}: sent ${message.rpcId}, got ${full.rpcId}`);
				if (!full.result.ok) return {
					rpcId: full.rpcId,
					result: full.result
				};
				const value = UNARY_VALUE_SCHEMAS[method].parse(full.result.value);
				return {
					rpcId: full.rpcId,
					result: {
						ok: true,
						value
					}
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
				cancel: (payload, signal) => this.callUnary("session.cancel", payload, signal)
			};
			subagents = {
				list: (payload, signal) => this.callUnary("subagent.list", payload, signal),
				history: (payload, signal) => this.callUnary("subagent.history", payload, signal),
				prompt: (payload, signal) => this.callUnary("subagent.prompt", payload, signal),
				interrupt: (payload, signal) => this.callUnary("subagent.interrupt", payload, signal)
			};
			host = {
				describe: (payload, signal) => this.callUnary("host.describe", payload, signal),
				pickDirectory: (payload, signal) => this.callUnary("host.pickDirectory", payload, signal, "caller-signal-only"),
				listDirectory: (payload, signal) => this.callUnary("host.listDirectory", payload, signal),
				createDirectory: (payload, signal) => this.callUnary("host.createDirectory", payload, signal),
				openPath: (payload, signal) => this.callUnary("host.openPath", payload, signal)
			};
			workspace = {
				list: (payload, signal) => this.callUnary("workspace.list", payload, signal),
				create: (payload, signal) => this.callUnary("workspace.create", payload, signal),
				rename: (payload, signal) => this.callUnary("workspace.rename", payload, signal),
				delete: (payload, signal) => this.callUnary("workspace.delete", payload, signal),
				insertBefore: (payload, signal) => this.callUnary("workspace.insertBefore", payload, signal),
				insertSessionBefore: (payload, signal) => this.callUnary("workspace.insertSessionBefore", payload, signal),
				archiveSession: (payload, signal) => this.callUnary("workspace.archiveSession", payload, signal)
			};
			skills = { list: (payload, signal) => this.callUnary("skill.list", payload, signal) };
			agentPresets = {
				list: (payload, signal) => this.callUnary("agentPreset.list", payload, signal),
				select: (payload, signal) => this.callUnary("agentPreset.select", payload, signal),
				read: (payload, signal) => this.callUnary("agentPreset.read", payload, signal),
				copy: (payload, signal) => this.callUnary("agentPreset.copy", payload, signal),
				openDocument: (payload, signal) => this.callUnary("agentPreset.openDocument", payload, signal),
				remove: (payload, signal) => this.callUnary("agentPreset.remove", payload, signal)
			};
			goals = {
				create: (payload, signal) => this.callUnary("goal.create", payload, signal),
				edit: (payload, signal) => this.callUnary("goal.edit", payload, signal),
				pause: (payload, signal) => this.callUnary("goal.pause", payload, signal),
				resume: (payload, signal) => this.callUnary("goal.resume", payload, signal),
				complete: (payload, signal) => this.callUnary("goal.complete", payload, signal),
				clear: (payload, signal) => this.callUnary("goal.clear", payload, signal)
			};
			settings = {
				describe: (payload, signal) => this.callUnary("settings.describe", payload, signal),
				openDocument: (payload, signal) => this.callUnary("settings.openDocument", payload, signal),
				update: (payload, signal) => this.callUnary("settings.update", payload, signal),
				replace: (payload, signal) => this.callUnary("settings.replace", payload, signal),
				mutate: (payload, signal) => this.callUnary("settings.mutate", payload, signal)
			};
			credentials = {
				describe: (payload, signal) => this.callUnary("credentials.describe", payload, signal),
				set: (payload, signal) => this.callUnary("credentials.set", payload, signal),
				unset: (payload, signal) => this.callUnary("credentials.unset", payload, signal)
			};
			llm = {
				providers: (payload, signal) => this.callUnary("llm.providers", payload, signal),
				models: (payload, signal) => this.callUnary("llm.models", payload, signal),
				discoverModels: (payload, signal) => this.callUnary("llm.discoverModels", payload, signal)
			};
			async respond(message, signal) {
				this.onEnvelope(message);
				const response = await this.postJson("/api/respond", message, signal);
				return rpcReceiptSchema.parse(await response.json());
			}
		};
		//#endregion
		//#region lib/types/client/random-uuid.js
		/** Browser-safe UUID generation for client-side wire correlation. */
		/**
		* Generate an RFC 4122 version 4 UUID without requiring a secure context.
		* @returns a UUID backed by `crypto.getRandomValues()`, which browsers expose on insecure origins.
		*/
		function randomUuid() {
			const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			view.setUint8(6, view.getUint8(6) & 15 | 64);
			view.setUint8(8, view.getUint8(8) & 63 | 128);
			const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
			return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		}
		//#endregion
		//#region lib/types/client/web-api-client.js
		/** Browser API carrier: HTTP upstream plus one WebSocket per downstream event stream. */
		/** Browser platform subclass: unary/respond use fetch; mux/host use downlink-only WebSockets. */
		var WebApiClient = class extends AbstractApiClient {
			doFetch(input, init) {
				return globalThis.fetch(input, init);
			}
		};
		//#region lib/types/client/rpc.js
		/** Browser caller for generic Connection unary RPC channels. */
		const INTERNAL_BASE = "http://dsh.internal";
		const CHANNEL_PATTERN = /^\/[A-Za-z0-9._~-]+$/;
		const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;
		/**
		* Create the browser-backed generic RPC caller.
		* @returns caller that owns request correlation and response-envelope validation.
		*/
		function createWebConnectionRpc() {
			// The native picker hands off a path, not a completion promise. Bind cleanup
			// to the actual POST so a transport failure cannot strand a ready reservation.
			let reservation;
			async function post(channel, endpoint, payload, signal, rpcId, attempt) {
				assertTarget(channel, endpoint);
				// Title matches stay in the local sidebar. Do not transmit a content
				// query until the Host can scope results before applying its limit.
				if (channel === "/api" && endpoint === "session/search") {
					throw new Error("Session content search is disabled.");
				}
				const message = {
					type: "client-request",
					rpcId,
					method: endpoint,
					payload
				};
				const headers = { "content-type": "application/json" };
				if (attempt) headers["x-dsh-workspace-reservation"] = attempt;
				const response = await globalThis.fetch(new URL(`${channel}/${endpoint}`, resolveBase()), {
					method: "POST", headers, body: JSON.stringify(message), signal
				});
				if (!response.ok) throw new Error(`transport failure for ${channel}/${endpoint}: HTTP ${response.status}`);
				const full = serverResponseSchema.parse(await response.json());
				if (full.rpcId !== rpcId) throw new Error(`rpcId mismatch for ${endpoint}: sent ${rpcId}, got ${full.rpcId}`);
				return full.result;
			}
			const cancel = "sessionAccessRemote/cancelWorkspaceCreation";
			return { async call(channel, endpoint, payload, signal) {
				const rpcId = RpcId(randomUuid());
				const begin = endpoint === "sessionAccessRemote/beginWorkspaceCreation";
				const finish = endpoint === cancel || endpoint === "workspace/create";
				const attempt = begin ? rpcId : finish ? reservation : void 0;
				if (finish) reservation = void 0;
				try {
					const result = await post(channel, endpoint, payload, signal, rpcId, attempt);
					if (begin && result.ok) reservation = attempt;
					return result;
				} catch (error) {
					// A lost begin response can leave a ready reservation too. Never
					// use an aborted request signal or a later picker's reservation.
					if (attempt && endpoint !== cancel) await post(channel, cancel, { args: {} }, void 0, RpcId(randomUuid()), attempt);
					throw error;
				}
			} };
		}
		function resolveBase() {
			const location = globalThis.location;
			return location?.origin !== void 0 && location.origin !== "null" ? location.origin : INTERNAL_BASE;
		}
		function assertTarget(channel, endpoint) {
			const segments = endpoint.split("/");
			if (!CHANNEL_PATTERN.test(channel) || segments.some((segment) => segment === "" || segment === "." || segment === ".." || !ENDPOINT_SEGMENT_PATTERN.test(segment))) throw new Error(`connection: invalid RPC target ${JSON.stringify(`${channel}/${endpoint}`)}`);
		}
		//#endregion
		//#region lib/types/loopback-hostname.js
		/**
		* Browser-safe, zero-dependency loopback classification shared by the `/api`
		* Host fence and the package's `ctx.connection` state. The predicate stays
		* package-internal; client plugins consume the derived state through Cordis.
		*/
		/**
		* Whether a normalized URL hostname names the local loopback authority.
		* @param hostname - WHATWG URL hostname (IPv6 literals retain brackets).
		* @returns true for localhost, IPv6 loopback, or any IPv4 address in 127/8.
		*/
		function isLoopbackHostname(hostname) {
			if (hostname === "localhost" || hostname === "[::1]") return true;
			const parts = hostname.split(".");
			return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
		}
		//#region lib/types/client/connection-loop.js
		/** Stock-compatible connection loop helpers: reconnect timing, abort waits, and the generation-source controller. */
		function sleep(ms, signal) {
			return new Promise((resolve) => {
				const timer = setTimeout(done, ms);
				signal.addEventListener("abort", done, { once: true });
				function done() {
					clearTimeout(timer);
					signal.removeEventListener("abort", done);
					resolve();
				}
			});
		}
		function waitForAbort(signal) {
			if (signal.aborted) return Promise.resolve();
			return new Promise((resolve) => {
				signal.addEventListener("abort", () => {
					resolve();
				}, { once: true });
			});
		}
		const MANUAL_RECONNECT = new Error("connection: manual reconnect requested");
		const NETWORK_STATE_CHANGED = new Error("connection: browser network state changed");
		const CONNECTION_DEFAULTS = {
			backoffBaseMs: 500,
			backoffFactor: 2,
			backoffMaxMs: 1e4,
			generationReadyWarnMs: 3e3,
			generationReadyTimeoutMs: 15e3
		};
		function resolveConnectionConfig(config) {
			const resolved = { ...CONNECTION_DEFAULTS, ...config ?? {} };
			if (!Number.isFinite(resolved.backoffFactor)) throw new RangeError("connection recovery backoffFactor must be finite");
			return resolved;
		}
		/**
		* Drive one generation source through the connect/pump/reconnect loop.
		* The source is the gateway's `runGeneration`: it pumps the forwarded-event
		* stream over the mux WebSocket and reports the host description via the
		* ready callback. A source end (or a timeout before readiness) reconnects
		* with exponential backoff, honouring manual reconnects and browser
		* network state.
		*/
		var ConnectionLoopController = class {
			source;
			sinks;
			generation = 0;
			attempt = 0;
			current = null;
			retryDelay = null;
			running = false;
			immediateRetry = false;
			networkAvailable = true;
			lastState;
			config;
			constructor(source, sinks = {}, config = {}) {
				this.source = source;
				this.sinks = sinks;
				this.config = resolveConnectionConfig(config);
			}
			/** Idempotent: begin the connect/pump/reconnect loop. */
			start() {
				if (this.running) return;
				this.running = true;
				this.loop();
			}
			/** Stop the loop and abort the current generation's streams. */
			stop() {
				this.running = false;
				this.current?.abort();
				this.current = null;
				this.retryDelay?.abort();
				this.retryDelay = null;
			}
			/** Abort the current generation and reconnect immediately. */
			reconnect() {
				if (!this.running) return;
				this.attempt = 0;
				this.immediateRetry = true;
				this.emitState("connecting");
				if (!this.isRunning()) return;
				this.current?.abort(MANUAL_RECONNECT);
				this.retryDelay?.abort(MANUAL_RECONNECT);
			}
			setNetworkAvailable(available) {
				if (this.networkAvailable === available) return;
				this.networkAvailable = available;
				this.attempt = 0;
				this.immediateRetry = false;
				if (!this.running) return;
				this.emitState(available ? "connecting" : "disconnected");
				if (!this.isRunning()) return;
				this.current?.abort(NETWORK_STATE_CHANGED);
				this.retryDelay?.abort(NETWORK_STATE_CHANGED);
			}
			backoffCap(attempt) {
				const { backoffBaseMs, backoffFactor, backoffMaxMs } = this.config;
				return Math.min(backoffMaxMs, backoffBaseMs * backoffFactor ** Math.max(0, attempt - 1));
			}
			backoffDelay(attempt) {
				const cap = this.backoffCap(attempt);
				return cap / 2 + Math.random() * (cap / 2);
			}
			isRetryInterrupted(immediate) {
				return this.immediateRetry || !this.networkAvailable && !immediate;
			}
			isRunning() {
				return this.running;
			}
			isGenerationActive(controller) {
				return this.isRunning() && !controller.signal.aborted;
			}
			emitState(state) {
				if (this.lastState === state) return;
				this.lastState = state;
				this.callSink(() => this.sinks.onStateChange?.(state));
			}
			async loop() {
				let retry = false;
				while (this.running) {
					if (!this.networkAvailable && !this.immediateRetry) {
						const retryDelay = new AbortController();
						this.retryDelay = retryDelay;
						this.emitState("disconnected");
						await waitForAbort(retryDelay.signal);
						if (this.retryDelay === retryDelay) this.retryDelay = null;
						if (!this.isRunning()) return;
						retry = true;
						continue;
					}
					let manualAttempt = false;
					if (retry) {
						const immediate = this.immediateRetry;
						this.immediateRetry = false;
						if (immediate) this.attempt = 0;
						manualAttempt = immediate;
						const attempt = ++this.attempt;
						this.emitState("connecting");
						if (!this.isRunning()) return;
						if (this.isRetryInterrupted(immediate)) continue;
						if (!immediate) {
							const retryDelay = new AbortController();
							this.retryDelay = retryDelay;
							await sleep(this.backoffDelay(attempt), retryDelay.signal);
							if (this.retryDelay === retryDelay) this.retryDelay = null;
							if (!this.isRunning()) return;
							if (retryDelay.signal.aborted) continue;
						}
						console.warn(`[connection] connection lost, retry #${String(attempt)}`);
						this.callSink(() => {
							this.sinks.onReconnectRequested?.();
						});
						if (!this.isRunning()) return;
					}
					const gen = ++this.generation;
					const ac = new AbortController();
					this.current = ac;
					let sourceReady = false;
					let resolveReady;
					let rejectReady;
					let rejectSourceLost;
					const ready = new Promise((resolve, reject) => {
						resolveReady = resolve;
						rejectReady = reject;
					});
					const sourceLost = new Promise((_resolve, reject) => {
						rejectSourceLost = reject;
					});
					const reportReady = (host) => {
						if (sourceReady || gen !== this.generation || !this.isGenerationActive(ac)) return;
						sourceReady = true;
						resolveReady(host);
					};
					const failed = new Promise((resolve) => {
						const settle = () => {
							if (gen === this.generation && !ac.signal.aborted) ac.abort();
							resolve();
						};
						Promise.resolve().then(() => this.source(ac.signal, reportReady)).then(() => {
							const error = new Error("connection generation ended");
							if (!sourceReady) rejectReady(error);
							rejectSourceLost(error);
							settle();
						}, (error) => {
							const failure = error instanceof Error ? error : new Error("connection generation failed", { cause: error });
							if (!sourceReady) rejectReady(failure);
							rejectSourceLost(failure);
							settle();
						});
					});
					try {
						const host = await Promise.race([waitForReady(ready, this.config, ac.signal), sourceLost]);
						this.attempt = 0;
						this.emitState("connected");
						if (this.isGenerationActive(ac)) this.callSink(() => {
							this.sinks.onConnected?.(host);
						});
					} catch {
						if (!ac.signal.aborted) ac.abort();
					}
					await failed;
					if (!this.isRunning()) return;
					// A failed handshake can end the source without a socket close
					// or a state transition (connecting → connecting).
					this.callSink(() => this.sinks.onGenerationLost?.());
					retry = true;
					manualAttempt = false;
				}
			}
			callSink(fn) {
				try {
					fn();
				} catch (error) {
					console.error("[connection] sink threw:", error);
				}
			}
		};
		function waitForReady(ready, config, signal) {
			return new Promise((resolve, reject) => {
				let settled = false;
				const warning = setTimeout(() => {
					console.warn(`[connection] generation is still not ready after ${String(config.generationReadyWarnMs)}ms`);
				}, config.generationReadyWarnMs);
				const timeout = setTimeout(() => {
					const error = new Error(`connection generation was not ready within ${String(config.generationReadyTimeoutMs)}ms`);
					console.warn(`[connection] ${error.message}; cancelling generation`);
					finish({ error });
				}, config.generationReadyTimeoutMs);
				const aborted = () => {
					finish({ error: new Error("connection generation aborted", { cause: signal.reason }) });
				};
				const finish = (outcome) => {
					if (settled) return;
					settled = true;
					clearTimeout(warning);
					clearTimeout(timeout);
					signal.removeEventListener("abort", aborted);
					if (outcome.error !== void 0) reject(outcome.error);
					else resolve(outcome.value);
				};
				ready.then((value) => {
					finish({ value });
				}, (error) => {
					finish({ error });
				});
				signal.addEventListener("abort", aborted, { once: true });
				if (signal.aborted) aborted();
			});
		}
		/**
		* Mirror the browser's online/offline state into the controller's retry
		* decision. Stock parity: no browser or no navigator.onLine → inert.
		*/
		function watchBrowserNetwork(controller) {
			const browser = globalThis.window;
			const initiallyAvailable = browser?.navigator?.onLine;
			if (browser === void 0 || initiallyAvailable === void 0) return () => {};
			const online = () => {
				controller.setNetworkAvailable(true);
			};
			const offline = () => {
				controller.setNetworkAvailable(false);
			};
			controller.setNetworkAvailable(initiallyAvailable);
			browser.addEventListener("online", online);
			browser.addEventListener("offline", offline);
			return () => {
				browser.removeEventListener("online", online);
				browser.removeEventListener("offline", offline);
			};
		}
		//#endregion
		//#region lib/types/client/index.js
		/** Required services (none — this is the wire root). */
		const inject = [];
		/**
		* Client plugin body: pick the api by page mode and provide ctx.connection.
		* @param ctx - client cordis context.
		*/
		function apply(ctx) {
			const pageLocation = typeof location === "undefined" ? void 0 : location;
			const api = new WebApiClient();
			const rpc = createWebConnectionRpc();
			let generationSource;
			let owner;
			let generationId = 0;
			let generation;
			let state;
			let navigating = false;
			let earlyGrant = false;
			let mux;
			const detachMux = () => {
				mux?.detach();
				mux = void 0;
			};
			ctx.on("enterprise/navigating", () => {
				navigating = true;
				detachMux();
			});
			const lost = (current) => {
				if (navigating || current !== owner || current.invalidated) return;
				current.invalidated = true;
				ctx.emit("enterprise/session-check", current.established);
			};
			const generationListeners = /* @__PURE__ */ new Set();
			const stateListeners = /* @__PURE__ */ new Set();
			const publishGeneration = (next) => {
				if (Object.is(generation, next)) return;
				generation = next;
				for (const listener of [...generationListeners]) try {
					listener();
				} catch (error) {
					console.error("[connection] generation listener threw:", error);
				}
			};
			const publishState = (next) => {
				if (state === next) return;
				state = next;
				for (const listener of [...stateListeners]) try {
					listener();
				} catch (error) {
					console.error("[connection] state listener threw:", error);
				}
			};
			const releaseOwner = (current) => {
				if (owner !== current) return;
				owner = void 0;
				earlyGrant = false;
				detachMux();
				current.stopNetworkWatch();
				current.controller.stop();
				publishGeneration(void 0);
				publishState(void 0);
			};
			const handle = {
				api,
				interactions: pageLocation === void 0 ? "none" : "answer",
				isLoopback: globalThis.__DSH_TRANSPORT__?.ownsHost === true || pageLocation === void 0 || isLoopbackHostname(pageLocation.hostname),
				generation: {
					getSnapshot: () => generation,
					subscribe: (listener) => {
						generationListeners.add(listener);
						return () => {
							generationListeners.delete(listener);
						};
					}
				},
				state: {
					getSnapshot: () => state,
					subscribe: (listener) => {
						stateListeners.add(listener);
						return () => {
							stateListeners.delete(listener);
						};
					}
				},
				rpc,
				openWebSocket(path) {
					const base = globalThis.__DSH_TRANSPORT__?.streamBaseUrl ?? (typeof document === "undefined" ? void 0 : document.baseURI);
					if (base === void 0) throw new Error("connection: WebSocket carrier requires streamBaseUrl outside a document");
					const url = new URL(path.slice(1), base);
					url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
					const socket = new WebSocket(url.href);
					if (path === "/api/remote.mux" && pageLocation !== void 0 && !navigating) {
						detachMux();
						// rc.1 starts its first physical socket before the Loader calls
						// start(). Only that unowned candidate may be adopted by start.
						const binding = { owner, socket, detach: () => socket.removeEventListener("close", closed) };
						const closed = ({ code }) => {
							if (mux !== binding || binding.owner !== owner || navigating) return;
							mux = void 0;
							if (code === 4003) {
								// An account change owns navigation until it settles.
								let deferred = false;
								ctx.emit("enterprise/purge", () => { deferred = true; });
								if (deferred) return;
								navigating = true;
								ctx.emit("enterprise/navigating");
								pageLocation.reload();
								return;
							}
							if (code === 4002 && !owner?.established) earlyGrant = true;
							if (owner) lost(owner);
						};
						mux = binding;
						socket.addEventListener("close", closed, { once: true });
					}
					return socket;
				},
				reconnect() {
					owner?.controller.reconnect();
				},
				registerGenerationSource(source) {
					if (generationSource !== void 0) throw new Error("connection: a generation source is already registered");
					generationSource = source;
					return () => {
						if (generationSource !== source) return;
						generationSource = void 0;
						const current = owner;
						if (current?.source === source) releaseOwner(current);
						else detachMux();
					};
				},
				start(sinks, config) {
					if (owner !== void 0) throw new Error("connection: the stream loop is already owned by another consumer");
					const source = generationSource;
					if (source === void 0) throw new Error("connection: no generation source is registered");
					const token = {};
					const ownsGeneration = () => owner?.token === token;
					const controller = new ConnectionLoopController(source, {
						...sinks,
						onGenerationLost: () => lost(current),
						onReconnectRequested: () => {
							if (!ownsGeneration()) return;
							detachMux();
							current.invalidated = false;
							sinks.onReconnectRequested?.();
						},
						onConnected: (host) => {
							if (!ownsGeneration()) return;
							const nextGeneration = { id: ++generationId, host };
							publishGeneration(nextGeneration);
							if (!ownsGeneration() || !Object.is(generation, nextGeneration)) return;
							sinks.onConnected?.(host);
							if (!ownsGeneration() || !Object.is(generation, nextGeneration) || current.invalidated || navigating) return;
							const reconcile = current.established || earlyGrant;
							current.established = true;
							earlyGrant = false;
							if (reconcile) ctx.emit("enterprise/scopes-changed");
						},
						onStateChange: (next) => {
							if (!ownsGeneration()) return;
							// The retry loop aborts logical streams, but rc.1 retains the
							// physical mux until the next attempt. Retire it offline too.
							if (next === "disconnected" && mux?.owner === current) mux.socket.close(1000, "offline");
							if (next !== "connected" && generation !== void 0) {
								lost(current);
								publishGeneration(void 0);
							}
							if (!ownsGeneration()) return;
							publishState(next);
							sinks.onStateChange?.(next);
						}
					}, config ?? {});
					const current = {
						token, source, controller, stopNetworkWatch: watchBrowserNetwork(controller),
						established: false, invalidated: false
					};
					owner = current;
					if (mux) mux.owner = current;
					controller.start();
					return { stop: () => {
						releaseOwner(current);
					} };
				}
			};
			ctx.effect(() => () => {
				if (owner) releaseOwner(owner);
				else detachMux();
			});
			ctx.provide("connection", handle);
		}
		//#endregion
		exports.AbstractApiClient = AbstractApiClient;
		exports.RpcId = RpcId;
		exports.apply = apply;
		exports.inject = inject;
		exports.transportError = transportError;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map
// Part 2/3: enterprise remotes descriptors client half.
window.__ModuleLoader__.load({
	id: "@duiba/dsh-api-enterprise-remotes",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/core.js
		var _a$1;
		function $constructor(name, initializer, params) {
			function init(inst, def) {
				if (!inst._zod) Object.defineProperty(inst, "_zod", {
					value: {
						def,
						constr: _,
						traits: /* @__PURE__ */ new Set()
					},
					enumerable: false
				});
				if (inst._zod.traits.has(name)) return;
				inst._zod.traits.add(name);
				initializer(inst, def);
				const proto = _.prototype;
				const keys = Object.keys(proto);
				for (let i = 0; i < keys.length; i++) {
					const k = keys[i];
					if (!(k in inst)) inst[k] = proto[k].bind(inst);
				}
			}
			const Parent = params?.Parent ?? Object;
			class Definition extends Parent {}
			Object.defineProperty(Definition, "name", { value: name });
			function _(def) {
				var _a;
				const inst = params?.Parent ? new Definition() : this;
				init(inst, def);
				(_a = inst._zod).deferred ?? (_a.deferred = []);
				for (const fn of inst._zod.deferred) fn();
				return inst;
			}
			Object.defineProperty(_, "init", { value: init });
			Object.defineProperty(_, Symbol.hasInstance, { value: (inst) => {
				if (params?.Parent && inst instanceof params.Parent) return true;
				return inst?._zod?.traits?.has(name);
			} });
			Object.defineProperty(_, "name", { value: name });
			return _;
		}
		var $ZodAsyncError = class extends Error {
			constructor() {
				super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
			}
		};
		var $ZodEncodeError = class extends Error {
			constructor(name) {
				super(`Encountered unidirectional transform during encode: ${name}`);
				this.name = "ZodEncodeError";
			}
		};
		(_a$1 = globalThis).__zod_globalConfig ?? (_a$1.__zod_globalConfig = {});
		const globalConfig = globalThis.__zod_globalConfig;
		function config(newConfig) {
			if (newConfig) Object.assign(globalConfig, newConfig);
			return globalConfig;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/util.js
		function getEnumValues(entries) {
			const numericValues = Object.values(entries).filter((v) => typeof v === "number");
			return Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
		}
		function jsonStringifyReplacer(_, value) {
			if (typeof value === "bigint") return value.toString();
			return value;
		}
		function cached(getter) {
			return { get value() {
				{
					const value = getter();
					Object.defineProperty(this, "value", { value });
					return value;
				}
				throw new Error("cached value already set");
			} };
		}
		function nullish(input) {
			return input === null || input === void 0;
		}
		function cleanRegex(source) {
			const start = source.startsWith("^") ? 1 : 0;
			const end = source.endsWith("$") ? source.length - 1 : source.length;
			return source.slice(start, end);
		}
		const EVALUATING = /* @__PURE__*/ Symbol("evaluating");
		function defineLazy(object, key, getter) {
			let value = void 0;
			Object.defineProperty(object, key, {
				get() {
					if (value === EVALUATING) return;
					if (value === void 0) {
						value = EVALUATING;
						value = getter();
					}
					return value;
				},
				set(v) {
					Object.defineProperty(object, key, { value: v });
				},
				configurable: true
			});
		}
		function assignProp(target, prop, value) {
			Object.defineProperty(target, prop, {
				value,
				writable: true,
				enumerable: true,
				configurable: true
			});
		}
		function mergeDefs(...defs) {
			const mergedDescriptors = {};
			for (const def of defs) Object.assign(mergedDescriptors, Object.getOwnPropertyDescriptors(def));
			return Object.defineProperties({}, mergedDescriptors);
		}
		function esc(str) {
			return JSON.stringify(str);
		}
		function slugify(input) {
			return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
		}
		const captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
		function isObject(data) {
			return typeof data === "object" && data !== null && !Array.isArray(data);
		}
		const allowsEval = /* @__PURE__*/ cached(() => {
			if (globalConfig.jitless) return false;
			if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) return false;
			try {
				new Function("");
				return true;
			} catch (_) {
				return false;
			}
		});
		function isPlainObject(o) {
			if (isObject(o) === false) return false;
			const ctor = o.constructor;
			if (ctor === void 0) return true;
			if (typeof ctor !== "function") return true;
			const prot = ctor.prototype;
			if (isObject(prot) === false) return false;
			if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) return false;
			return true;
		}
		function shallowClone(o) {
			if (isPlainObject(o)) return { ...o };
			if (Array.isArray(o)) return [...o];
			if (o instanceof Map) return new Map(o);
			if (o instanceof Set) return new Set(o);
			return o;
		}
		const propertyKeyTypes = /* @__PURE__*/ new Set([
			"string",
			"number",
			"symbol"
		]);
		function escapeRegex(str) {
			return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
		function clone(inst, def, params) {
			const cl = new inst._zod.constr(def ?? inst._zod.def);
			if (!def || params?.parent) cl._zod.parent = inst;
			return cl;
		}
		function normalizeParams(_params) {
			const params = _params;
			if (!params) return {};
			if (typeof params === "string") return { error: () => params };
			if (params?.message !== void 0) {
				if (params?.error !== void 0) throw new Error("Cannot specify both `message` and `error` params");
				params.error = params.message;
			}
			delete params.message;
			if (typeof params.error === "string") return {
				...params,
				error: () => params.error
			};
			return params;
		}
		function optionalKeys(shape) {
			return Object.keys(shape).filter((k) => {
				return shape[k]._zod.optin === "optional" && shape[k]._zod.optout === "optional";
			});
		}
		Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, -Number.MAX_VALUE, Number.MAX_VALUE;
		function pick(schema, mask) {
			const currDef = schema._zod.def;
			const checks = currDef.checks;
			if (checks && checks.length > 0) throw new Error(".pick() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const newShape = {};
					for (const key in mask) {
						if (!(key in currDef.shape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						newShape[key] = currDef.shape[key];
					}
					assignProp(this, "shape", newShape);
					return newShape;
				},
				checks: []
			}));
		}
		function omit(schema, mask) {
			const currDef = schema._zod.def;
			const checks = currDef.checks;
			if (checks && checks.length > 0) throw new Error(".omit() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const newShape = { ...schema._zod.def.shape };
					for (const key in mask) {
						if (!(key in currDef.shape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						delete newShape[key];
					}
					assignProp(this, "shape", newShape);
					return newShape;
				},
				checks: []
			}));
		}
		function extend(schema, shape) {
			if (!isPlainObject(shape)) throw new Error("Invalid input to extend: expected a plain object");
			const checks = schema._zod.def.checks;
			if (checks && checks.length > 0) {
				const existingShape = schema._zod.def.shape;
				for (const key in shape) if (Object.getOwnPropertyDescriptor(existingShape, key) !== void 0) throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
			}
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const _shape = {
					...schema._zod.def.shape,
					...shape
				};
				assignProp(this, "shape", _shape);
				return _shape;
			} }));
		}
		function safeExtend(schema, shape) {
			if (!isPlainObject(shape)) throw new Error("Invalid input to safeExtend: expected a plain object");
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const _shape = {
					...schema._zod.def.shape,
					...shape
				};
				assignProp(this, "shape", _shape);
				return _shape;
			} }));
		}
		function merge(a, b) {
			if (a._zod.def.checks?.length) throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
			return clone(a, mergeDefs(a._zod.def, {
				get shape() {
					const _shape = {
						...a._zod.def.shape,
						...b._zod.def.shape
					};
					assignProp(this, "shape", _shape);
					return _shape;
				},
				get catchall() {
					return b._zod.def.catchall;
				},
				checks: b._zod.def.checks ?? []
			}));
		}
		function partial(Class, schema, mask) {
			const checks = schema._zod.def.checks;
			if (checks && checks.length > 0) throw new Error(".partial() cannot be used on object schemas containing refinements");
			return clone(schema, mergeDefs(schema._zod.def, {
				get shape() {
					const oldShape = schema._zod.def.shape;
					const shape = { ...oldShape };
					if (mask) for (const key in mask) {
						if (!(key in oldShape)) throw new Error(`Unrecognized key: "${key}"`);
						if (!mask[key]) continue;
						shape[key] = Class ? new Class({
							type: "optional",
							innerType: oldShape[key]
						}) : oldShape[key];
					}
					else for (const key in oldShape) shape[key] = Class ? new Class({
						type: "optional",
						innerType: oldShape[key]
					}) : oldShape[key];
					assignProp(this, "shape", shape);
					return shape;
				},
				checks: []
			}));
		}
		function required(Class, schema, mask) {
			return clone(schema, mergeDefs(schema._zod.def, { get shape() {
				const oldShape = schema._zod.def.shape;
				const shape = { ...oldShape };
				if (mask) for (const key in mask) {
					if (!(key in shape)) throw new Error(`Unrecognized key: "${key}"`);
					if (!mask[key]) continue;
					shape[key] = new Class({
						type: "nonoptional",
						innerType: oldShape[key]
					});
				}
				else for (const key in oldShape) shape[key] = new Class({
					type: "nonoptional",
					innerType: oldShape[key]
				});
				assignProp(this, "shape", shape);
				return shape;
			} }));
		}
		function aborted(x, startIndex = 0) {
			if (x.aborted === true) return true;
			for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue !== true) return true;
			return false;
		}
		function explicitlyAborted(x, startIndex = 0) {
			if (x.aborted === true) return true;
			for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue === false) return true;
			return false;
		}
		function prefixIssues(path, issues) {
			return issues.map((iss) => {
				var _a;
				(_a = iss).path ?? (_a.path = []);
				iss.path.unshift(path);
				return iss;
			});
		}
		function unwrapMessage(message) {
			return typeof message === "string" ? message : message?.message;
		}
		function finalizeIssue(iss, ctx, config) {
			const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
			const { inst: _inst, continue: _continue, input: _input, ...rest } = iss;
			rest.path ?? (rest.path = []);
			rest.message = message;
			if (ctx?.reportInput) rest.input = _input;
			return rest;
		}
		function getLengthableOrigin(input) {
			if (Array.isArray(input)) return "array";
			if (typeof input === "string") return "string";
			return "unknown";
		}
		function issue(...args) {
			const [iss, input, inst] = args;
			if (typeof iss === "string") return {
				message: iss,
				code: "custom",
				input,
				inst
			};
			return { ...iss };
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/errors.js
		const initializer$1 = (inst, def) => {
			inst.name = "$ZodError";
			Object.defineProperty(inst, "_zod", {
				value: inst._zod,
				enumerable: false
			});
			Object.defineProperty(inst, "issues", {
				value: def,
				enumerable: false
			});
			inst.message = JSON.stringify(def, jsonStringifyReplacer, 2);
			Object.defineProperty(inst, "toString", {
				value: () => inst.message,
				enumerable: false
			});
		};
		const $ZodError = $constructor("$ZodError", initializer$1);
		const $ZodRealError = $constructor("$ZodError", initializer$1, { Parent: Error });
		function flattenError(error, mapper = (issue) => issue.message) {
			const fieldErrors = {};
			const formErrors = [];
			for (const sub of error.issues) if (sub.path.length > 0) {
				fieldErrors[sub.path[0]] = fieldErrors[sub.path[0]] || [];
				fieldErrors[sub.path[0]].push(mapper(sub));
			} else formErrors.push(mapper(sub));
			return {
				formErrors,
				fieldErrors
			};
		}
		function formatError(error, mapper = (issue) => issue.message) {
			const fieldErrors = { _errors: [] };
			const processError = (error, path = []) => {
				for (const issue of error.issues) if (issue.code === "invalid_union" && issue.errors.length) issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
				else if (issue.code === "invalid_key") processError({ issues: issue.issues }, [...path, ...issue.path]);
				else if (issue.code === "invalid_element") processError({ issues: issue.issues }, [...path, ...issue.path]);
				else {
					const fullpath = [...path, ...issue.path];
					if (fullpath.length === 0) fieldErrors._errors.push(mapper(issue));
					else {
						let curr = fieldErrors;
						let i = 0;
						while (i < fullpath.length) {
							const el = fullpath[i];
							if (!(i === fullpath.length - 1)) curr[el] = curr[el] || { _errors: [] };
							else {
								curr[el] = curr[el] || { _errors: [] };
								curr[el]._errors.push(mapper(issue));
							}
							curr = curr[el];
							i++;
						}
					}
				}
			};
			processError(error);
			return fieldErrors;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/parse.js
		const _parse = (_Err) => (schema, value, _ctx, _params) => {
			const ctx = _ctx ? {
				..._ctx,
				async: false
			} : { async: false };
			const result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) throw new $ZodAsyncError();
			if (result.issues.length) {
				const e = new ((_params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
				captureStackTrace(e, _params?.callee);
				throw e;
			}
			return result.value;
		};
		const _parseAsync = (_Err) => async (schema, value, _ctx, params) => {
			const ctx = _ctx ? {
				..._ctx,
				async: true
			} : { async: true };
			let result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) result = await result;
			if (result.issues.length) {
				const e = new ((params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
				captureStackTrace(e, params?.callee);
				throw e;
			}
			return result.value;
		};
		const _safeParse = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				async: false
			} : { async: false };
			const result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) throw new $ZodAsyncError();
			return result.issues.length ? {
				success: false,
				error: new (_Err ?? $ZodError)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			} : {
				success: true,
				data: result.value
			};
		};
		const safeParse$1 = /* @__PURE__*/ _safeParse($ZodRealError);
		const _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				async: true
			} : { async: true };
			let result = schema._zod.run({
				value,
				issues: []
			}, ctx);
			if (result instanceof Promise) result = await result;
			return result.issues.length ? {
				success: false,
				error: new _Err(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			} : {
				success: true,
				data: result.value
			};
		};
		const safeParseAsync$1 = /* @__PURE__*/ _safeParseAsync($ZodRealError);
		const _encode = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _parse(_Err)(schema, value, ctx);
		};
		const _decode = (_Err) => (schema, value, _ctx) => {
			return _parse(_Err)(schema, value, _ctx);
		};
		const _encodeAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _parseAsync(_Err)(schema, value, ctx);
		};
		const _decodeAsync = (_Err) => async (schema, value, _ctx) => {
			return _parseAsync(_Err)(schema, value, _ctx);
		};
		const _safeEncode = (_Err) => (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _safeParse(_Err)(schema, value, ctx);
		};
		const _safeDecode = (_Err) => (schema, value, _ctx) => {
			return _safeParse(_Err)(schema, value, _ctx);
		};
		const _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
			const ctx = _ctx ? {
				..._ctx,
				direction: "backward"
			} : { direction: "backward" };
			return _safeParseAsync(_Err)(schema, value, ctx);
		};
		const _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
			return _safeParseAsync(_Err)(schema, value, _ctx);
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/regexes.js
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link cuid2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const cuid = /^[cC][0-9a-z]{6,}$/;
		const cuid2 = /^[0-9a-z]+$/;
		const ulid = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;
		const xid = /^[0-9a-vA-V]{20}$/;
		const ksuid = /^[A-Za-z0-9]{27}$/;
		const nanoid = /^[a-zA-Z0-9_-]{21}$/;
		/** ISO 8601-1 duration regex. Does not support the 8601-2 extensions like negative durations or fractional/negative components. */
		const duration$1 = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
		/** A regex for any UUID-like identifier: 8-4-4-4-12 hex pattern */
		const guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
		/** Returns a regex for validating an RFC 9562/4122 UUID.
		*
		* @param version Optionally specify a version 1-8. If no version is specified, all versions are supported. */
		const uuid = (version) => {
			if (!version) return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
			return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
		};
		/** Practical email validation */
		const email = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
		const _emoji$1 = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
		function emoji() {
			return new RegExp(_emoji$1, "u");
		}
		const ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
		const ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
		const cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
		const cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::|([0-9a-fA-F]{1,4})?::([0-9a-fA-F]{1,4}:?){0,6})\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
		const base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
		const base64url = /^[A-Za-z0-9_-]*$/;
		const httpProtocol = /^https?$/;
		const e164 = /^\+[1-9]\d{6,14}$/;
		const dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
		const date$1 = /*@__PURE__*/ new RegExp(`^${dateSource}$`);
		function timeSource(args) {
			const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
			return typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
		}
		function time$1(args) {
			return new RegExp(`^${timeSource(args)}$`);
		}
		function datetime$1(args) {
			const time = timeSource({ precision: args.precision });
			const opts = ["Z"];
			if (args.local) opts.push("");
			if (args.offset) opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
			const timeRegex = `${time}(?:${opts.join("|")})`;
			return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
		}
		const string$1 = (params) => {
			const regex = params ? `[\\s\\S]{${params?.minimum ?? 0},${params?.maximum ?? ""}}` : `[\\s\\S]*`;
			return new RegExp(`^${regex}$`);
		};
		const boolean$1 = /^(?:true|false)$/i;
		const lowercase = /^[^A-Z]*$/;
		const uppercase = /^[^a-z]*$/;
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/checks.js
		const $ZodCheck = /*@__PURE__*/ $constructor("$ZodCheck", (inst, def) => {
			var _a;
			inst._zod ?? (inst._zod = {});
			inst._zod.def = def;
			(_a = inst._zod).onattach ?? (_a.onattach = []);
		});
		const $ZodCheckMaxLength = /*@__PURE__*/ $constructor("$ZodCheckMaxLength", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const curr = inst._zod.bag.maximum ?? Number.POSITIVE_INFINITY;
				if (def.maximum < curr) inst._zod.bag.maximum = def.maximum;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				if (input.length <= def.maximum) return;
				const origin = getLengthableOrigin(input);
				payload.issues.push({
					origin,
					code: "too_big",
					maximum: def.maximum,
					inclusive: true,
					input,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckMinLength = /*@__PURE__*/ $constructor("$ZodCheckMinLength", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const curr = inst._zod.bag.minimum ?? Number.NEGATIVE_INFINITY;
				if (def.minimum > curr) inst._zod.bag.minimum = def.minimum;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				if (input.length >= def.minimum) return;
				const origin = getLengthableOrigin(input);
				payload.issues.push({
					origin,
					code: "too_small",
					minimum: def.minimum,
					inclusive: true,
					input,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckLengthEquals = /*@__PURE__*/ $constructor("$ZodCheckLengthEquals", (inst, def) => {
			var _a;
			$ZodCheck.init(inst, def);
			(_a = inst._zod.def).when ?? (_a.when = (payload) => {
				const val = payload.value;
				return !nullish(val) && val.length !== void 0;
			});
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.minimum = def.length;
				bag.maximum = def.length;
				bag.length = def.length;
			});
			inst._zod.check = (payload) => {
				const input = payload.value;
				const length = input.length;
				if (length === def.length) return;
				const origin = getLengthableOrigin(input);
				const tooBig = length > def.length;
				payload.issues.push({
					origin,
					...tooBig ? {
						code: "too_big",
						maximum: def.length
					} : {
						code: "too_small",
						minimum: def.length
					},
					inclusive: true,
					exact: true,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckStringFormat = /*@__PURE__*/ $constructor("$ZodCheckStringFormat", (inst, def) => {
			var _a, _b;
			$ZodCheck.init(inst, def);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.format = def.format;
				if (def.pattern) {
					bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
					bag.patterns.add(def.pattern);
				}
			});
			if (def.pattern) (_a = inst._zod).check ?? (_a.check = (payload) => {
				def.pattern.lastIndex = 0;
				if (def.pattern.test(payload.value)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: def.format,
					input: payload.value,
					...def.pattern ? { pattern: def.pattern.toString() } : {},
					inst,
					continue: !def.abort
				});
			});
			else (_b = inst._zod).check ?? (_b.check = () => {});
		});
		const $ZodCheckRegex = /*@__PURE__*/ $constructor("$ZodCheckRegex", (inst, def) => {
			$ZodCheckStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				def.pattern.lastIndex = 0;
				if (def.pattern.test(payload.value)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "regex",
					input: payload.value,
					pattern: def.pattern.toString(),
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckLowerCase = /*@__PURE__*/ $constructor("$ZodCheckLowerCase", (inst, def) => {
			def.pattern ?? (def.pattern = lowercase);
			$ZodCheckStringFormat.init(inst, def);
		});
		const $ZodCheckUpperCase = /*@__PURE__*/ $constructor("$ZodCheckUpperCase", (inst, def) => {
			def.pattern ?? (def.pattern = uppercase);
			$ZodCheckStringFormat.init(inst, def);
		});
		const $ZodCheckIncludes = /*@__PURE__*/ $constructor("$ZodCheckIncludes", (inst, def) => {
			$ZodCheck.init(inst, def);
			const escapedRegex = escapeRegex(def.includes);
			const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position}}${escapedRegex}` : escapedRegex);
			def.pattern = pattern;
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.includes(def.includes, def.position)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "includes",
					includes: def.includes,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckStartsWith = /*@__PURE__*/ $constructor("$ZodCheckStartsWith", (inst, def) => {
			$ZodCheck.init(inst, def);
			const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
			def.pattern ?? (def.pattern = pattern);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.startsWith(def.prefix)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "starts_with",
					prefix: def.prefix,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckEndsWith = /*@__PURE__*/ $constructor("$ZodCheckEndsWith", (inst, def) => {
			$ZodCheck.init(inst, def);
			const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
			def.pattern ?? (def.pattern = pattern);
			inst._zod.onattach.push((inst) => {
				const bag = inst._zod.bag;
				bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
				bag.patterns.add(pattern);
			});
			inst._zod.check = (payload) => {
				if (payload.value.endsWith(def.suffix)) return;
				payload.issues.push({
					origin: "string",
					code: "invalid_format",
					format: "ends_with",
					suffix: def.suffix,
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodCheckOverwrite = /*@__PURE__*/ $constructor("$ZodCheckOverwrite", (inst, def) => {
			$ZodCheck.init(inst, def);
			inst._zod.check = (payload) => {
				payload.value = def.tx(payload.value);
			};
		});
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/doc.js
		var Doc = class {
			constructor(args = []) {
				this.content = [];
				this.indent = 0;
				if (this) this.args = args;
			}
			indented(fn) {
				this.indent += 1;
				fn(this);
				this.indent -= 1;
			}
			write(arg) {
				if (typeof arg === "function") {
					arg(this, { execution: "sync" });
					arg(this, { execution: "async" });
					return;
				}
				const lines = arg.split("\n").filter((x) => x);
				const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
				const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
				for (const line of dedented) this.content.push(line);
			}
			compile() {
				const F = Function;
				const args = this?.args;
				const lines = [...(this?.content ?? [``]).map((x) => `  ${x}`)];
				return new F(...args, lines.join("\n"));
			}
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/versions.js
		const version = {
			major: 4,
			minor: 4,
			patch: 3
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/schemas.js
		const $ZodType = /*@__PURE__*/ $constructor("$ZodType", (inst, def) => {
			var _a;
			inst ?? (inst = {});
			inst._zod.def = def;
			inst._zod.bag = inst._zod.bag || {};
			inst._zod.version = version;
			const checks = [...inst._zod.def.checks ?? []];
			if (inst._zod.traits.has("$ZodCheck")) checks.unshift(inst);
			for (const ch of checks) for (const fn of ch._zod.onattach) fn(inst);
			if (checks.length === 0) {
				(_a = inst._zod).deferred ?? (_a.deferred = []);
				inst._zod.deferred?.push(() => {
					inst._zod.run = inst._zod.parse;
				});
			} else {
				const runChecks = (payload, checks, ctx) => {
					let isAborted = aborted(payload);
					let asyncResult;
					for (const ch of checks) {
						if (ch._zod.def.when) {
							if (explicitlyAborted(payload)) continue;
							if (!ch._zod.def.when(payload)) continue;
						} else if (isAborted) continue;
						const currLen = payload.issues.length;
						const _ = ch._zod.check(payload);
						if (_ instanceof Promise && ctx?.async === false) throw new $ZodAsyncError();
						if (asyncResult || _ instanceof Promise) asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
							await _;
							if (payload.issues.length === currLen) return;
							if (!isAborted) isAborted = aborted(payload, currLen);
						});
						else {
							if (payload.issues.length === currLen) continue;
							if (!isAborted) isAborted = aborted(payload, currLen);
						}
					}
					if (asyncResult) return asyncResult.then(() => {
						return payload;
					});
					return payload;
				};
				const handleCanaryResult = (canary, payload, ctx) => {
					if (aborted(canary)) {
						canary.aborted = true;
						return canary;
					}
					const checkResult = runChecks(payload, checks, ctx);
					if (checkResult instanceof Promise) {
						if (ctx.async === false) throw new $ZodAsyncError();
						return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
					}
					return inst._zod.parse(checkResult, ctx);
				};
				inst._zod.run = (payload, ctx) => {
					if (ctx.skipChecks) return inst._zod.parse(payload, ctx);
					if (ctx.direction === "backward") {
						const canary = inst._zod.parse({
							value: payload.value,
							issues: []
						}, {
							...ctx,
							skipChecks: true
						});
						if (canary instanceof Promise) return canary.then((canary) => {
							return handleCanaryResult(canary, payload, ctx);
						});
						return handleCanaryResult(canary, payload, ctx);
					}
					const result = inst._zod.parse(payload, ctx);
					if (result instanceof Promise) {
						if (ctx.async === false) throw new $ZodAsyncError();
						return result.then((result) => runChecks(result, checks, ctx));
					}
					return runChecks(result, checks, ctx);
				};
			}
			defineLazy(inst, "~standard", () => ({
				validate: (value) => {
					try {
						const r = safeParse$1(inst, value);
						return r.success ? { value: r.data } : { issues: r.error?.issues };
					} catch (_) {
						return safeParseAsync$1(inst, value).then((r) => r.success ? { value: r.data } : { issues: r.error?.issues });
					}
				},
				vendor: "zod",
				version: 1
			}));
		});
		const $ZodString = /*@__PURE__*/ $constructor("$ZodString", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.pattern = [...inst?._zod.bag?.patterns ?? []].pop() ?? string$1(inst._zod.bag);
			inst._zod.parse = (payload, _) => {
				if (def.coerce) try {
					payload.value = String(payload.value);
				} catch (_) {}
				if (typeof payload.value === "string") return payload;
				payload.issues.push({
					expected: "string",
					code: "invalid_type",
					input: payload.value,
					inst
				});
				return payload;
			};
		});
		const $ZodStringFormat = /*@__PURE__*/ $constructor("$ZodStringFormat", (inst, def) => {
			$ZodCheckStringFormat.init(inst, def);
			$ZodString.init(inst, def);
		});
		const $ZodGUID = /*@__PURE__*/ $constructor("$ZodGUID", (inst, def) => {
			def.pattern ?? (def.pattern = guid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodUUID = /*@__PURE__*/ $constructor("$ZodUUID", (inst, def) => {
			if (def.version) {
				const v = {
					v1: 1,
					v2: 2,
					v3: 3,
					v4: 4,
					v5: 5,
					v6: 6,
					v7: 7,
					v8: 8
				}[def.version];
				if (v === void 0) throw new Error(`Invalid UUID version: "${def.version}"`);
				def.pattern ?? (def.pattern = uuid(v));
			} else def.pattern ?? (def.pattern = uuid());
			$ZodStringFormat.init(inst, def);
		});
		const $ZodEmail = /*@__PURE__*/ $constructor("$ZodEmail", (inst, def) => {
			def.pattern ?? (def.pattern = email);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodURL = /*@__PURE__*/ $constructor("$ZodURL", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				try {
					const trimmed = payload.value.trim();
					if (!def.normalize && def.protocol?.source === httpProtocol.source) {
						if (!/^https?:\/\//i.test(trimmed)) {
							payload.issues.push({
								code: "invalid_format",
								format: "url",
								note: "Invalid URL format",
								input: payload.value,
								inst,
								continue: !def.abort
							});
							return;
						}
					}
					const url = new URL(trimmed);
					if (def.hostname) {
						def.hostname.lastIndex = 0;
						if (!def.hostname.test(url.hostname)) payload.issues.push({
							code: "invalid_format",
							format: "url",
							note: "Invalid hostname",
							pattern: def.hostname.source,
							input: payload.value,
							inst,
							continue: !def.abort
						});
					}
					if (def.protocol) {
						def.protocol.lastIndex = 0;
						if (!def.protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol)) payload.issues.push({
							code: "invalid_format",
							format: "url",
							note: "Invalid protocol",
							pattern: def.protocol.source,
							input: payload.value,
							inst,
							continue: !def.abort
						});
					}
					if (def.normalize) payload.value = url.href;
					else payload.value = trimmed;
					return;
				} catch (_) {
					payload.issues.push({
						code: "invalid_format",
						format: "url",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		const $ZodEmoji = /*@__PURE__*/ $constructor("$ZodEmoji", (inst, def) => {
			def.pattern ?? (def.pattern = emoji());
			$ZodStringFormat.init(inst, def);
		});
		const $ZodNanoID = /*@__PURE__*/ $constructor("$ZodNanoID", (inst, def) => {
			def.pattern ?? (def.pattern = nanoid);
			$ZodStringFormat.init(inst, def);
		});
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link $ZodCUID2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const $ZodCUID = /*@__PURE__*/ $constructor("$ZodCUID", (inst, def) => {
			def.pattern ?? (def.pattern = cuid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodCUID2 = /*@__PURE__*/ $constructor("$ZodCUID2", (inst, def) => {
			def.pattern ?? (def.pattern = cuid2);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodULID = /*@__PURE__*/ $constructor("$ZodULID", (inst, def) => {
			def.pattern ?? (def.pattern = ulid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodXID = /*@__PURE__*/ $constructor("$ZodXID", (inst, def) => {
			def.pattern ?? (def.pattern = xid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodKSUID = /*@__PURE__*/ $constructor("$ZodKSUID", (inst, def) => {
			def.pattern ?? (def.pattern = ksuid);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODateTime = /*@__PURE__*/ $constructor("$ZodISODateTime", (inst, def) => {
			def.pattern ?? (def.pattern = datetime$1(def));
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODate = /*@__PURE__*/ $constructor("$ZodISODate", (inst, def) => {
			def.pattern ?? (def.pattern = date$1);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISOTime = /*@__PURE__*/ $constructor("$ZodISOTime", (inst, def) => {
			def.pattern ?? (def.pattern = time$1(def));
			$ZodStringFormat.init(inst, def);
		});
		const $ZodISODuration = /*@__PURE__*/ $constructor("$ZodISODuration", (inst, def) => {
			def.pattern ?? (def.pattern = duration$1);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodIPv4 = /*@__PURE__*/ $constructor("$ZodIPv4", (inst, def) => {
			def.pattern ?? (def.pattern = ipv4);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.format = `ipv4`;
		});
		const $ZodIPv6 = /*@__PURE__*/ $constructor("$ZodIPv6", (inst, def) => {
			def.pattern ?? (def.pattern = ipv6);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.format = `ipv6`;
			inst._zod.check = (payload) => {
				try {
					new URL(`http://[${payload.value}]`);
				} catch {
					payload.issues.push({
						code: "invalid_format",
						format: "ipv6",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		const $ZodCIDRv4 = /*@__PURE__*/ $constructor("$ZodCIDRv4", (inst, def) => {
			def.pattern ?? (def.pattern = cidrv4);
			$ZodStringFormat.init(inst, def);
		});
		const $ZodCIDRv6 = /*@__PURE__*/ $constructor("$ZodCIDRv6", (inst, def) => {
			def.pattern ?? (def.pattern = cidrv6);
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				const parts = payload.value.split("/");
				try {
					if (parts.length !== 2) throw new Error();
					const [address, prefix] = parts;
					if (!prefix) throw new Error();
					const prefixNum = Number(prefix);
					if (`${prefixNum}` !== prefix) throw new Error();
					if (prefixNum < 0 || prefixNum > 128) throw new Error();
					new URL(`http://[${address}]`);
				} catch {
					payload.issues.push({
						code: "invalid_format",
						format: "cidrv6",
						input: payload.value,
						inst,
						continue: !def.abort
					});
				}
			};
		});
		function isValidBase64(data) {
			if (data === "") return true;
			if (/\s/.test(data)) return false;
			if (data.length % 4 !== 0) return false;
			try {
				atob(data);
				return true;
			} catch {
				return false;
			}
		}
		const $ZodBase64 = /*@__PURE__*/ $constructor("$ZodBase64", (inst, def) => {
			def.pattern ?? (def.pattern = base64);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.contentEncoding = "base64";
			inst._zod.check = (payload) => {
				if (isValidBase64(payload.value)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "base64",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		function isValidBase64URL(data) {
			if (!base64url.test(data)) return false;
			const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
			return isValidBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
		}
		const $ZodBase64URL = /*@__PURE__*/ $constructor("$ZodBase64URL", (inst, def) => {
			def.pattern ?? (def.pattern = base64url);
			$ZodStringFormat.init(inst, def);
			inst._zod.bag.contentEncoding = "base64url";
			inst._zod.check = (payload) => {
				if (isValidBase64URL(payload.value)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "base64url",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodE164 = /*@__PURE__*/ $constructor("$ZodE164", (inst, def) => {
			def.pattern ?? (def.pattern = e164);
			$ZodStringFormat.init(inst, def);
		});
		function isValidJWT(token, algorithm = null) {
			try {
				const tokensParts = token.split(".");
				if (tokensParts.length !== 3) return false;
				const [header] = tokensParts;
				if (!header) return false;
				const parsedHeader = JSON.parse(atob(header));
				if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT") return false;
				if (!parsedHeader.alg) return false;
				if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm)) return false;
				return true;
			} catch {
				return false;
			}
		}
		const $ZodJWT = /*@__PURE__*/ $constructor("$ZodJWT", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			inst._zod.check = (payload) => {
				if (isValidJWT(payload.value, def.alg)) return;
				payload.issues.push({
					code: "invalid_format",
					format: "jwt",
					input: payload.value,
					inst,
					continue: !def.abort
				});
			};
		});
		const $ZodBoolean = /*@__PURE__*/ $constructor("$ZodBoolean", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.pattern = boolean$1;
			inst._zod.parse = (payload, _ctx) => {
				if (def.coerce) try {
					payload.value = Boolean(payload.value);
				} catch (_) {}
				const input = payload.value;
				if (typeof input === "boolean") return payload;
				payload.issues.push({
					expected: "boolean",
					code: "invalid_type",
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodUnknown = /*@__PURE__*/ $constructor("$ZodUnknown", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload) => payload;
		});
		const $ZodNever = /*@__PURE__*/ $constructor("$ZodNever", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, _ctx) => {
				payload.issues.push({
					expected: "never",
					code: "invalid_type",
					input: payload.value,
					inst
				});
				return payload;
			};
		});
		const $ZodVoid = /*@__PURE__*/ $constructor("$ZodVoid", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, _ctx) => {
				const input = payload.value;
				if (typeof input === "undefined") return payload;
				payload.issues.push({
					expected: "void",
					code: "invalid_type",
					input,
					inst
				});
				return payload;
			};
		});
		function handleArrayResult(result, final, index) {
			if (result.issues.length) final.issues.push(...prefixIssues(index, result.issues));
			final.value[index] = result.value;
		}
		const $ZodArray = /*@__PURE__*/ $constructor("$ZodArray", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				if (!Array.isArray(input)) {
					payload.issues.push({
						expected: "array",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				payload.value = Array(input.length);
				const proms = [];
				for (let i = 0; i < input.length; i++) {
					const item = input[i];
					const result = def.element._zod.run({
						value: item,
						issues: []
					}, ctx);
					if (result instanceof Promise) proms.push(result.then((result) => handleArrayResult(result, payload, i)));
					else handleArrayResult(result, payload, i);
				}
				if (proms.length) return Promise.all(proms).then(() => payload);
				return payload;
			};
		});
		function handlePropertyResult(result, final, key, input, isOptionalIn, isOptionalOut) {
			const isPresent = key in input;
			if (result.issues.length) {
				if (isOptionalIn && isOptionalOut && !isPresent) return;
				final.issues.push(...prefixIssues(key, result.issues));
			}
			if (!isPresent && !isOptionalIn) {
				if (!result.issues.length) final.issues.push({
					code: "invalid_type",
					expected: "nonoptional",
					input: void 0,
					path: [key]
				});
				return;
			}
			if (result.value === void 0) {
				if (isPresent) final.value[key] = void 0;
			} else final.value[key] = result.value;
		}
		function normalizeDef(def) {
			const keys = Object.keys(def.shape);
			for (const k of keys) if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) throw new Error(`Invalid element at key "${k}": expected a Zod schema`);
			const okeys = optionalKeys(def.shape);
			return {
				...def,
				keys,
				keySet: new Set(keys),
				numKeys: keys.length,
				optionalKeys: new Set(okeys)
			};
		}
		function handleCatchall(proms, input, payload, ctx, def, inst) {
			const unrecognized = [];
			const keySet = def.keySet;
			const _catchall = def.catchall._zod;
			const t = _catchall.def.type;
			const isOptionalIn = _catchall.optin === "optional";
			const isOptionalOut = _catchall.optout === "optional";
			for (const key in input) {
				if (key === "__proto__") continue;
				if (keySet.has(key)) continue;
				if (t === "never") {
					unrecognized.push(key);
					continue;
				}
				const r = _catchall.run({
					value: input[key],
					issues: []
				}, ctx);
				if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
				else handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
			}
			if (unrecognized.length) payload.issues.push({
				code: "unrecognized_keys",
				keys: unrecognized,
				input,
				inst
			});
			if (!proms.length) return payload;
			return Promise.all(proms).then(() => {
				return payload;
			});
		}
		const $ZodObject = /*@__PURE__*/ $constructor("$ZodObject", (inst, def) => {
			$ZodType.init(inst, def);
			if (!Object.getOwnPropertyDescriptor(def, "shape")?.get) {
				const sh = def.shape;
				Object.defineProperty(def, "shape", { get: () => {
					const newSh = { ...sh };
					Object.defineProperty(def, "shape", { value: newSh });
					return newSh;
				} });
			}
			const _normalized = cached(() => normalizeDef(def));
			defineLazy(inst._zod, "propValues", () => {
				const shape = def.shape;
				const propValues = {};
				for (const key in shape) {
					const field = shape[key]._zod;
					if (field.values) {
						propValues[key] ?? (propValues[key] = /* @__PURE__ */ new Set());
						for (const v of field.values) propValues[key].add(v);
					}
				}
				return propValues;
			});
			const isObject$1 = isObject;
			const catchall = def.catchall;
			let value;
			inst._zod.parse = (payload, ctx) => {
				value ?? (value = _normalized.value);
				const input = payload.value;
				if (!isObject$1(input)) {
					payload.issues.push({
						expected: "object",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				payload.value = {};
				const proms = [];
				const shape = value.shape;
				for (const key of value.keys) {
					const el = shape[key];
					const isOptionalIn = el._zod.optin === "optional";
					const isOptionalOut = el._zod.optout === "optional";
					const r = el._zod.run({
						value: input[key],
						issues: []
					}, ctx);
					if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut)));
					else handlePropertyResult(r, payload, key, input, isOptionalIn, isOptionalOut);
				}
				if (!catchall) return proms.length ? Promise.all(proms).then(() => payload) : payload;
				return handleCatchall(proms, input, payload, ctx, _normalized.value, inst);
			};
		});
		const $ZodObjectJIT = /*@__PURE__*/ $constructor("$ZodObjectJIT", (inst, def) => {
			$ZodObject.init(inst, def);
			const superParse = inst._zod.parse;
			const _normalized = cached(() => normalizeDef(def));
			const generateFastpass = (shape) => {
				const doc = new Doc([
					"shape",
					"payload",
					"ctx"
				]);
				const normalized = _normalized.value;
				const parseStr = (key) => {
					const k = esc(key);
					return `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
				};
				doc.write(`const input = payload.value;`);
				const ids = Object.create(null);
				let counter = 0;
				for (const key of normalized.keys) ids[key] = `key_${counter++}`;
				doc.write(`const newResult = {};`);
				for (const key of normalized.keys) {
					const id = ids[key];
					const k = esc(key);
					const schema = shape[key];
					const isOptionalIn = schema?._zod?.optin === "optional";
					const isOptionalOut = schema?._zod?.optout === "optional";
					doc.write(`const ${id} = ${parseStr(key)};`);
					if (isOptionalIn && isOptionalOut) doc.write(`
        if (${id}.issues.length) {
          if (${k} in input) {
            payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
              ...iss,
              path: iss.path ? [${k}, ...iss.path] : [${k}]
            })));
          }
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
					else if (!isOptionalIn) doc.write(`
        const ${id}_present = ${k} in input;
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
        }

        if (${id}_present) {
          if (${id}.value === undefined) {
            newResult[${k}] = undefined;
          } else {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
					else doc.write(`
        if (${id}.issues.length) {
          payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${k}, ...iss.path] : [${k}]
          })));
        }
        
        if (${id}.value === undefined) {
          if (${k} in input) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }
        
      `);
				}
				doc.write(`payload.value = newResult;`);
				doc.write(`return payload;`);
				const fn = doc.compile();
				return (payload, ctx) => fn(shape, payload, ctx);
			};
			let fastpass;
			const isObject$2 = isObject;
			const jit = !globalConfig.jitless;
			const fastEnabled = jit && allowsEval.value;
			const catchall = def.catchall;
			let value;
			inst._zod.parse = (payload, ctx) => {
				value ?? (value = _normalized.value);
				const input = payload.value;
				if (!isObject$2(input)) {
					payload.issues.push({
						expected: "object",
						code: "invalid_type",
						input,
						inst
					});
					return payload;
				}
				if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
					if (!fastpass) fastpass = generateFastpass(def.shape);
					payload = fastpass(payload, ctx);
					if (!catchall) return payload;
					return handleCatchall([], input, payload, ctx, value, inst);
				}
				return superParse(payload, ctx);
			};
		});
		function handleUnionResults(results, final, inst, ctx) {
			for (const result of results) if (result.issues.length === 0) {
				final.value = result.value;
				return final;
			}
			const nonaborted = results.filter((r) => !aborted(r));
			if (nonaborted.length === 1) {
				final.value = nonaborted[0].value;
				return nonaborted[0];
			}
			final.issues.push({
				code: "invalid_union",
				input: final.value,
				inst,
				errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
			});
			return final;
		}
		const $ZodUnion = /*@__PURE__*/ $constructor("$ZodUnion", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "optin", () => def.options.some((o) => o._zod.optin === "optional") ? "optional" : void 0);
			defineLazy(inst._zod, "optout", () => def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
			defineLazy(inst._zod, "values", () => {
				if (def.options.every((o) => o._zod.values)) return new Set(def.options.flatMap((option) => Array.from(option._zod.values)));
			});
			defineLazy(inst._zod, "pattern", () => {
				if (def.options.every((o) => o._zod.pattern)) {
					const patterns = def.options.map((o) => o._zod.pattern);
					return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
				}
			});
			const first = def.options.length === 1 ? def.options[0]._zod.run : null;
			inst._zod.parse = (payload, ctx) => {
				if (first) return first(payload, ctx);
				let async = false;
				const results = [];
				for (const option of def.options) {
					const result = option._zod.run({
						value: payload.value,
						issues: []
					}, ctx);
					if (result instanceof Promise) {
						results.push(result);
						async = true;
					} else {
						if (result.issues.length === 0) return result;
						results.push(result);
					}
				}
				if (!async) return handleUnionResults(results, payload, inst, ctx);
				return Promise.all(results).then((results) => {
					return handleUnionResults(results, payload, inst, ctx);
				});
			};
		});
		const $ZodIntersection = /*@__PURE__*/ $constructor("$ZodIntersection", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, ctx) => {
				const input = payload.value;
				const left = def.left._zod.run({
					value: input,
					issues: []
				}, ctx);
				const right = def.right._zod.run({
					value: input,
					issues: []
				}, ctx);
				if (left instanceof Promise || right instanceof Promise) return Promise.all([left, right]).then(([left, right]) => {
					return handleIntersectionResults(payload, left, right);
				});
				return handleIntersectionResults(payload, left, right);
			};
		});
		function mergeValues(a, b) {
			if (a === b) return {
				valid: true,
				data: a
			};
			if (a instanceof Date && b instanceof Date && +a === +b) return {
				valid: true,
				data: a
			};
			if (isPlainObject(a) && isPlainObject(b)) {
				const bKeys = Object.keys(b);
				const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
				const newObj = {
					...a,
					...b
				};
				for (const key of sharedKeys) {
					const sharedValue = mergeValues(a[key], b[key]);
					if (!sharedValue.valid) return {
						valid: false,
						mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
					};
					newObj[key] = sharedValue.data;
				}
				return {
					valid: true,
					data: newObj
				};
			}
			if (Array.isArray(a) && Array.isArray(b)) {
				if (a.length !== b.length) return {
					valid: false,
					mergeErrorPath: []
				};
				const newArray = [];
				for (let index = 0; index < a.length; index++) {
					const itemA = a[index];
					const itemB = b[index];
					const sharedValue = mergeValues(itemA, itemB);
					if (!sharedValue.valid) return {
						valid: false,
						mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
					};
					newArray.push(sharedValue.data);
				}
				return {
					valid: true,
					data: newArray
				};
			}
			return {
				valid: false,
				mergeErrorPath: []
			};
		}
		function handleIntersectionResults(result, left, right) {
			const unrecKeys = /* @__PURE__ */ new Map();
			let unrecIssue;
			for (const iss of left.issues) if (iss.code === "unrecognized_keys") {
				unrecIssue ?? (unrecIssue = iss);
				for (const k of iss.keys) {
					if (!unrecKeys.has(k)) unrecKeys.set(k, {});
					unrecKeys.get(k).l = true;
				}
			} else result.issues.push(iss);
			for (const iss of right.issues) if (iss.code === "unrecognized_keys") for (const k of iss.keys) {
				if (!unrecKeys.has(k)) unrecKeys.set(k, {});
				unrecKeys.get(k).r = true;
			}
			else result.issues.push(iss);
			const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
			if (bothKeys.length && unrecIssue) result.issues.push({
				...unrecIssue,
				keys: bothKeys
			});
			if (aborted(result)) return result;
			const merged = mergeValues(left.value, right.value);
			if (!merged.valid) throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
			result.value = merged.data;
			return result;
		}
		const $ZodEnum = /*@__PURE__*/ $constructor("$ZodEnum", (inst, def) => {
			$ZodType.init(inst, def);
			const values = getEnumValues(def.entries);
			const valuesSet = new Set(values);
			inst._zod.values = valuesSet;
			inst._zod.pattern = new RegExp(`^(${values.filter((k) => propertyKeyTypes.has(typeof k)).map((o) => typeof o === "string" ? escapeRegex(o) : o.toString()).join("|")})$`);
			inst._zod.parse = (payload, _ctx) => {
				const input = payload.value;
				if (valuesSet.has(input)) return payload;
				payload.issues.push({
					code: "invalid_value",
					values,
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodLiteral = /*@__PURE__*/ $constructor("$ZodLiteral", (inst, def) => {
			$ZodType.init(inst, def);
			if (def.values.length === 0) throw new Error("Cannot create literal schema with no valid values");
			const values = new Set(def.values);
			inst._zod.values = values;
			inst._zod.pattern = new RegExp(`^(${def.values.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$`);
			inst._zod.parse = (payload, _ctx) => {
				const input = payload.value;
				if (values.has(input)) return payload;
				payload.issues.push({
					code: "invalid_value",
					values: def.values,
					input,
					inst
				});
				return payload;
			};
		});
		const $ZodTransform = /*@__PURE__*/ $constructor("$ZodTransform", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
				const _out = def.transform(payload.value, payload);
				if (ctx.async) return (_out instanceof Promise ? _out : Promise.resolve(_out)).then((output) => {
					payload.value = output;
					payload.fallback = true;
					return payload;
				});
				if (_out instanceof Promise) throw new $ZodAsyncError();
				payload.value = _out;
				payload.fallback = true;
				return payload;
			};
		});
		function handleOptionalResult(result, input) {
			if (input === void 0 && (result.issues.length || result.fallback)) return {
				issues: [],
				value: void 0
			};
			return result;
		}
		const $ZodOptional = /*@__PURE__*/ $constructor("$ZodOptional", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			inst._zod.optout = "optional";
			defineLazy(inst._zod, "values", () => {
				return def.innerType._zod.values ? new Set([...def.innerType._zod.values, void 0]) : void 0;
			});
			defineLazy(inst._zod, "pattern", () => {
				const pattern = def.innerType._zod.pattern;
				return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				if (def.innerType._zod.optin === "optional") {
					const input = payload.value;
					const result = def.innerType._zod.run(payload, ctx);
					if (result instanceof Promise) return result.then((r) => handleOptionalResult(r, input));
					return handleOptionalResult(result, input);
				}
				if (payload.value === void 0) return payload;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodExactOptional = /*@__PURE__*/ $constructor("$ZodExactOptional", (inst, def) => {
			$ZodOptional.init(inst, def);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			defineLazy(inst._zod, "pattern", () => def.innerType._zod.pattern);
			inst._zod.parse = (payload, ctx) => {
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodNullable = /*@__PURE__*/ $constructor("$ZodNullable", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "optin", () => def.innerType._zod.optin);
			defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
			defineLazy(inst._zod, "pattern", () => {
				const pattern = def.innerType._zod.pattern;
				return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
			});
			defineLazy(inst._zod, "values", () => {
				return def.innerType._zod.values ? new Set([...def.innerType._zod.values, null]) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				if (payload.value === null) return payload;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodDefault = /*@__PURE__*/ $constructor("$ZodDefault", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				if (payload.value === void 0) {
					payload.value = def.defaultValue;
					/**
					* $ZodDefault returns the default value immediately in forward direction.
					* It doesn't pass the default value into the validator ("prefault"). There's no reason to pass the default value through validation. The validity of the default is enforced by TypeScript statically. Otherwise, it's the responsibility of the user to ensure the default is valid. In the case of pipes with divergent in/out types, you can specify the default on the `in` schema of your ZodPipe to set a "prefault" for the pipe.   */
					return payload;
				}
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => handleDefaultResult(result, def));
				return handleDefaultResult(result, def);
			};
		});
		function handleDefaultResult(payload, def) {
			if (payload.value === void 0) payload.value = def.defaultValue;
			return payload;
		}
		const $ZodPrefault = /*@__PURE__*/ $constructor("$ZodPrefault", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				if (payload.value === void 0) payload.value = def.defaultValue;
				return def.innerType._zod.run(payload, ctx);
			};
		});
		const $ZodNonOptional = /*@__PURE__*/ $constructor("$ZodNonOptional", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "values", () => {
				const v = def.innerType._zod.values;
				return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
			});
			inst._zod.parse = (payload, ctx) => {
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => handleNonOptionalResult(result, inst));
				return handleNonOptionalResult(result, inst);
			};
		});
		function handleNonOptionalResult(payload, inst) {
			if (!payload.issues.length && payload.value === void 0) payload.issues.push({
				code: "invalid_type",
				expected: "nonoptional",
				input: payload.value,
				inst
			});
			return payload;
		}
		const $ZodCatch = /*@__PURE__*/ $constructor("$ZodCatch", (inst, def) => {
			$ZodType.init(inst, def);
			inst._zod.optin = "optional";
			defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then((result) => {
					payload.value = result.value;
					if (result.issues.length) {
						payload.value = def.catchValue({
							...payload,
							error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
							input: payload.value
						});
						payload.issues = [];
						payload.fallback = true;
					}
					return payload;
				});
				payload.value = result.value;
				if (result.issues.length) {
					payload.value = def.catchValue({
						...payload,
						error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
						input: payload.value
					});
					payload.issues = [];
					payload.fallback = true;
				}
				return payload;
			};
		});
		const $ZodPipe = /*@__PURE__*/ $constructor("$ZodPipe", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "values", () => def.in._zod.values);
			defineLazy(inst._zod, "optin", () => def.in._zod.optin);
			defineLazy(inst._zod, "optout", () => def.out._zod.optout);
			defineLazy(inst._zod, "propValues", () => def.in._zod.propValues);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") {
					const right = def.out._zod.run(payload, ctx);
					if (right instanceof Promise) return right.then((right) => handlePipeResult(right, def.in, ctx));
					return handlePipeResult(right, def.in, ctx);
				}
				const left = def.in._zod.run(payload, ctx);
				if (left instanceof Promise) return left.then((left) => handlePipeResult(left, def.out, ctx));
				return handlePipeResult(left, def.out, ctx);
			};
		});
		function handlePipeResult(left, next, ctx) {
			if (left.issues.length) {
				left.aborted = true;
				return left;
			}
			return next._zod.run({
				value: left.value,
				issues: left.issues,
				fallback: left.fallback
			}, ctx);
		}
		const $ZodReadonly = /*@__PURE__*/ $constructor("$ZodReadonly", (inst, def) => {
			$ZodType.init(inst, def);
			defineLazy(inst._zod, "propValues", () => def.innerType._zod.propValues);
			defineLazy(inst._zod, "values", () => def.innerType._zod.values);
			defineLazy(inst._zod, "optin", () => def.innerType?._zod?.optin);
			defineLazy(inst._zod, "optout", () => def.innerType?._zod?.optout);
			inst._zod.parse = (payload, ctx) => {
				if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
				const result = def.innerType._zod.run(payload, ctx);
				if (result instanceof Promise) return result.then(handleReadonlyResult);
				return handleReadonlyResult(result);
			};
		});
		function handleReadonlyResult(payload) {
			payload.value = Object.freeze(payload.value);
			return payload;
		}
		const $ZodCustom = /*@__PURE__*/ $constructor("$ZodCustom", (inst, def) => {
			$ZodCheck.init(inst, def);
			$ZodType.init(inst, def);
			inst._zod.parse = (payload, _) => {
				return payload;
			};
			inst._zod.check = (payload) => {
				const input = payload.value;
				const r = def.fn(input);
				if (r instanceof Promise) return r.then((r) => handleRefineResult(r, payload, input, inst));
				handleRefineResult(r, payload, input, inst);
			};
		});
		function handleRefineResult(result, payload, input, inst) {
			if (!result) {
				const _iss = {
					code: "custom",
					input,
					inst,
					path: [...inst._zod.def.path ?? []],
					continue: !inst._zod.def.abort
				};
				if (inst._zod.def.params) _iss.params = inst._zod.def.params;
				payload.issues.push(issue(_iss));
			}
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/registries.js
		var _a;
		var $ZodRegistry = class {
			constructor() {
				this._map = /* @__PURE__ */ new WeakMap();
				this._idmap = /* @__PURE__ */ new Map();
			}
			add(schema, ..._meta) {
				const meta = _meta[0];
				this._map.set(schema, meta);
				if (meta && typeof meta === "object" && "id" in meta) this._idmap.set(meta.id, schema);
				return this;
			}
			clear() {
				this._map = /* @__PURE__ */ new WeakMap();
				this._idmap = /* @__PURE__ */ new Map();
				return this;
			}
			remove(schema) {
				const meta = this._map.get(schema);
				if (meta && typeof meta === "object" && "id" in meta) this._idmap.delete(meta.id);
				this._map.delete(schema);
				return this;
			}
			get(schema) {
				const p = schema._zod.parent;
				if (p) {
					const pm = { ...this.get(p) ?? {} };
					delete pm.id;
					const f = {
						...pm,
						...this._map.get(schema)
					};
					return Object.keys(f).length ? f : void 0;
				}
				return this._map.get(schema);
			}
			has(schema) {
				return this._map.has(schema);
			}
		};
		function registry() {
			return new $ZodRegistry();
		}
		(_a = globalThis).__zod_globalRegistry ?? (_a.__zod_globalRegistry = registry());
		const globalRegistry = globalThis.__zod_globalRegistry;
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/api.js
		// @__NO_SIDE_EFFECTS__
		function _string(Class, params) {
			return new Class({
				type: "string",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _email(Class, params) {
			return new Class({
				type: "string",
				format: "email",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _guid(Class, params) {
			return new Class({
				type: "string",
				format: "guid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuid(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv4(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v4",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv6(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v6",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uuidv7(Class, params) {
			return new Class({
				type: "string",
				format: "uuid",
				check: "string_format",
				abort: false,
				version: "v7",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _url(Class, params) {
			return new Class({
				type: "string",
				format: "url",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _emoji(Class, params) {
			return new Class({
				type: "string",
				format: "emoji",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _nanoid(Class, params) {
			return new Class({
				type: "string",
				format: "nanoid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link _cuid2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		// @__NO_SIDE_EFFECTS__
		function _cuid(Class, params) {
			return new Class({
				type: "string",
				format: "cuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cuid2(Class, params) {
			return new Class({
				type: "string",
				format: "cuid2",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ulid(Class, params) {
			return new Class({
				type: "string",
				format: "ulid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _xid(Class, params) {
			return new Class({
				type: "string",
				format: "xid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ksuid(Class, params) {
			return new Class({
				type: "string",
				format: "ksuid",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ipv4(Class, params) {
			return new Class({
				type: "string",
				format: "ipv4",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _ipv6(Class, params) {
			return new Class({
				type: "string",
				format: "ipv6",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cidrv4(Class, params) {
			return new Class({
				type: "string",
				format: "cidrv4",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _cidrv6(Class, params) {
			return new Class({
				type: "string",
				format: "cidrv6",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _base64(Class, params) {
			return new Class({
				type: "string",
				format: "base64",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _base64url(Class, params) {
			return new Class({
				type: "string",
				format: "base64url",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _e164(Class, params) {
			return new Class({
				type: "string",
				format: "e164",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _jwt(Class, params) {
			return new Class({
				type: "string",
				format: "jwt",
				check: "string_format",
				abort: false,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDateTime(Class, params) {
			return new Class({
				type: "string",
				format: "datetime",
				check: "string_format",
				offset: false,
				local: false,
				precision: null,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDate(Class, params) {
			return new Class({
				type: "string",
				format: "date",
				check: "string_format",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoTime(Class, params) {
			return new Class({
				type: "string",
				format: "time",
				check: "string_format",
				precision: null,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _isoDuration(Class, params) {
			return new Class({
				type: "string",
				format: "duration",
				check: "string_format",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _boolean(Class, params) {
			return new Class({
				type: "boolean",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _unknown(Class) {
			return new Class({ type: "unknown" });
		}
		// @__NO_SIDE_EFFECTS__
		function _never(Class, params) {
			return new Class({
				type: "never",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _void$1(Class, params) {
			return new Class({
				type: "void",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _maxLength(maximum, params) {
			return new $ZodCheckMaxLength({
				check: "max_length",
				...normalizeParams(params),
				maximum
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _minLength(minimum, params) {
			return new $ZodCheckMinLength({
				check: "min_length",
				...normalizeParams(params),
				minimum
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _length(length, params) {
			return new $ZodCheckLengthEquals({
				check: "length_equals",
				...normalizeParams(params),
				length
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _regex(pattern, params) {
			return new $ZodCheckRegex({
				check: "string_format",
				format: "regex",
				...normalizeParams(params),
				pattern
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _lowercase(params) {
			return new $ZodCheckLowerCase({
				check: "string_format",
				format: "lowercase",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _uppercase(params) {
			return new $ZodCheckUpperCase({
				check: "string_format",
				format: "uppercase",
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _includes(includes, params) {
			return new $ZodCheckIncludes({
				check: "string_format",
				format: "includes",
				...normalizeParams(params),
				includes
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _startsWith(prefix, params) {
			return new $ZodCheckStartsWith({
				check: "string_format",
				format: "starts_with",
				...normalizeParams(params),
				prefix
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _endsWith(suffix, params) {
			return new $ZodCheckEndsWith({
				check: "string_format",
				format: "ends_with",
				...normalizeParams(params),
				suffix
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _overwrite(tx) {
			return new $ZodCheckOverwrite({
				check: "overwrite",
				tx
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _normalize(form) {
			return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
		}
		// @__NO_SIDE_EFFECTS__
		function _trim() {
			return /* @__PURE__ */ _overwrite((input) => input.trim());
		}
		// @__NO_SIDE_EFFECTS__
		function _toLowerCase() {
			return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
		}
		// @__NO_SIDE_EFFECTS__
		function _toUpperCase() {
			return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
		}
		// @__NO_SIDE_EFFECTS__
		function _slugify() {
			return /* @__PURE__ */ _overwrite((input) => slugify(input));
		}
		// @__NO_SIDE_EFFECTS__
		function _array(Class, element, params) {
			return new Class({
				type: "array",
				element,
				...normalizeParams(params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _refine(Class, fn, _params) {
			return new Class({
				type: "custom",
				check: "custom",
				fn,
				...normalizeParams(_params)
			});
		}
		// @__NO_SIDE_EFFECTS__
		function _superRefine(fn, params) {
			const ch = /* @__PURE__ */ _check((payload) => {
				payload.addIssue = (issue$2) => {
					if (typeof issue$2 === "string") payload.issues.push(issue(issue$2, payload.value, ch._zod.def));
					else {
						const _issue = issue$2;
						if (_issue.fatal) _issue.continue = false;
						_issue.code ?? (_issue.code = "custom");
						_issue.input ?? (_issue.input = payload.value);
						_issue.inst ?? (_issue.inst = ch);
						_issue.continue ?? (_issue.continue = !ch._zod.def.abort);
						payload.issues.push(issue(_issue));
					}
				};
				return fn(payload.value, payload);
			}, params);
			return ch;
		}
		// @__NO_SIDE_EFFECTS__
		function _check(fn, params) {
			const ch = new $ZodCheck({
				check: "custom",
				...normalizeParams(params)
			});
			ch._zod.check = fn;
			return ch;
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/to-json-schema.js
		function initializeContext(params) {
			let target = params?.target ?? "draft-2020-12";
			if (target === "draft-4") target = "draft-04";
			if (target === "draft-7") target = "draft-07";
			return {
				processors: params.processors ?? {},
				metadataRegistry: params?.metadata ?? globalRegistry,
				target,
				unrepresentable: params?.unrepresentable ?? "throw",
				override: params?.override ?? (() => {}),
				io: params?.io ?? "output",
				counter: 0,
				seen: /* @__PURE__ */ new Map(),
				cycles: params?.cycles ?? "ref",
				reused: params?.reused ?? "inline",
				external: params?.external ?? void 0
			};
		}
		function process(schema, ctx, _params = {
			path: [],
			schemaPath: []
		}) {
			var _a;
			const def = schema._zod.def;
			const seen = ctx.seen.get(schema);
			if (seen) {
				seen.count++;
				if (_params.schemaPath.includes(schema)) seen.cycle = _params.path;
				return seen.schema;
			}
			const result = {
				schema: {},
				count: 1,
				cycle: void 0,
				path: _params.path
			};
			ctx.seen.set(schema, result);
			const overrideSchema = schema._zod.toJSONSchema?.();
			if (overrideSchema) result.schema = overrideSchema;
			else {
				const params = {
					..._params,
					schemaPath: [..._params.schemaPath, schema],
					path: _params.path
				};
				if (schema._zod.processJSONSchema) schema._zod.processJSONSchema(ctx, result.schema, params);
				else {
					const _json = result.schema;
					const processor = ctx.processors[def.type];
					if (!processor) throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
					processor(schema, ctx, _json, params);
				}
				const parent = schema._zod.parent;
				if (parent) {
					if (!result.ref) result.ref = parent;
					process(parent, ctx, params);
					ctx.seen.get(parent).isParent = true;
				}
			}
			const meta = ctx.metadataRegistry.get(schema);
			if (meta) Object.assign(result.schema, meta);
			if (ctx.io === "input" && isTransforming(schema)) {
				delete result.schema.examples;
				delete result.schema.default;
			}
			if (ctx.io === "input" && "_prefault" in result.schema) (_a = result.schema).default ?? (_a.default = result.schema._prefault);
			delete result.schema._prefault;
			return ctx.seen.get(schema).schema;
		}
		function extractDefs(ctx, schema) {
			const root = ctx.seen.get(schema);
			if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
			const idToSchema = /* @__PURE__ */ new Map();
			for (const entry of ctx.seen.entries()) {
				const id = ctx.metadataRegistry.get(entry[0])?.id;
				if (id) {
					const existing = idToSchema.get(id);
					if (existing && existing !== entry[0]) throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
					idToSchema.set(id, entry[0]);
				}
			}
			const makeURI = (entry) => {
				const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
				if (ctx.external) {
					const externalId = ctx.external.registry.get(entry[0])?.id;
					const uriGenerator = ctx.external.uri ?? ((id) => id);
					if (externalId) return { ref: uriGenerator(externalId) };
					const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
					entry[1].defId = id;
					return {
						defId: id,
						ref: `${uriGenerator("__shared")}#/${defsSegment}/${id}`
					};
				}
				if (entry[1] === root) return { ref: "#" };
				const defUriPrefix = `#/${defsSegment}/`;
				const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
				return {
					defId,
					ref: defUriPrefix + defId
				};
			};
			const extractToDef = (entry) => {
				if (entry[1].schema.$ref) return;
				const seen = entry[1];
				const { ref, defId } = makeURI(entry);
				seen.def = { ...seen.schema };
				if (defId) seen.defId = defId;
				const schema = seen.schema;
				for (const key in schema) delete schema[key];
				schema.$ref = ref;
			};
			if (ctx.cycles === "throw") for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (seen.cycle) throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
			}
			for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (schema === entry[0]) {
					extractToDef(entry);
					continue;
				}
				if (ctx.external) {
					const ext = ctx.external.registry.get(entry[0])?.id;
					if (schema !== entry[0] && ext) {
						extractToDef(entry);
						continue;
					}
				}
				if (ctx.metadataRegistry.get(entry[0])?.id) {
					extractToDef(entry);
					continue;
				}
				if (seen.cycle) {
					extractToDef(entry);
					continue;
				}
				if (seen.count > 1) {
					if (ctx.reused === "ref") {
						extractToDef(entry);
						continue;
					}
				}
			}
		}
		function finalize(ctx, schema) {
			const root = ctx.seen.get(schema);
			if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
			const flattenRef = (zodSchema) => {
				const seen = ctx.seen.get(zodSchema);
				if (seen.ref === null) return;
				const schema = seen.def ?? seen.schema;
				const _cached = { ...schema };
				const ref = seen.ref;
				seen.ref = null;
				if (ref) {
					flattenRef(ref);
					const refSeen = ctx.seen.get(ref);
					const refSchema = refSeen.schema;
					if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
						schema.allOf = schema.allOf ?? [];
						schema.allOf.push(refSchema);
					} else Object.assign(schema, refSchema);
					Object.assign(schema, _cached);
					if (zodSchema._zod.parent === ref) for (const key in schema) {
						if (key === "$ref" || key === "allOf") continue;
						if (!(key in _cached)) delete schema[key];
					}
					if (refSchema.$ref && refSeen.def) for (const key in schema) {
						if (key === "$ref" || key === "allOf") continue;
						if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) delete schema[key];
					}
				}
				const parent = zodSchema._zod.parent;
				if (parent && parent !== ref) {
					flattenRef(parent);
					const parentSeen = ctx.seen.get(parent);
					if (parentSeen?.schema.$ref) {
						schema.$ref = parentSeen.schema.$ref;
						if (parentSeen.def) for (const key in schema) {
							if (key === "$ref" || key === "allOf") continue;
							if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) delete schema[key];
						}
					}
				}
				ctx.override({
					zodSchema,
					jsonSchema: schema,
					path: seen.path ?? []
				});
			};
			for (const entry of [...ctx.seen.entries()].reverse()) flattenRef(entry[0]);
			const result = {};
			if (ctx.target === "draft-2020-12") result.$schema = "https://json-schema.org/draft/2020-12/schema";
			else if (ctx.target === "draft-07") result.$schema = "http://json-schema.org/draft-07/schema#";
			else if (ctx.target === "draft-04") result.$schema = "http://json-schema.org/draft-04/schema#";
			else if (ctx.target === "openapi-3.0") {}
			if (ctx.external?.uri) {
				const id = ctx.external.registry.get(schema)?.id;
				if (!id) throw new Error("Schema is missing an `id` property");
				result.$id = ctx.external.uri(id);
			}
			Object.assign(result, root.def ?? root.schema);
			const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
			if (rootMetaId !== void 0 && result.id === rootMetaId) delete result.id;
			const defs = ctx.external?.defs ?? {};
			for (const entry of ctx.seen.entries()) {
				const seen = entry[1];
				if (seen.def && seen.defId) {
					if (seen.def.id === seen.defId) delete seen.def.id;
					defs[seen.defId] = seen.def;
				}
			}
			if (ctx.external) {} else if (Object.keys(defs).length > 0) if (ctx.target === "draft-2020-12") result.$defs = defs;
			else result.definitions = defs;
			try {
				const finalized = JSON.parse(JSON.stringify(result));
				Object.defineProperty(finalized, "~standard", {
					value: {
						...schema["~standard"],
						jsonSchema: {
							input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
							output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
						}
					},
					enumerable: false,
					writable: false
				});
				return finalized;
			} catch (_err) {
				throw new Error("Error converting schema to JSON.");
			}
		}
		function isTransforming(_schema, _ctx) {
			const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
			if (ctx.seen.has(_schema)) return false;
			ctx.seen.add(_schema);
			const def = _schema._zod.def;
			if (def.type === "transform") return true;
			if (def.type === "array") return isTransforming(def.element, ctx);
			if (def.type === "set") return isTransforming(def.valueType, ctx);
			if (def.type === "lazy") return isTransforming(def.getter(), ctx);
			if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault") return isTransforming(def.innerType, ctx);
			if (def.type === "intersection") return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
			if (def.type === "record" || def.type === "map") return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
			if (def.type === "pipe") {
				if (_schema._zod.traits.has("$ZodCodec")) return true;
				return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
			}
			if (def.type === "object") {
				for (const key in def.shape) if (isTransforming(def.shape[key], ctx)) return true;
				return false;
			}
			if (def.type === "union") {
				for (const option of def.options) if (isTransforming(option, ctx)) return true;
				return false;
			}
			if (def.type === "tuple") {
				for (const item of def.items) if (isTransforming(item, ctx)) return true;
				if (def.rest && isTransforming(def.rest, ctx)) return true;
				return false;
			}
			return false;
		}
		/**
		* Creates a toJSONSchema method for a schema instance.
		* This encapsulates the logic of initializing context, processing, extracting defs, and finalizing.
		*/
		const createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
			const ctx = initializeContext({
				...params,
				processors
			});
			process(schema, ctx);
			extractDefs(ctx, schema);
			return finalize(ctx, schema);
		};
		const createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
			const { libraryOptions, target } = params ?? {};
			const ctx = initializeContext({
				...libraryOptions ?? {},
				target,
				io,
				processors
			});
			process(schema, ctx);
			extractDefs(ctx, schema);
			return finalize(ctx, schema);
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/core/json-schema-processors.js
		const formatMap = {
			guid: "uuid",
			url: "uri",
			datetime: "date-time",
			json_string: "json-string",
			regex: ""
		};
		const stringProcessor = (schema, ctx, _json, _params) => {
			const json = _json;
			json.type = "string";
			const { minimum, maximum, format, patterns, contentEncoding } = schema._zod.bag;
			if (typeof minimum === "number") json.minLength = minimum;
			if (typeof maximum === "number") json.maxLength = maximum;
			if (format) {
				json.format = formatMap[format] ?? format;
				if (json.format === "") delete json.format;
				if (format === "time") delete json.format;
			}
			if (contentEncoding) json.contentEncoding = contentEncoding;
			if (patterns && patterns.size > 0) {
				const regexes = [...patterns];
				if (regexes.length === 1) json.pattern = regexes[0].source;
				else if (regexes.length > 1) json.allOf = [...regexes.map((regex) => ({
					...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
					pattern: regex.source
				}))];
			}
		};
		const booleanProcessor = (_schema, _ctx, json, _params) => {
			json.type = "boolean";
		};
		const voidProcessor = (_schema, ctx, _json, _params) => {
			if (ctx.unrepresentable === "throw") throw new Error("Void cannot be represented in JSON Schema");
		};
		const neverProcessor = (_schema, _ctx, json, _params) => {
			json.not = {};
		};
		const enumProcessor = (schema, _ctx, json, _params) => {
			const def = schema._zod.def;
			const values = getEnumValues(def.entries);
			if (values.every((v) => typeof v === "number")) json.type = "number";
			if (values.every((v) => typeof v === "string")) json.type = "string";
			json.enum = values;
		};
		const literalProcessor = (schema, ctx, json, _params) => {
			const def = schema._zod.def;
			const vals = [];
			for (const val of def.values) if (val === void 0) {
				if (ctx.unrepresentable === "throw") throw new Error("Literal `undefined` cannot be represented in JSON Schema");
			} else if (typeof val === "bigint") if (ctx.unrepresentable === "throw") throw new Error("BigInt literals cannot be represented in JSON Schema");
			else vals.push(Number(val));
			else vals.push(val);
			if (vals.length === 0) {} else if (vals.length === 1) {
				const val = vals[0];
				json.type = val === null ? "null" : typeof val;
				if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") json.enum = [val];
				else json.const = val;
			} else {
				if (vals.every((v) => typeof v === "number")) json.type = "number";
				if (vals.every((v) => typeof v === "string")) json.type = "string";
				if (vals.every((v) => typeof v === "boolean")) json.type = "boolean";
				if (vals.every((v) => v === null)) json.type = "null";
				json.enum = vals;
			}
		};
		const customProcessor = (_schema, ctx, _json, _params) => {
			if (ctx.unrepresentable === "throw") throw new Error("Custom types cannot be represented in JSON Schema");
		};
		const transformProcessor = (_schema, ctx, _json, _params) => {
			if (ctx.unrepresentable === "throw") throw new Error("Transforms cannot be represented in JSON Schema");
		};
		const arrayProcessor = (schema, ctx, _json, params) => {
			const json = _json;
			const def = schema._zod.def;
			const { minimum, maximum } = schema._zod.bag;
			if (typeof minimum === "number") json.minItems = minimum;
			if (typeof maximum === "number") json.maxItems = maximum;
			json.type = "array";
			json.items = process(def.element, ctx, {
				...params,
				path: [...params.path, "items"]
			});
		};
		const objectProcessor = (schema, ctx, _json, params) => {
			const json = _json;
			const def = schema._zod.def;
			json.type = "object";
			json.properties = {};
			const shape = def.shape;
			for (const key in shape) json.properties[key] = process(shape[key], ctx, {
				...params,
				path: [
					...params.path,
					"properties",
					key
				]
			});
			const allKeys = new Set(Object.keys(shape));
			const requiredKeys = new Set([...allKeys].filter((key) => {
				const v = def.shape[key]._zod;
				if (ctx.io === "input") return v.optin === void 0;
				else return v.optout === void 0;
			}));
			if (requiredKeys.size > 0) json.required = Array.from(requiredKeys);
			if (def.catchall?._zod.def.type === "never") json.additionalProperties = false;
			else if (!def.catchall) {
				if (ctx.io === "output") json.additionalProperties = false;
			} else if (def.catchall) json.additionalProperties = process(def.catchall, ctx, {
				...params,
				path: [...params.path, "additionalProperties"]
			});
		};
		const unionProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const isExclusive = def.inclusive === false;
			const options = def.options.map((x, i) => process(x, ctx, {
				...params,
				path: [
					...params.path,
					isExclusive ? "oneOf" : "anyOf",
					i
				]
			}));
			if (isExclusive) json.oneOf = options;
			else json.anyOf = options;
		};
		const intersectionProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const a = process(def.left, ctx, {
				...params,
				path: [
					...params.path,
					"allOf",
					0
				]
			});
			const b = process(def.right, ctx, {
				...params,
				path: [
					...params.path,
					"allOf",
					1
				]
			});
			const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
			json.allOf = [...isSimpleIntersection(a) ? a.allOf : [a], ...isSimpleIntersection(b) ? b.allOf : [b]];
		};
		const nullableProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			const inner = process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			if (ctx.target === "openapi-3.0") {
				seen.ref = def.innerType;
				json.nullable = true;
			} else json.anyOf = [inner, { type: "null" }];
		};
		const nonoptionalProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
		};
		const defaultProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			json.default = JSON.parse(JSON.stringify(def.defaultValue));
		};
		const prefaultProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			if (ctx.io === "input") json._prefault = JSON.parse(JSON.stringify(def.defaultValue));
		};
		const catchProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			let catchValue;
			try {
				catchValue = def.catchValue(void 0);
			} catch {
				throw new Error("Dynamic catch values are not supported in JSON Schema");
			}
			json.default = catchValue;
		};
		const pipeProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			const inIsTransform = def.in._zod.traits.has("$ZodTransform");
			const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
			process(innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = innerType;
		};
		const readonlyProcessor = (schema, ctx, json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
			json.readOnly = true;
		};
		const optionalProcessor = (schema, ctx, _json, params) => {
			const def = schema._zod.def;
			process(def.innerType, ctx, params);
			const seen = ctx.seen.get(schema);
			seen.ref = def.innerType;
		};
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/iso.js
		const ZodISODateTime = /*@__PURE__*/ $constructor("ZodISODateTime", (inst, def) => {
			$ZodISODateTime.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function datetime(params) {
			return /* @__PURE__ */ _isoDateTime(ZodISODateTime, params);
		}
		const ZodISODate = /*@__PURE__*/ $constructor("ZodISODate", (inst, def) => {
			$ZodISODate.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function date(params) {
			return /* @__PURE__ */ _isoDate(ZodISODate, params);
		}
		const ZodISOTime = /*@__PURE__*/ $constructor("ZodISOTime", (inst, def) => {
			$ZodISOTime.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function time(params) {
			return /* @__PURE__ */ _isoTime(ZodISOTime, params);
		}
		const ZodISODuration = /*@__PURE__*/ $constructor("ZodISODuration", (inst, def) => {
			$ZodISODuration.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		function duration(params) {
			return /* @__PURE__ */ _isoDuration(ZodISODuration, params);
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/errors.js
		const initializer = (inst, issues) => {
			$ZodError.init(inst, issues);
			inst.name = "ZodError";
			Object.defineProperties(inst, {
				format: { value: (mapper) => formatError(inst, mapper) },
				flatten: { value: (mapper) => flattenError(inst, mapper) },
				addIssue: { value: (issue) => {
					inst.issues.push(issue);
					inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
				} },
				addIssues: { value: (issues) => {
					inst.issues.push(...issues);
					inst.message = JSON.stringify(inst.issues, jsonStringifyReplacer, 2);
				} },
				isEmpty: { get() {
					return inst.issues.length === 0;
				} }
			});
		};
		const ZodRealError = /*@__PURE__*/ $constructor("ZodError", initializer, { Parent: Error });
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/parse.js
		const parse = /* @__PURE__ */ _parse(ZodRealError);
		const parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
		const safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
		const safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
		const encode = /* @__PURE__ */ _encode(ZodRealError);
		const decode = /* @__PURE__ */ _decode(ZodRealError);
		const encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
		const decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
		const safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
		const safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
		const safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
		const safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);
		//#endregion
		//#region ../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4/classic/schemas.js
		const _installedGroups = /* @__PURE__ */ new WeakMap();
		function _installLazyMethods(inst, group, methods) {
			const proto = Object.getPrototypeOf(inst);
			let installed = _installedGroups.get(proto);
			if (!installed) {
				installed = /* @__PURE__ */ new Set();
				_installedGroups.set(proto, installed);
			}
			if (installed.has(group)) return;
			installed.add(group);
			for (const key in methods) {
				const fn = methods[key];
				Object.defineProperty(proto, key, {
					configurable: true,
					enumerable: false,
					get() {
						const bound = fn.bind(this);
						Object.defineProperty(this, key, {
							configurable: true,
							writable: true,
							enumerable: true,
							value: bound
						});
						return bound;
					},
					set(v) {
						Object.defineProperty(this, key, {
							configurable: true,
							writable: true,
							enumerable: true,
							value: v
						});
					}
				});
			}
		}
		const ZodType = /*@__PURE__*/ $constructor("ZodType", (inst, def) => {
			$ZodType.init(inst, def);
			Object.assign(inst["~standard"], { jsonSchema: {
				input: createStandardJSONSchemaMethod(inst, "input"),
				output: createStandardJSONSchemaMethod(inst, "output")
			} });
			inst.toJSONSchema = createToJSONSchemaMethod(inst, {});
			inst.def = def;
			inst.type = def.type;
			Object.defineProperty(inst, "_def", { value: def });
			inst.parse = (data, params) => parse(inst, data, params, { callee: inst.parse });
			inst.safeParse = (data, params) => safeParse(inst, data, params);
			inst.parseAsync = async (data, params) => parseAsync(inst, data, params, { callee: inst.parseAsync });
			inst.safeParseAsync = async (data, params) => safeParseAsync(inst, data, params);
			inst.spa = inst.safeParseAsync;
			inst.encode = (data, params) => encode(inst, data, params);
			inst.decode = (data, params) => decode(inst, data, params);
			inst.encodeAsync = async (data, params) => encodeAsync(inst, data, params);
			inst.decodeAsync = async (data, params) => decodeAsync(inst, data, params);
			inst.safeEncode = (data, params) => safeEncode(inst, data, params);
			inst.safeDecode = (data, params) => safeDecode(inst, data, params);
			inst.safeEncodeAsync = async (data, params) => safeEncodeAsync(inst, data, params);
			inst.safeDecodeAsync = async (data, params) => safeDecodeAsync(inst, data, params);
			_installLazyMethods(inst, "ZodType", {
				check(...chks) {
					const def = this.def;
					return this.clone(mergeDefs(def, { checks: [...def.checks ?? [], ...chks.map((ch) => typeof ch === "function" ? { _zod: {
						check: ch,
						def: { check: "custom" },
						onattach: []
					} } : ch)] }), { parent: true });
				},
				with(...chks) {
					return this.check(...chks);
				},
				clone(def, params) {
					return clone(this, def, params);
				},
				brand() {
					return this;
				},
				register(reg, meta) {
					reg.add(this, meta);
					return this;
				},
				refine(check, params) {
					return this.check(refine(check, params));
				},
				superRefine(refinement, params) {
					return this.check(superRefine(refinement, params));
				},
				overwrite(fn) {
					return this.check(/* @__PURE__ */ _overwrite(fn));
				},
				optional() {
					return optional(this);
				},
				exactOptional() {
					return exactOptional(this);
				},
				nullable() {
					return nullable(this);
				},
				nullish() {
					return optional(nullable(this));
				},
				nonoptional(params) {
					return nonoptional(this, params);
				},
				array() {
					return array(this);
				},
				or(arg) {
					return union([this, arg]);
				},
				and(arg) {
					return intersection(this, arg);
				},
				transform(tx) {
					return pipe(this, transform(tx));
				},
				default(d) {
					return _default(this, d);
				},
				prefault(d) {
					return prefault(this, d);
				},
				catch(params) {
					return _catch(this, params);
				},
				pipe(target) {
					return pipe(this, target);
				},
				readonly() {
					return readonly(this);
				},
				describe(description) {
					const cl = this.clone();
					globalRegistry.add(cl, { description });
					return cl;
				},
				meta(...args) {
					if (args.length === 0) return globalRegistry.get(this);
					const cl = this.clone();
					globalRegistry.add(cl, args[0]);
					return cl;
				},
				isOptional() {
					return this.safeParse(void 0).success;
				},
				isNullable() {
					return this.safeParse(null).success;
				},
				apply(fn) {
					return fn(this);
				}
			});
			Object.defineProperty(inst, "description", {
				get() {
					return globalRegistry.get(inst)?.description;
				},
				configurable: true
			});
			return inst;
		});
		/** @internal */
		const _ZodString = /*@__PURE__*/ $constructor("_ZodString", (inst, def) => {
			$ZodString.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
			const bag = inst._zod.bag;
			inst.format = bag.format ?? null;
			inst.minLength = bag.minimum ?? null;
			inst.maxLength = bag.maximum ?? null;
			_installLazyMethods(inst, "_ZodString", {
				regex(...args) {
					return this.check(/* @__PURE__ */ _regex(...args));
				},
				includes(...args) {
					return this.check(/* @__PURE__ */ _includes(...args));
				},
				startsWith(...args) {
					return this.check(/* @__PURE__ */ _startsWith(...args));
				},
				endsWith(...args) {
					return this.check(/* @__PURE__ */ _endsWith(...args));
				},
				min(...args) {
					return this.check(/* @__PURE__ */ _minLength(...args));
				},
				max(...args) {
					return this.check(/* @__PURE__ */ _maxLength(...args));
				},
				length(...args) {
					return this.check(/* @__PURE__ */ _length(...args));
				},
				nonempty(...args) {
					return this.check(/* @__PURE__ */ _minLength(1, ...args));
				},
				lowercase(params) {
					return this.check(/* @__PURE__ */ _lowercase(params));
				},
				uppercase(params) {
					return this.check(/* @__PURE__ */ _uppercase(params));
				},
				trim() {
					return this.check(/* @__PURE__ */ _trim());
				},
				normalize(...args) {
					return this.check(/* @__PURE__ */ _normalize(...args));
				},
				toLowerCase() {
					return this.check(/* @__PURE__ */ _toLowerCase());
				},
				toUpperCase() {
					return this.check(/* @__PURE__ */ _toUpperCase());
				},
				slugify() {
					return this.check(/* @__PURE__ */ _slugify());
				}
			});
		});
		const ZodString = /*@__PURE__*/ $constructor("ZodString", (inst, def) => {
			$ZodString.init(inst, def);
			_ZodString.init(inst, def);
			inst.email = (params) => inst.check(/* @__PURE__ */ _email(ZodEmail, params));
			inst.url = (params) => inst.check(/* @__PURE__ */ _url(ZodURL, params));
			inst.jwt = (params) => inst.check(/* @__PURE__ */ _jwt(ZodJWT, params));
			inst.emoji = (params) => inst.check(/* @__PURE__ */ _emoji(ZodEmoji, params));
			inst.guid = (params) => inst.check(/* @__PURE__ */ _guid(ZodGUID, params));
			inst.uuid = (params) => inst.check(/* @__PURE__ */ _uuid(ZodUUID, params));
			inst.uuidv4 = (params) => inst.check(/* @__PURE__ */ _uuidv4(ZodUUID, params));
			inst.uuidv6 = (params) => inst.check(/* @__PURE__ */ _uuidv6(ZodUUID, params));
			inst.uuidv7 = (params) => inst.check(/* @__PURE__ */ _uuidv7(ZodUUID, params));
			inst.nanoid = (params) => inst.check(/* @__PURE__ */ _nanoid(ZodNanoID, params));
			inst.guid = (params) => inst.check(/* @__PURE__ */ _guid(ZodGUID, params));
			inst.cuid = (params) => inst.check(/* @__PURE__ */ _cuid(ZodCUID, params));
			inst.cuid2 = (params) => inst.check(/* @__PURE__ */ _cuid2(ZodCUID2, params));
			inst.ulid = (params) => inst.check(/* @__PURE__ */ _ulid(ZodULID, params));
			inst.base64 = (params) => inst.check(/* @__PURE__ */ _base64(ZodBase64, params));
			inst.base64url = (params) => inst.check(/* @__PURE__ */ _base64url(ZodBase64URL, params));
			inst.xid = (params) => inst.check(/* @__PURE__ */ _xid(ZodXID, params));
			inst.ksuid = (params) => inst.check(/* @__PURE__ */ _ksuid(ZodKSUID, params));
			inst.ipv4 = (params) => inst.check(/* @__PURE__ */ _ipv4(ZodIPv4, params));
			inst.ipv6 = (params) => inst.check(/* @__PURE__ */ _ipv6(ZodIPv6, params));
			inst.cidrv4 = (params) => inst.check(/* @__PURE__ */ _cidrv4(ZodCIDRv4, params));
			inst.cidrv6 = (params) => inst.check(/* @__PURE__ */ _cidrv6(ZodCIDRv6, params));
			inst.e164 = (params) => inst.check(/* @__PURE__ */ _e164(ZodE164, params));
			inst.datetime = (params) => inst.check(datetime(params));
			inst.date = (params) => inst.check(date(params));
			inst.time = (params) => inst.check(time(params));
			inst.duration = (params) => inst.check(duration(params));
		});
		function string(params) {
			return /* @__PURE__ */ _string(ZodString, params);
		}
		const ZodStringFormat = /*@__PURE__*/ $constructor("ZodStringFormat", (inst, def) => {
			$ZodStringFormat.init(inst, def);
			_ZodString.init(inst, def);
		});
		const ZodEmail = /*@__PURE__*/ $constructor("ZodEmail", (inst, def) => {
			$ZodEmail.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodGUID = /*@__PURE__*/ $constructor("ZodGUID", (inst, def) => {
			$ZodGUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodUUID = /*@__PURE__*/ $constructor("ZodUUID", (inst, def) => {
			$ZodUUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodURL = /*@__PURE__*/ $constructor("ZodURL", (inst, def) => {
			$ZodURL.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodEmoji = /*@__PURE__*/ $constructor("ZodEmoji", (inst, def) => {
			$ZodEmoji.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodNanoID = /*@__PURE__*/ $constructor("ZodNanoID", (inst, def) => {
			$ZodNanoID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		/**
		* @deprecated CUID v1 is deprecated by its authors due to information leakage
		* (timestamps embedded in the id). Use {@link ZodCUID2} instead.
		* See https://github.com/paralleldrive/cuid.
		*/
		const ZodCUID = /*@__PURE__*/ $constructor("ZodCUID", (inst, def) => {
			$ZodCUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCUID2 = /*@__PURE__*/ $constructor("ZodCUID2", (inst, def) => {
			$ZodCUID2.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodULID = /*@__PURE__*/ $constructor("ZodULID", (inst, def) => {
			$ZodULID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodXID = /*@__PURE__*/ $constructor("ZodXID", (inst, def) => {
			$ZodXID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodKSUID = /*@__PURE__*/ $constructor("ZodKSUID", (inst, def) => {
			$ZodKSUID.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodIPv4 = /*@__PURE__*/ $constructor("ZodIPv4", (inst, def) => {
			$ZodIPv4.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodIPv6 = /*@__PURE__*/ $constructor("ZodIPv6", (inst, def) => {
			$ZodIPv6.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCIDRv4 = /*@__PURE__*/ $constructor("ZodCIDRv4", (inst, def) => {
			$ZodCIDRv4.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodCIDRv6 = /*@__PURE__*/ $constructor("ZodCIDRv6", (inst, def) => {
			$ZodCIDRv6.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodBase64 = /*@__PURE__*/ $constructor("ZodBase64", (inst, def) => {
			$ZodBase64.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodBase64URL = /*@__PURE__*/ $constructor("ZodBase64URL", (inst, def) => {
			$ZodBase64URL.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodE164 = /*@__PURE__*/ $constructor("ZodE164", (inst, def) => {
			$ZodE164.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodJWT = /*@__PURE__*/ $constructor("ZodJWT", (inst, def) => {
			$ZodJWT.init(inst, def);
			ZodStringFormat.init(inst, def);
		});
		const ZodBoolean = /*@__PURE__*/ $constructor("ZodBoolean", (inst, def) => {
			$ZodBoolean.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
		});
		function boolean(params) {
			return /* @__PURE__ */ _boolean(ZodBoolean, params);
		}
		const ZodUnknown = /*@__PURE__*/ $constructor("ZodUnknown", (inst, def) => {
			$ZodUnknown.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => void 0;
		});
		function unknown() {
			return /* @__PURE__ */ _unknown(ZodUnknown);
		}
		const ZodNever = /*@__PURE__*/ $constructor("ZodNever", (inst, def) => {
			$ZodNever.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
		});
		function never(params) {
			return /* @__PURE__ */ _never(ZodNever, params);
		}
		const ZodVoid = /*@__PURE__*/ $constructor("ZodVoid", (inst, def) => {
			$ZodVoid.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => voidProcessor(inst, ctx, json, params);
		});
		function _void(params) {
			return /* @__PURE__ */ _void$1(ZodVoid, params);
		}
		const ZodArray = /*@__PURE__*/ $constructor("ZodArray", (inst, def) => {
			$ZodArray.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
			inst.element = def.element;
			_installLazyMethods(inst, "ZodArray", {
				min(n, params) {
					return this.check(/* @__PURE__ */ _minLength(n, params));
				},
				nonempty(params) {
					return this.check(/* @__PURE__ */ _minLength(1, params));
				},
				max(n, params) {
					return this.check(/* @__PURE__ */ _maxLength(n, params));
				},
				length(n, params) {
					return this.check(/* @__PURE__ */ _length(n, params));
				},
				unwrap() {
					return this.element;
				}
			});
		});
		function array(element, params) {
			return /* @__PURE__ */ _array(ZodArray, element, params);
		}
		const ZodObject = /*@__PURE__*/ $constructor("ZodObject", (inst, def) => {
			$ZodObjectJIT.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
			defineLazy(inst, "shape", () => {
				return def.shape;
			});
			_installLazyMethods(inst, "ZodObject", {
				keyof() {
					return _enum(Object.keys(this._zod.def.shape));
				},
				catchall(catchall) {
					return this.clone({
						...this._zod.def,
						catchall
					});
				},
				passthrough() {
					return this.clone({
						...this._zod.def,
						catchall: unknown()
					});
				},
				loose() {
					return this.clone({
						...this._zod.def,
						catchall: unknown()
					});
				},
				strict() {
					return this.clone({
						...this._zod.def,
						catchall: never()
					});
				},
				strip() {
					return this.clone({
						...this._zod.def,
						catchall: void 0
					});
				},
				extend(incoming) {
					return extend(this, incoming);
				},
				safeExtend(incoming) {
					return safeExtend(this, incoming);
				},
				merge(other) {
					return merge(this, other);
				},
				pick(mask) {
					return pick(this, mask);
				},
				omit(mask) {
					return omit(this, mask);
				},
				partial(...args) {
					return partial(ZodOptional, this, args[0]);
				},
				required(...args) {
					return required(ZodNonOptional, this, args[0]);
				}
			});
		});
		function object(shape, params) {
			return new ZodObject({
				type: "object",
				shape: shape ?? {},
				...normalizeParams(params)
			});
		}
		const ZodUnion = /*@__PURE__*/ $constructor("ZodUnion", (inst, def) => {
			$ZodUnion.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
			inst.options = def.options;
		});
		function union(options, params) {
			return new ZodUnion({
				type: "union",
				options,
				...normalizeParams(params)
			});
		}
		const ZodIntersection = /*@__PURE__*/ $constructor("ZodIntersection", (inst, def) => {
			$ZodIntersection.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
		});
		function intersection(left, right) {
			return new ZodIntersection({
				type: "intersection",
				left,
				right
			});
		}
		const ZodEnum = /*@__PURE__*/ $constructor("ZodEnum", (inst, def) => {
			$ZodEnum.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
			inst.enum = def.entries;
			inst.options = Object.values(def.entries);
			const keys = new Set(Object.keys(def.entries));
			inst.extract = (values, params) => {
				const newEntries = {};
				for (const value of values) if (keys.has(value)) newEntries[value] = def.entries[value];
				else throw new Error(`Key ${value} not found in enum`);
				return new ZodEnum({
					...def,
					checks: [],
					...normalizeParams(params),
					entries: newEntries
				});
			};
			inst.exclude = (values, params) => {
				const newEntries = { ...def.entries };
				for (const value of values) if (keys.has(value)) delete newEntries[value];
				else throw new Error(`Key ${value} not found in enum`);
				return new ZodEnum({
					...def,
					checks: [],
					...normalizeParams(params),
					entries: newEntries
				});
			};
		});
		function _enum(values, params) {
			return new ZodEnum({
				type: "enum",
				entries: Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values,
				...normalizeParams(params)
			});
		}
		const ZodLiteral = /*@__PURE__*/ $constructor("ZodLiteral", (inst, def) => {
			$ZodLiteral.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
			inst.values = new Set(def.values);
			Object.defineProperty(inst, "value", { get() {
				if (def.values.length > 1) throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
				return def.values[0];
			} });
		});
		function literal(value, params) {
			return new ZodLiteral({
				type: "literal",
				values: Array.isArray(value) ? value : [value],
				...normalizeParams(params)
			});
		}
		const ZodTransform = /*@__PURE__*/ $constructor("ZodTransform", (inst, def) => {
			$ZodTransform.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
			inst._zod.parse = (payload, _ctx) => {
				if (_ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
				payload.addIssue = (issue$1) => {
					if (typeof issue$1 === "string") payload.issues.push(issue(issue$1, payload.value, def));
					else {
						const _issue = issue$1;
						if (_issue.fatal) _issue.continue = false;
						_issue.code ?? (_issue.code = "custom");
						_issue.input ?? (_issue.input = payload.value);
						_issue.inst ?? (_issue.inst = inst);
						payload.issues.push(issue(_issue));
					}
				};
				const output = def.transform(payload.value, payload);
				if (output instanceof Promise) return output.then((output) => {
					payload.value = output;
					payload.fallback = true;
					return payload;
				});
				payload.value = output;
				payload.fallback = true;
				return payload;
			};
		});
		function transform(fn) {
			return new ZodTransform({
				type: "transform",
				transform: fn
			});
		}
		const ZodOptional = /*@__PURE__*/ $constructor("ZodOptional", (inst, def) => {
			$ZodOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function optional(innerType) {
			return new ZodOptional({
				type: "optional",
				innerType
			});
		}
		const ZodExactOptional = /*@__PURE__*/ $constructor("ZodExactOptional", (inst, def) => {
			$ZodExactOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function exactOptional(innerType) {
			return new ZodExactOptional({
				type: "optional",
				innerType
			});
		}
		const ZodNullable = /*@__PURE__*/ $constructor("ZodNullable", (inst, def) => {
			$ZodNullable.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function nullable(innerType) {
			return new ZodNullable({
				type: "nullable",
				innerType
			});
		}
		const ZodDefault = /*@__PURE__*/ $constructor("ZodDefault", (inst, def) => {
			$ZodDefault.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
			inst.removeDefault = inst.unwrap;
		});
		function _default(innerType, defaultValue) {
			return new ZodDefault({
				type: "default",
				innerType,
				get defaultValue() {
					return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
				}
			});
		}
		const ZodPrefault = /*@__PURE__*/ $constructor("ZodPrefault", (inst, def) => {
			$ZodPrefault.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function prefault(innerType, defaultValue) {
			return new ZodPrefault({
				type: "prefault",
				innerType,
				get defaultValue() {
					return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
				}
			});
		}
		const ZodNonOptional = /*@__PURE__*/ $constructor("ZodNonOptional", (inst, def) => {
			$ZodNonOptional.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function nonoptional(innerType, params) {
			return new ZodNonOptional({
				type: "nonoptional",
				innerType,
				...normalizeParams(params)
			});
		}
		const ZodCatch = /*@__PURE__*/ $constructor("ZodCatch", (inst, def) => {
			$ZodCatch.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
			inst.removeCatch = inst.unwrap;
		});
		function _catch(innerType, catchValue) {
			return new ZodCatch({
				type: "catch",
				innerType,
				catchValue: typeof catchValue === "function" ? catchValue : () => catchValue
			});
		}
		const ZodPipe = /*@__PURE__*/ $constructor("ZodPipe", (inst, def) => {
			$ZodPipe.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
			inst.in = def.in;
			inst.out = def.out;
		});
		function pipe(in_, out) {
			return new ZodPipe({
				type: "pipe",
				in: in_,
				out
			});
		}
		const ZodReadonly = /*@__PURE__*/ $constructor("ZodReadonly", (inst, def) => {
			$ZodReadonly.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
			inst.unwrap = () => inst._zod.def.innerType;
		});
		function readonly(innerType) {
			return new ZodReadonly({
				type: "readonly",
				innerType
			});
		}
		const ZodCustom = /*@__PURE__*/ $constructor("ZodCustom", (inst, def) => {
			$ZodCustom.init(inst, def);
			ZodType.init(inst, def);
			inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
		});
		function refine(fn, _params = {}) {
			return /* @__PURE__ */ _refine(ZodCustom, fn, _params);
		}
		function superRefine(fn, params) {
			return /* @__PURE__ */ _superRefine(fn, params);
		}
		//#endregion
		//#region ../../host/auth-local/lib/typert.remote-client.js
		const _deepseek_ai_dsh_host_auth_local_authAdmin_allGroups_result$schema = array(object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		}));
		const _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_result$schema = _void();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_parameter_1$schema = array(string());
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_result$schema = object({
			"roleId": intersection(string(), unknown()).readonly(),
			"label": string().readonly(),
			"permissions": array(string()).readonly(),
			"builtIn": boolean().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_2$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_3$schema = array(string());
		const _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_result$schema = object({
			"userId": intersection(string(), unknown()).readonly(),
			"username": string().readonly(),
			"displayName": string().readonly(),
			"roles": array(intersection(string(), unknown())).readonly(),
			"disabled": boolean().readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteGroup_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteGroup_result$schema = _void();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteRole_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteRole_result$schema = _void();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteUser_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_deleteUser_result$schema = _void();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_permissions_result$schema = array(string());
		const _deepseek_ai_dsh_host_auth_local_authAdmin_roles_result$schema = array(object({
			"roleId": intersection(string(), unknown()).readonly(),
			"label": string().readonly(),
			"permissions": array(string()).readonly(),
			"builtIn": boolean().readonly()
		}));
		const _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_result$schema = _void();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_parameter_1$schema = object({
			"label": string().optional(),
			"permissions": array(string()).optional()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_result$schema = object({
			"roleId": intersection(string(), unknown()).readonly(),
			"label": string().readonly(),
			"permissions": array(string()).readonly(),
			"builtIn": boolean().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_parameter_1$schema = object({
			"displayName": string().optional(),
			"roles": array(string()).optional(),
			"disabled": boolean().optional()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_result$schema = object({
			"userId": intersection(string(), unknown()).readonly(),
			"username": string().readonly(),
			"displayName": string().readonly(),
			"roles": array(intersection(string(), unknown())).readonly(),
			"disabled": boolean().readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authAdmin_users_result$schema = array(object({
			"userId": intersection(string(), unknown()).readonly(),
			"username": string().readonly(),
			"displayName": string().readonly(),
			"roles": array(intersection(string(), unknown())).readonly(),
			"disabled": boolean().readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		}));
		const _deepseek_ai_dsh_host_auth_local_authGroups_addMember_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_addMember_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_addMember_result$schema = object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authGroups_createGroup_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_createGroup_result$schema = object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authGroups_myGroups_result$schema = array(object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		}));
		const _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_result$schema = object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_parameter_1$schema = string();
		const _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_result$schema = object({
			"groupId": intersection(string(), unknown()).readonly(),
			"name": string().readonly(),
			"ownerId": intersection(string(), unknown()).readonly(),
			"memberIds": array(intersection(string(), unknown())).readonly(),
			"createdAt": string().readonly(),
			"updatedAt": string().readonly()
		});
		const TYPERT_REMOTE$1 = {
			package: "@duiba/dsh-host-auth-local",
			descriptors: [
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/allGroups",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "allGroups",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/allGroups:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_allGroups_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 213,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "changeOwnPassword",
					invocation: { kind: "direct" },
					parameters: [{
						name: "current",
						wire: "current",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:current",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_parameter_0$schema
						}
					}, {
						name: "next",
						wire: "next",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:next",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_changeOwnPassword_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 138,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/createRole",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "createRole",
					invocation: { kind: "direct" },
					parameters: [{
						name: "label",
						wire: "label",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createRole:label",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_parameter_0$schema
						}
					}, {
						name: "permissions",
						wire: "permissions",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createRole:permissions",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#RoleView",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createRole_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 172,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/createUser",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "createUser",
					invocation: { kind: "direct" },
					parameters: [
						{
							name: "username",
							wire: "username",
							source: "json",
							codec: {
								mode: "strict",
								typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createUser:username",
								create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_0$schema
							}
						},
						{
							name: "displayName",
							wire: "displayName",
							source: "json",
							codec: {
								mode: "strict",
								typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createUser:displayName",
								create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_1$schema
							}
						},
						{
							name: "password",
							wire: "password",
							source: "json",
							codec: {
								mode: "strict",
								typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createUser:password",
								create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_2$schema
							}
						},
						{
							name: "roles",
							wire: "roles",
							source: "json",
							codec: {
								mode: "strict",
								typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/createUser:roles",
								create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_parameter_3$schema
							}
						}
					],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#AdminUserView",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_createUser_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 82,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/deleteGroup",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "deleteGroup",
					invocation: { kind: "direct" },
					parameters: [{
						name: "groupId",
						wire: "groupId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteGroup:groupId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteGroup_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteGroup:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteGroup_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 223,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/deleteRole",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "deleteRole",
					invocation: { kind: "direct" },
					parameters: [{
						name: "roleId",
						wire: "roleId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteRole:roleId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteRole_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteRole:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteRole_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 201,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/deleteUser",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "deleteUser",
					invocation: { kind: "direct" },
					parameters: [{
						name: "userId",
						wire: "userId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteUser:userId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteUser_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/deleteUser:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_deleteUser_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 125,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/permissions",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "permissions",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/permissions:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_permissions_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 160,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/roles",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "roles",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/roles:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_roles_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 150,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/setUserPassword",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "setUserPassword",
					invocation: { kind: "direct" },
					parameters: [{
						name: "userId",
						wire: "userId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/setUserPassword:userId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_parameter_0$schema
						}
					}, {
						name: "password",
						wire: "password",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/setUserPassword:password",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/setUserPassword:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_setUserPassword_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 113,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/updateRole",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "updateRole",
					invocation: { kind: "direct" },
					parameters: [{
						name: "roleId",
						wire: "roleId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/updateRole:roleId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_parameter_0$schema
						}
					}, {
						name: "patch",
						wire: "patch",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/updateRole:patch",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#RoleView",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateRole_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 186,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/updateUser",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "updateUser",
					invocation: { kind: "direct" },
					parameters: [{
						name: "userId",
						wire: "userId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/updateUser:userId",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_parameter_0$schema
						}
					}, {
						name: "patch",
						wire: "patch",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/updateUser:patch",
							create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#AdminUserView",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_updateUser_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 96,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authAdmin/users",
					service: "authAdmin",
					namespace: "authAdmin",
					method: "users",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authAdmin/users:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authAdmin_users_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 68,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authGroups/addMember",
					service: "authGroups",
					namespace: "authGroups",
					method: "addMember",
					invocation: { kind: "direct" },
					parameters: [{
						name: "groupId",
						wire: "groupId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/addMember:groupId",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_addMember_parameter_0$schema
						}
					}, {
						name: "username",
						wire: "username",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/addMember:username",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_addMember_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#GroupView",
						create: () => _deepseek_ai_dsh_host_auth_local_authGroups_addMember_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 282,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authGroups/createGroup",
					service: "authGroups",
					namespace: "authGroups",
					method: "createGroup",
					invocation: { kind: "direct" },
					parameters: [{
						name: "name",
						wire: "name",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/createGroup:name",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_createGroup_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#GroupView",
						create: () => _deepseek_ai_dsh_host_auth_local_authGroups_createGroup_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 253,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authGroups/myGroups",
					service: "authGroups",
					namespace: "authGroups",
					method: "myGroups",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local#authGroups/myGroups:result",
						create: () => _deepseek_ai_dsh_host_auth_local_authGroups_myGroups_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 242,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authGroups/removeMember",
					service: "authGroups",
					namespace: "authGroups",
					method: "removeMember",
					invocation: { kind: "direct" },
					parameters: [{
						name: "groupId",
						wire: "groupId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/removeMember:groupId",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_parameter_0$schema
						}
					}, {
						name: "username",
						wire: "username",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/removeMember:username",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#GroupView",
						create: () => _deepseek_ai_dsh_host_auth_local_authGroups_removeMember_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 299,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-auth-local#authGroups/renameGroup",
					service: "authGroups",
					namespace: "authGroups",
					method: "renameGroup",
					invocation: { kind: "direct" },
					parameters: [{
						name: "groupId",
						wire: "groupId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/renameGroup:groupId",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_parameter_0$schema
						}
					}, {
						name: "name",
						wire: "name",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-auth-local#authGroups/renameGroup:name",
							create: () => _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_parameter_1$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-auth-local/types#GroupView",
						create: () => _deepseek_ai_dsh_host_auth_local_authGroups_renameGroup_result$schema
					},
					sourceLocation: {
						"file": "packages/host/auth-local/src/remote.ts",
						"line": 268,
						"column": 9
					}
				}
			]
		};
		//#endregion
		//#region ../../host/session-access-enterprise/lib/typert.remote-client.js
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_beginWorkspaceCreation_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_beginWorkspaceCreation_result$schema = _void();
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_cancelWorkspaceCreation_result$schema = _void();
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_library_result$schema = array(object({
			"sessionId": string().readonly(),
			"title": string().readonly(),
			"updatedAt": string().readonly(),
			"ownerName": string().readonly(),
			"groupId": intersection(string(), unknown()).readonly(),
			"groupName": string().readonly()
		}));
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_myShares_result$schema = array(union([object({
			"sessionId": string().readonly(),
			"ownerId": string().readonly(),
			"visibility": literal("personal-private").readonly(),
			"writable": boolean().readonly()
		}), object({
			"sessionId": string().readonly(),
			"ownerId": string().readonly(),
			"groupId": intersection(string(), unknown()).readonly(),
			"visibility": literal("group-shared").readonly(),
			"writable": boolean().readonly()
		})]));
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_sessionAccess_parameter_0$schema = string();
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_sessionAccess_result$schema = object({
			"scopeId": string().readonly(),
			"writable": boolean().readonly()
		});
		const _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_workspaceCreationScopes_result$schema = array(object({
			"scopeId": string().readonly(),
			"label": string().readonly(),
			"readOnly": boolean().readonly()
		}));
		const TYPERT_REMOTE = {
			package: "@duiba/dsh-host-session-access-enterprise",
			descriptors: [
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "beginWorkspaceCreation",
					invocation: { kind: "direct" },
					parameters: [{
						name: "scopeId",
						wire: "scopeId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation:scopeId",
							create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_beginWorkspaceCreation_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation:result",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_beginWorkspaceCreation_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 113,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/cancelWorkspaceCreation",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "cancelWorkspaceCreation",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/cancelWorkspaceCreation:result",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_cancelWorkspaceCreation_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 124,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/library",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "library",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/library:result",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_library_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 137,
						"column": 9
					}
				},
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/myShares",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "myShares",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/myShares:result",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_myShares_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 80,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/sessionAccess",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "sessionAccess",
					invocation: { kind: "direct" },
					parameters: [{
						name: "sessionId",
						wire: "sessionId",
						source: "json",
						codec: {
							mode: "strict",
							typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/sessionAccess:sessionId",
							create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_sessionAccess_parameter_0$schema
						}
					}],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-session-access/types#SessionAccessFields",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_sessionAccess_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 91,
						"column": 3
					}
				},
				{
					id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/workspaceCreationScopes",
					service: "sessionAccessRemote",
					namespace: "sessionAccessRemote",
					method: "workspaceCreationScopes",
					invocation: { kind: "direct" },
					parameters: [],
					result: {
						mode: "strict",
						typeSymbol: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/workspaceCreationScopes:result",
						create: () => _deepseek_ai_dsh_host_session_access_enterprise_sessionAccessRemote_workspaceCreationScopes_result$schema
					},
					sourceLocation: {
						"file": "packages/host/session-access-enterprise/src/remote.ts",
						"line": 103,
						"column": 3
					}
				}
			]
		};
		//#endregion
		//#region lib/types/client/index.js
		/** Browser assembly of the Remote namespaces supplied by the Enterprise providers. */
		/** Required service: the Client Remote contribution mount. */
		const inject = ["remote"];
		/**
		* Mount the Remote namespaces selected by the Enterprise bundle.
		* @param ctx - Client Cordis root carrying the Remote service.
		* @returns disposer after both generated contributions are mounted.
		*/
		async function apply(ctx) {
			const disposers = [];
			try {
				disposers.push(await ctx.remote.$mount(TYPERT_REMOTE$1));
				disposers.push(await ctx.remote.$mount(TYPERT_REMOTE));
			} catch (error) {
				for (const dispose of disposers.reverse()) await dispose();
				throw error;
			}
			return async () => {
				for (const dispose of disposers.reverse()) await dispose();
			};
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map
// Part 3/3: enterprise UI client half.
window.__ModuleLoader__.load({
	id: "@duiba/dsh-client-ui-enterprise",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region lib/types/client/identity.js
		const AUTH_CHANNEL = "dsh-enterprise-auth";
		function notifyAuthChanged() {
			try {
				const channel = new BroadcastChannel(AUTH_CHANNEL);
				try {
					channel.postMessage("changed");
				} finally {
					channel.close();
				}
			} catch {
				// Browser privacy controls may prevent cross-tab messaging.
			}
		}
		function signedOut(body) {
			return body?.authenticated === false && Object.keys(body).length === 1;
		}
		function nonblank(value) {
			return typeof value === "string" && value.trim() !== "";
		}
		function strings(value) {
			return Array.isArray(value) && value.every((item) => typeof item === "string");
		}
		async function authRequest(operation, signal) {
			const response = await fetch(`/api/auth/${operation}`, {
				method: operation === "logout" ? "POST" : "GET",
				mode: "same-origin",
				credentials: "same-origin",
				cache: "no-store",
				redirect: "error",
				headers: { accept: "application/json" },
				signal: AbortSignal.any([signal, AbortSignal.timeout(1e4)])
			});
			if (response.status !== 200 || !/^application\/json\s*(?:;|$)/i.test(response.headers.get("content-type"))) {
				throw new Error("Authentication unavailable");
			}
			return { body: await response.json(), audit: response.headers.get("X-DSH-Audit-Scopes") };
		}
		/** One account and one set of recovery fences per Enterprise plugin instance. */
		var IdentityController = class {
			revision = 0;
			probe;
			action;
			pending = false;
			stopped = false;
			connected = true;
			needsRefresh = true;
			confirmed;
			audit;
			state = {
				status: "loading",
				principal: void 0
			};
			listeners = /* @__PURE__ */ new Set();
			/** Stable observable consumed through the slot renderer's injected hook. */
			store = {
				getSnapshot: () => this.state,
				subscribe: (listener) => {
					this.listeners.add(listener);
					return () => {
						this.listeners.delete(listener);
					};
				}
			};
			constructor(scope) {
				this.scope = scope;
				this.access = installAccess(scope, this);
				scope.on("enterprise/navigating", () => this.stop());
				scope.on("enterprise/purge", (defer) => {
					if (this.stopped || !this.action) return;
					defer();
					this.purgePending = true;
					this.block();
				});
				scope.on("enterprise/session-check", (established) => {
					if (this.stopped) return;
					if (established) {
						this.connected = false;
						this.block();
					}
					// Several failed attempts may overlap one probe. Never trust a
					// response predating the newest close; drain once on settlement.
					if (this.probe && !this.probe.refreshing) {
						this.revision++;
						this.pending = true;
					} else this.load(true);
				});
				scope.on("enterprise/scopes-changed", () => {
					if (this.stopped) return;
					this.connected = true;
					this.recovering = true;
					this.block();
					this.load(true);
				});
				scope.effect(() => {
					const refresh = () => this.load(true);
					const visible = () => { if (document.visibilityState === "visible") refresh(); };
					const restored = (event) => { if (event.persisted) refresh(); };
					window.addEventListener("online", refresh);
					window.addEventListener("pageshow", restored);
					document.addEventListener("visibilitychange", visible);
					let channel;
					try {
						channel = new BroadcastChannel(AUTH_CHANNEL);
						channel.onmessage = (event) => { if (event.data === "changed") refresh(); };
					} catch {
						// Visibility and connection events remain available.
					}
					return () => {
						this.stop();
						channel?.close();
						window.removeEventListener("online", refresh);
						window.removeEventListener("pageshow", restored);
						document.removeEventListener("visibilitychange", visible);
					};
				}, "ui-enterprise: account lifecycle");
			}
			block() {
				this.needsRefresh = true;
				this.access.block();
			}
			cancelProbe() {
				this.revision++;
				if (this.probe?.refreshing) this.block();
				this.probe?.controller.abort();
				this.probe = void 0;
			}
			stop() {
				if (this.stopped) return;
				this.stopped = true;
				this.cancelProbe();
				this.action?.abort();
				this.access.dispose();
				this.listeners.clear();
			}
			navigate(path) {
				if (this.stopped) return;
				this.stop();
				this.scope.emit("enterprise/navigating");
				if (path) location.replace(path);
				else location.reload();
			}
			unavailable() {
				if (this.stopped) return;
				this.block();
				if (this.action) {
					this.pending = true;
					return;
				}
				this.publish({ status: "unavailable", principal: void 0 });
			}
			load(force = false) {
				if (this.stopped) return;
				if (this.action) {
					this.pending ||= force;
					return;
				}
				if (!force && (this.probe || this.state.status === "unavailable")) return this.probe?.done;
				this.cancelProbe();
				this.pending = false;
				const probe = { revision: this.revision, controller: new AbortController() };
				this.probe = probe;
				probe.done = this.check(probe).finally(() => {
					if (this.probe !== probe) return;
					this.probe = void 0;
					if (this.pending) this.load(true);
				});
				return probe.done;
			}
			async check(probe) {
				try {
					const { body, audit } = await authRequest("session", probe.controller.signal);
					if (probe.revision !== this.revision) return;
					if (signedOut(body)) {
						this.publish({ status: "signed-out", principal: void 0 });
						this.navigate("/login");
						return;
					}
					const principal = body?.principal;
					if (body?.authenticated !== true || !nonblank(principal?.userId) || !nonblank(principal.username)
						|| !strings(principal.roles) || !strings(principal.permissions)
						|| (principal.displayName !== void 0 && typeof principal.displayName !== "string")) {
						this.unavailable();
						return;
					}
					const previous = this.confirmed;
					if (previous && previous.userId !== principal.userId) return this.navigate("/");
					if (previous && (previous.roles.some((role) => !principal.roles.includes(role))
						|| previous.permissions.some((key) => !principal.permissions.includes(key)))) return this.navigate();
					if (principal.roles.includes("admin")) {
						if ((audit !== null || this.audit !== void 0) && !/^[a-f0-9]{64}$/.test(audit)) return this.unavailable();
						if (this.audit !== void 0 && audit !== this.audit) return this.navigate();
						this.audit = audit ?? void 0;
					}
					this.confirmed = principal;
					if (this.connected && this.needsRefresh) {
						probe.refreshing = true;
						const fresh = await this.access.refresh(this.recovering);
						if (probe.revision !== this.revision) return;
						probe.refreshing = false;
						if (!fresh) return;
						this.needsRefresh = false;
						this.recovering = false;
					}
					this.publish({ status: "authenticated", principal });
				} catch {
					if (probe.revision === this.revision) this.unavailable();
				}
			}
			// A successful password change holds the guard until the explicit
			// return-to-login action. Other tabs still re-probe independently.
			async change(run) {
				if (this.action || this.stopped) throw new Error("Account change already in progress");
				this.pending ||= !!this.probe;
				this.cancelProbe();
				this.action = new AbortController();
				let completed = false;
				try {
					let result;
					if (run) {
						result = await run();
						if (result.ok !== true) return result;
					} else {
						const { body } = await authRequest("logout", this.action.signal);
						if (!signedOut(body)) throw new Error("Invalid logout response");
					}
					if (this.stopped) return result;
					completed = true;
					notifyAuthChanged();
					if (!run) this.navigate("/login");
					else {
						this.block();
						this.publish({ status: "password-changed", principal: void 0 });
					}
					return result;
				} finally {
					if (!completed) {
						this.action = void 0;
						if (this.purgePending) this.navigate();
						else if (this.pending) this.load(true);
					}
				}
			}
			publish(next) {
				this.state = next;
				for (const listener of [...this.listeners]) listener();
			}
		};
		/**
		* Check whether the current principal has one permission.
		* @param state - current identity snapshot.
		* @param permission - permission key to test.
		* @returns whether the principal carries the permission.
		*/
		function identityCan(state, permission) {
			return state.principal?.permissions.includes(permission) ?? false;
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/UserBadge.module.css.mjs
		const css$5 = ".VOqZ6G_pill{width:100%;min-height:44px;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;background:0 0;border:1px solid #0000;border-radius:12px;align-items:center;gap:9px;padding:6px 8px;display:flex}.VOqZ6G_avatar{background:var(--dsw-alias-brand-primary);width:30px;height:30px;color:var(--dsw-static-white,#fff);border-radius:50%;flex:none;place-items:center;font-size:12px;font-weight:600;display:grid}.VOqZ6G_identity{flex-direction:column;flex:1;min-width:0;display:flex}.VOqZ6G_name,.VOqZ6G_username{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.VOqZ6G_name{font-size:13px;font-weight:500;line-height:18px}.VOqZ6G_username{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:15px}.VOqZ6G_role{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);border-radius:6px;flex:none;padding:2px 6px;font-size:10px;line-height:16px}.VOqZ6G_rail{justify-content:center;padding-inline:0}.VOqZ6G_rail .VOqZ6G_identity,.VOqZ6G_rail .VOqZ6G_role{display:none}";
		const tagId$5 = "@duiba/dsh-client-ui-enterprise/UserBadge.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$5) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId$5;
			tag.textContent = css$5;
			document.head.appendChild(tag);
		}
		var UserBadge_module_css_default = {
			"role": "VOqZ6G_role",
			"pill": "VOqZ6G_pill",
			"name": "VOqZ6G_name",
			"identity": "VOqZ6G_identity",
			"username": "VOqZ6G_username",
			"rail": "VOqZ6G_rail",
			"avatar": "VOqZ6G_avatar"
		};
		//#endregion
		//#region lib/types/client/UserBadge.js
		function retryButton(retryIdentity) {
			return (0, react_jsx_runtime.jsx)("button", {
				type: "button", onClick: retryIdentity, children: "无法确认登录状态，点击重试"
			});
		}
		function UserBadge({ wide, useIdentity, retryIdentity, redirectToLogin }) {
			const identity = useIdentity((value) => value);
			if (identity.status === "unavailable") return retryButton(retryIdentity);
			if (identity.status === "password-changed") return (0, react_jsx_runtime.jsx)("button", {
				type: "button", onClick: redirectToLogin, children: "重新登录"
			});
			if (!identity.principal) return (0, react_jsx_runtime.jsx)("span", { children: "正在加载" });
			const { username, displayName } = identity.principal;
			const name = displayName || username;
			const isAdmin = identityCan(identity, "admin.access");
			return (0, react_jsx_runtime.jsxs)("div", {
				className: `${UserBadge_module_css_default.pill}${wide ? "" : ` ${UserBadge_module_css_default.rail}`}`,
				title: name,
				"aria-label": wide ? `${name} ${isAdmin ? "管理员" : "成员"}` : name,
				children: [
					(0, react_jsx_runtime.jsx)("span", {
						className: UserBadge_module_css_default.avatar,
						children: initialOf$1(name)
					}),
					(0, react_jsx_runtime.jsxs)("span", {
						className: UserBadge_module_css_default.identity,
						children: [(0, react_jsx_runtime.jsx)("span", {
							className: UserBadge_module_css_default.name,
							children: name
						}), (0, react_jsx_runtime.jsx)("span", {
							className: UserBadge_module_css_default.username,
							children: username
						})]
					}),
					wide && (0, react_jsx_runtime.jsx)("span", {
						className: UserBadge_module_css_default.role,
						children: isAdmin ? "管理员" : "成员"
					})
				]
			});
		}
		/** First grapheme uppercased for the avatar. */
		function initialOf$1(name) {
			return (Array.from(new Intl.Segmenter(void 0, { granularity: "grapheme" }).segment(name), (part) => part.segment)[0] ?? "?").toUpperCase();
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/AccountOverlay.module.css.mjs
		const css$4 = ".oACKwG_root{width:min(100%,520px)}.oACKwG_header{margin-bottom:18px}.oACKwG_header h2,.oACKwG_header p{margin:0}.oACKwG_controls{flex-direction:column;gap:28px;display:flex}.oACKwG_header h2{color:var(--dsw-alias-label-primary);font-size:16px;font-weight:600;line-height:24px}.oACKwG_header p{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.oACKwG_form{flex-direction:column;gap:16px;display:flex}.oACKwG_form label small{color:var(--dsw-alias-label-tertiary);font-size:12px}.oACKwG_form label{color:var(--dsw-alias-label-secondary);flex-direction:column;gap:6px;font-size:13px;display:flex}.oACKwG_form input{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);width:100%;height:36px;color:var(--dsw-alias-label-primary);font:inherit;border-radius:8px;outline:none;padding:0 10px}.oACKwG_form input:focus{border-color:var(--dsw-alias-brand-primary)}.oACKwG_error{color:var(--dsw-alias-state-error-primary);margin:0;font-size:12px}.oACKwG_actions{justify-content:flex-end;gap:8px;padding-top:4px;display:flex}.oACKwG_signOut{border-top:1px solid var(--dsw-alias-border-l2);justify-content:space-between;align-items:center;gap:20px;padding-top:20px;display:flex}.oACKwG_signOut h3,.oACKwG_signOut p{margin:0}.oACKwG_signOut h3{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}.oACKwG_signOut p{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.oACKwG_signOutButton{color:var(--dsw-alias-state-error-primary);flex:none}.oACKwG_signOutButton:hover:not(:disabled){border-color:var(--dsw-alias-state-error-primary)}@media (width<=520px){.oACKwG_signOut{flex-direction:column;align-items:flex-start;gap:12px}}.oACKwG_success{text-align:center;flex-direction:column;align-items:center;gap:16px;padding:28px 0 0;display:flex}.oACKwG_successIcon{background:var(--dsw-alias-state-success-secondary,#e8f7ef);width:44px;height:44px;color:var(--dsw-alias-state-success-primary,#168a53);border-radius:50%;place-items:center;display:grid}.oACKwG_success h3,.oACKwG_success p{margin:0}.oACKwG_success h3{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:500}.oACKwG_success p{color:var(--dsw-alias-label-secondary);margin-top:6px;font-size:13px;line-height:20px}";
		const tagId$4 = "@duiba/dsh-client-ui-enterprise/AccountOverlay.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$4) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId$4;
			tag.textContent = css$4;
			document.head.appendChild(tag);
		}
		var AccountOverlay_module_css_default = {
			"signOutButton": "oACKwG_signOutButton",
			"signOut": "oACKwG_signOut",
			"successIcon": "oACKwG_successIcon",
			"success": "oACKwG_success",
			"error": "oACKwG_error",
			"header": "oACKwG_header",
			"root": "oACKwG_root",
			"controls": "oACKwG_controls",
			"actions": "oACKwG_actions",
			"form": "oACKwG_form"
		};
		//#endregion
		//#region lib/types/client/AccountOverlay.js
		/** Account-security controls for every authenticated user. */
		/** Manage the acting user's password and current login session; password changes revoke every session. */
		function AccountSettings({ api, signOut, redirectToLogin, changed }) {
			const [current, setCurrent] = (0, react.useState)("");
			const [next, setNext] = (0, react.useState)("");
			const [confirm, setConfirm] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const [logoutError, setLogoutError] = (0, react.useState)("");
			const [signingOut, setSigningOut] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				if (pending || signingOut) return;
				if (next !== confirm) {
					setError("两次输入的新密码不一致。");
					return;
				}
				setPending(true);
				setError("");
				try {
					const result = await api.changeOwnPassword(current, next);
					if (!result.ok) setError(result.error.message);
				} catch {
					setError("修改密码失败，请重试。");
				} finally {
					setPending(false);
				}
			};
			const leave = async () => {
				if (pending || signingOut) return;
				setSigningOut(true);
				setLogoutError("");
				try {
					await signOut();
				} catch {
					setLogoutError("退出登录失败，请重试。");
				} finally {
					setSigningOut(false);
				}
			};
			return (0, react_jsx_runtime.jsxs)("section", {
				className: AccountOverlay_module_css_default.root,
				"aria-labelledby": "enterprise-account-title",
				children: [(0, react_jsx_runtime.jsxs)("header", {
					className: AccountOverlay_module_css_default.header,
					children: [(0, react_jsx_runtime.jsx)("h2", {
						id: "enterprise-account-title",
						children: "账户与安全"
					}), (0, react_jsx_runtime.jsx)("p", { children: "管理密码和当前登录状态" })]
				}), changed ? (0, react_jsx_runtime.jsxs)("div", {
					className: AccountOverlay_module_css_default.success,
					children: [
						(0, react_jsx_runtime.jsx)("span", {
							className: AccountOverlay_module_css_default.successIcon,
							children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconCheckOutlineRegular, {})
						}),
						(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("h3", { children: "密码已更新" }), (0, react_jsx_runtime.jsx)("p", { children: "为保护账户，所有登录会话都已退出。请使用新密码重新登录。" })] }),
						(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							onClick: redirectToLogin,
							children: "重新登录"
						})
					]
				}) : (0, react_jsx_runtime.jsxs)("div", {
					className: AccountOverlay_module_css_default.controls,
					children: [(0, react_jsx_runtime.jsxs)("form", {
						className: AccountOverlay_module_css_default.form,
						onSubmit: (event) => {
							submit(event);
						},
						children: [
							(0, react_jsx_runtime.jsxs)("label", { children: ["当前密码", (0, react_jsx_runtime.jsx)("input", {
								type: "password",
								autoComplete: "current-password",
								value: current,
								onChange: (e) => {
									setCurrent(e.target.value);
								},
								required: true
							})] }),
							(0, react_jsx_runtime.jsxs)("label", { children: [
								"新密码",
								(0, react_jsx_runtime.jsx)("input", {
									type: "password",
									autoComplete: "new-password",
									minLength: 8,
									value: next,
									onChange: (e) => {
										setNext(e.target.value);
									},
									required: true
								}),
								(0, react_jsx_runtime.jsx)("small", { children: "至少 8 位字符" })
							] }),
							(0, react_jsx_runtime.jsxs)("label", { children: ["确认新密码", (0, react_jsx_runtime.jsx)("input", {
								type: "password",
								autoComplete: "new-password",
								minLength: 8,
								value: confirm,
								onChange: (e) => {
									setConfirm(e.target.value);
								},
								required: true
							})] }),
							error !== "" && (0, react_jsx_runtime.jsx)("p", {
								className: AccountOverlay_module_css_default.error,
								role: "alert",
								children: error
							}),
							(0, react_jsx_runtime.jsx)("div", {
								className: AccountOverlay_module_css_default.actions,
								children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
									variant: "primary",
									type: "submit",
									disabled: pending || signingOut,
									children: pending ? "正在更新…" : "更新密码"
								})
							})
						]
					}), (0, react_jsx_runtime.jsxs)("div", {
						className: AccountOverlay_module_css_default.signOut,
						children: [(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("h3", { children: "退出登录" }), (0, react_jsx_runtime.jsx)("p", { children: "退出当前设备上的登录状态。" })] }), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							className: AccountOverlay_module_css_default.signOutButton,
							disabled: signingOut || pending,
							onClick: () => {
								leave();
							},
							children: signingOut ? "正在退出…" : "退出登录"
						}), logoutError && (0, react_jsx_runtime.jsx)("p", {
							className: AccountOverlay_module_css_default.error, role: "alert", children: logoutError
						})]
					})]
				})]
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/AdminOverlay.module.css.mjs
		const css$3 = ".PYG3Tq_root{flex-direction:column;min-width:0;display:flex}.PYG3Tq_sectionHead h3,.PYG3Tq_sectionHead p,.PYG3Tq_formHeading h4,.PYG3Tq_formHeading p{margin:0}.PYG3Tq_sectionHead p,.PYG3Tq_formHeading p{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.PYG3Tq_iconAction{color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:none;place-items:center;display:inline-grid}.PYG3Tq_iconAction:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.PYG3Tq_tabs{border-bottom:1px solid var(--dsw-alias-border-l1);gap:4px;min-height:44px;padding:4px 0 0;display:flex}.PYG3Tq_tab{min-width:112px;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;background:0 0;border:none;align-items:center;gap:7px;padding:0 14px 8px;font-size:13px;display:flex;position:relative}.PYG3Tq_tab:after{content:\"\";background:0 0;border-radius:2px 2px 0 0;height:2px;position:absolute;bottom:-1px;left:12px;right:12px}.PYG3Tq_tab[aria-current=page]{color:var(--dsw-alias-label-primary);font-weight:500}.PYG3Tq_tab[aria-current=page]:after{background:var(--dsw-alias-brand-primary)}.PYG3Tq_count{background:var(--dsw-alias-bg-layer-1);min-width:20px;color:var(--dsw-alias-label-tertiary);text-align:center;border-radius:8px;padding:0 6px;font-size:11px;line-height:18px}.PYG3Tq_errorBanner{background:var(--dsw-alias-state-error-secondary,#fff0f0);color:var(--dsw-alias-state-error-primary);flex:none;justify-content:space-between;align-items:center;gap:16px;padding:8px 24px;font-size:12px;display:flex}.PYG3Tq_errorBanner button{color:inherit;cursor:pointer;background:0 0;border:none}.PYG3Tq_body{min-height:0;padding:18px 0 0}.PYG3Tq_section{flex-direction:column;gap:16px;min-width:0;display:flex}.PYG3Tq_sectionHead{justify-content:space-between;align-items:flex-start;gap:24px;display:flex}.PYG3Tq_sectionHead h3{color:var(--dsw-alias-label-primary);font-size:16px;font-weight:600;line-height:24px}.PYG3Tq_editor{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:12px;flex-direction:column;gap:14px;padding:16px;display:flex}.PYG3Tq_formHeading h4{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}.PYG3Tq_formGrid{grid-template-columns:repeat(3,minmax(160px,1fr));gap:12px;display:grid}.PYG3Tq_field{color:var(--dsw-alias-label-secondary);flex-direction:column;gap:6px;font-size:12px;display:flex}.PYG3Tq_field input,.PYG3Tq_invite input{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);height:34px;color:var(--dsw-alias-label-primary);font:inherit;border-radius:8px;outline:none;padding:0 10px;font-size:13px}.PYG3Tq_field input:focus,.PYG3Tq_invite input:focus{border-color:var(--dsw-alias-brand-primary)}.PYG3Tq_checkGrid{grid-template-columns:repeat(3,minmax(180px,1fr));gap:8px;display:grid}.PYG3Tq_check{min-width:0;color:var(--dsw-alias-label-primary);cursor:pointer;border-radius:8px;align-items:flex-start;gap:8px;padding:8px 10px;display:flex}.PYG3Tq_check:hover{background:var(--dsw-alias-interactive-bg-hover)}.PYG3Tq_check input{width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary);margin:1px 0 0}.PYG3Tq_check span{flex-direction:column;min-width:0;display:flex}.PYG3Tq_check strong{overflow-wrap:anywhere;font-size:12px;font-weight:500}.PYG3Tq_check small{color:var(--dsw-alias-label-tertiary);font-size:11px}.PYG3Tq_editorActions{justify-content:flex-end;display:flex}.PYG3Tq_tableWrap{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);border-radius:12px;width:100%;overflow-x:auto}.PYG3Tq_table{border-collapse:collapse;width:100%;min-width:760px;font-size:13px}.PYG3Tq_table th{border-bottom:1px solid var(--dsw-alias-border-l1);height:38px;color:var(--dsw-alias-label-tertiary);text-align:left;white-space:nowrap;padding:0 14px;font-size:11px;font-weight:500}.PYG3Tq_table td{border-bottom:1px solid var(--dsw-alias-border-l1);min-height:52px;color:var(--dsw-alias-label-primary);vertical-align:middle;padding:10px 14px}.PYG3Tq_table tbody tr:last-child td{border-bottom:none}.PYG3Tq_table tbody tr:hover{background:var(--dsw-alias-interactive-bg-hover)}.PYG3Tq_primaryCell{flex-direction:column;min-width:150px;display:flex}.PYG3Tq_primaryCell strong{font-weight:500}.PYG3Tq_primaryCell span,.PYG3Tq_secondary{color:var(--dsw-alias-label-tertiary);font-size:11px}.PYG3Tq_tags,.PYG3Tq_permissionList,.PYG3Tq_members,.PYG3Tq_actions{flex-wrap:wrap;align-items:center;gap:6px;display:flex}.PYG3Tq_tag,.PYG3Tq_member,.PYG3Tq_permissionList code{background:var(--dsw-alias-bg-layer-1);min-height:22px;color:var(--dsw-alias-label-secondary);border-radius:6px;align-items:center;gap:5px;padding:2px 7px;font-size:11px;line-height:16px;display:inline-flex}.PYG3Tq_permissionList code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.PYG3Tq_member small{color:var(--dsw-alias-label-tertiary);font-size:9px}.PYG3Tq_member button{width:16px;height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;border-radius:4px;place-items:center;padding:0;display:inline-grid}.PYG3Tq_member button svg{width:10px;height:10px}.PYG3Tq_status{color:var(--dsw-alias-label-secondary);align-items:center;gap:6px;font-size:12px;display:inline-flex}.PYG3Tq_status i{background:var(--dsw-alias-label-dimmed);border-radius:50%;width:7px;height:7px}.PYG3Tq_status[data-active=true] i{background:var(--dsw-alias-state-success-primary,#168a53)}.PYG3Tq_iconAction{border-radius:7px;width:28px;height:28px}.PYG3Tq_iconAction[data-danger=true]{color:var(--dsw-alias-state-error-primary)}.PYG3Tq_iconAction:disabled{opacity:.35;cursor:not-allowed}.PYG3Tq_invite{align-items:center;gap:6px;min-width:210px;display:flex}.PYG3Tq_invite input{width:130px;min-width:0}.PYG3Tq_loading,.PYG3Tq_loadError,.PYG3Tq_empty{color:var(--dsw-alias-label-tertiary);text-align:center;padding:40px 16px;font-size:13px}.PYG3Tq_loadError{justify-content:center;align-items:center;gap:12px;display:flex}@media (width<=720px){.PYG3Tq_tabs{padding-inline:0;overflow-x:auto}.PYG3Tq_tab{white-space:nowrap;justify-content:center;min-width:104px;padding-inline:10px}.PYG3Tq_body{padding-top:14px}.PYG3Tq_sectionHead{align-items:flex-start;gap:12px}.PYG3Tq_sectionHead>:last-child{white-space:nowrap;flex:none}.PYG3Tq_formGrid,.PYG3Tq_checkGrid{grid-template-columns:1fr}}";
		const tagId$3 = "@duiba/dsh-client-ui-enterprise/AdminOverlay.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$3) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId$3;
			tag.textContent = css$3;
			document.head.appendChild(tag);
		}
		var AdminOverlay_module_css_default = {
			"formHeading": "PYG3Tq_formHeading",
			"members": "PYG3Tq_members",
			"count": "PYG3Tq_count",
			"tags": "PYG3Tq_tags",
			"sectionHead": "PYG3Tq_sectionHead",
			"tabs": "PYG3Tq_tabs",
			"editorActions": "PYG3Tq_editorActions",
			"loadError": "PYG3Tq_loadError",
			"member": "PYG3Tq_member",
			"actions": "PYG3Tq_actions",
			"body": "PYG3Tq_body",
			"secondary": "PYG3Tq_secondary",
			"root": "PYG3Tq_root",
			"invite": "PYG3Tq_invite",
			"field": "PYG3Tq_field",
			"iconAction": "PYG3Tq_iconAction",
			"tableWrap": "PYG3Tq_tableWrap",
			"errorBanner": "PYG3Tq_errorBanner",
			"tab": "PYG3Tq_tab",
			"loading": "PYG3Tq_loading",
			"empty": "PYG3Tq_empty",
			"tag": "PYG3Tq_tag",
			"editor": "PYG3Tq_editor",
			"formGrid": "PYG3Tq_formGrid",
			"section": "PYG3Tq_section",
			"status": "PYG3Tq_status",
			"checkGrid": "PYG3Tq_checkGrid",
			"check": "PYG3Tq_check",
			"table": "PYG3Tq_table",
			"permissionList": "PYG3Tq_permissionList",
			"primaryCell": "PYG3Tq_primaryCell"
		};
		//#endregion
		//#region lib/types/client/AdminOverlay.js
		/** Enterprise administration workspace for users, roles, and groups. */
		/** Administration Settings page. Every mutation is re-authorized by the Host. */
		function AdminSettings({ api, selfUsername }) {
			const [tab, setTab] = (0, react.useState)("users");
			const [error, setError] = (0, react.useState)("");
			const users = useLoad((0, react.useCallback)(async () => {
				const result = await api.users();
				return result.ok ? result.value : fail(result.error);
			}, [api]));
			const roles = useLoad((0, react.useCallback)(async () => {
				const result = await api.roles();
				return result.ok ? result.value : fail(result.error);
			}, [api]));
			const groups = useLoad((0, react.useCallback)(async () => {
				const result = await api.allGroups();
				return result.ok ? result.value : fail(result.error);
			}, [api]));
			const permissions = useLoad((0, react.useCallback)(async () => {
				const result = await api.permissions();
				return result.ok ? result.value : fail(result.error);
			}, [api]));
			const tabs = [
				{
					id: "users",
					label: "用户",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutlineRegular, {}),
					...optionalCount(users)
				},
				{
					id: "roles",
					label: "角色",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChecklistOutlineRegular, {}),
					...optionalCount(roles)
				},
				{
					id: "groups",
					label: "群组",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconDataOutlineRegular, {}),
					...optionalCount(groups)
				}
			];
			return (0, react_jsx_runtime.jsxs)("section", {
				className: AdminOverlay_module_css_default.root,
				"aria-label": "管理后台",
				children: [
					(0, react_jsx_runtime.jsx)("nav", {
						className: AdminOverlay_module_css_default.tabs,
						"aria-label": "管理后台导航",
						children: tabs.map((item) => (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: AdminOverlay_module_css_default.tab,
							"aria-current": tab === item.id ? "page" : void 0,
							onClick: () => {
								setTab(item.id);
								setError("");
							},
							children: [
								item.icon,
								(0, react_jsx_runtime.jsx)("span", { children: item.label }),
								item.count !== void 0 && (0, react_jsx_runtime.jsx)("span", {
									className: AdminOverlay_module_css_default.count,
									children: item.count
								})
							]
						}, item.id))
					}),
					error !== "" && (0, react_jsx_runtime.jsxs)("div", {
						className: AdminOverlay_module_css_default.errorBanner,
						role: "alert",
						children: [error, (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							onClick: () => {
								setError("");
							},
							children: "关闭"
						})]
					}),
					(0, react_jsx_runtime.jsxs)("div", {
						className: AdminOverlay_module_css_default.body,
						children: [
							tab === "users" && (0, react_jsx_runtime.jsx)(UsersTab, {
								users,
								roles,
								api,
								selfUsername,
								onError: setError
							}),
							tab === "roles" && (0, react_jsx_runtime.jsx)(RolesTab, {
								roles,
								permissions,
								api,
								onError: setError
							}),
							tab === "groups" && (0, react_jsx_runtime.jsx)(GroupsTab, {
								groups,
								users,
								api,
								onError: setError
							})
						]
					})
				]
			});
		}
		function UsersTab({ users, roles, api, selfUsername, onError }) {
			const [creating, setCreating] = (0, react.useState)(false);
			const [editing, setEditing] = (0, react.useState)(null);
			const [resetting, setResetting] = (0, react.useState)(null);
			const [confirmDelete, setConfirmDelete] = (0, react.useState)(null);
			const mutate = mutation(users.reload, onError);
			return (0, react_jsx_runtime.jsxs)("section", {
				className: AdminOverlay_module_css_default.section,
				children: [
					(0, react_jsx_runtime.jsx)(SectionHead, {
						title: "用户",
						description: "创建账户、分配角色并控制登录状态。",
						action: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, {}),
							onClick: () => {
								setCreating((value) => !value);
							},
							children: "添加用户"
						})
					}),
					creating && (0, react_jsx_runtime.jsx)(CreateUserForm, {
						roles,
						api,
						onDone: async () => {
							setCreating(false);
							await users.reload();
						},
						onError
					}),
					editing !== null && (0, react_jsx_runtime.jsx)(EditUserForm, {
						user: editing,
						roles,
						api,
						onDone: async () => {
							setEditing(null);
							await users.reload();
						},
						onError
					}, editing.userId),
					resetting !== null && (0, react_jsx_runtime.jsx)(ResetPasswordForm, {
						user: resetting,
						api,
						onDone: () => {
							setResetting(null);
						},
						onError
					}, resetting.userId),
					(0, react_jsx_runtime.jsx)(LoadState, {
						load: users,
						reload: users.reload,
						children: (items) => (0, react_jsx_runtime.jsx)(Table, {
							columns: [
								"用户",
								"角色",
								"状态",
								"创建时间",
								"操作"
							],
							empty: "还没有用户。",
							children: items.map((user) => {
								const self = selfUsername === user.username;
								return (0, react_jsx_runtime.jsxs)("tr", { children: [
									(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)(PrimaryCell, {
										title: user.displayName,
										subtitle: `@${user.username}`
									}) }),
									(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)("div", {
										className: AdminOverlay_module_css_default.tags,
										children: user.roles.map((role) => (0, react_jsx_runtime.jsx)("span", {
											className: AdminOverlay_module_css_default.tag,
											children: role
										}, role))
									}) }),
									(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)(Status, {
										active: !user.disabled,
										children: user.disabled ? "已停用" : "正常"
									}) }),
									(0, react_jsx_runtime.jsx)("td", {
										className: AdminOverlay_module_css_default.secondary,
										children: formatDate(user.createdAt)
									}),
									(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsxs)("div", {
										className: AdminOverlay_module_css_default.actions,
										children: [
											(0, react_jsx_runtime.jsx)(IconAction, {
												label: `编辑 ${user.username}`,
												onClick: () => {
													setEditing(user);
													setResetting(null);
												},
												children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutlineRegular, {})
											}),
											(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
												size: "sm",
												variant: "ghost",
												disabled: self,
												onClick: () => {
													mutate(() => api.updateUser(user.userId, { disabled: !user.disabled }));
												},
												children: user.disabled ? "启用" : "停用"
											}),
											(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
												size: "sm",
												variant: "ghost",
												disabled: self,
												onClick: () => {
													setResetting(user);
													setEditing(null);
												},
												children: "重置密码"
											}),
											confirmDelete === user.userId ? (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
												size: "sm",
												variant: "outline",
												disabled: self,
												onClick: () => {
													mutate(() => api.deleteUser(user.userId)).then(() => {
														setConfirmDelete(null);
													});
												},
												children: "确认删除"
											}) : (0, react_jsx_runtime.jsx)(IconAction, {
												label: `删除 ${user.username}`,
												danger: true,
												disabled: self,
												onClick: () => {
													setConfirmDelete(user.userId);
												},
												children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutlineRegular, {})
											})
										]
									}) })
								] }, user.userId);
							})
						})
					})
				]
			});
		}
		function CreateUserForm({ roles, api, onDone, onError }) {
			const [username, setUsername] = (0, react.useState)("");
			const [displayName, setDisplayName] = (0, react.useState)("");
			const [password, setPassword] = (0, react.useState)("");
			const [selected, setSelected] = (0, react.useState)(["member"]);
			const [pending, setPending] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				setPending(true);
				const result = await api.createUser(username.trim(), displayName.trim(), password, selected);
				setPending(false);
				if (!result.ok) {
					onError(result.error.message);
					return;
				}
				onError("");
				await onDone();
			};
			return (0, react_jsx_runtime.jsxs)("form", {
				className: AdminOverlay_module_css_default.editor,
				onSubmit: (event) => {
					submit(event);
				},
				children: [
					(0, react_jsx_runtime.jsx)(FormHeading, {
						title: "添加用户",
						description: "新用户首次登录后可以在账户与安全中修改密码。"
					}),
					(0, react_jsx_runtime.jsxs)("div", {
						className: AdminOverlay_module_css_default.formGrid,
						children: [
							(0, react_jsx_runtime.jsx)(Field, {
								label: "登录名",
								children: (0, react_jsx_runtime.jsx)("input", {
									autoComplete: "off",
									value: username,
									onChange: (e) => {
										setUsername(e.target.value);
									},
									required: true
								})
							}),
							(0, react_jsx_runtime.jsx)(Field, {
								label: "显示名",
								children: (0, react_jsx_runtime.jsx)("input", {
									value: displayName,
									onChange: (e) => {
										setDisplayName(e.target.value);
									},
									required: true
								})
							}),
							(0, react_jsx_runtime.jsx)(Field, {
								label: "初始密码",
								children: (0, react_jsx_runtime.jsx)("input", {
									type: "password",
									autoComplete: "new-password",
									minLength: 8,
									value: password,
									onChange: (e) => {
										setPassword(e.target.value);
									},
									required: true
								})
							})
						]
					}),
					(0, react_jsx_runtime.jsx)(RoleChecks, {
						roles,
						selected,
						onChange: setSelected
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.editorActions,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							type: "submit",
							disabled: pending,
							children: pending ? "正在创建…" : "创建用户"
						})
					})
				]
			});
		}
		function EditUserForm({ user, roles, api, onDone, onError }) {
			const [displayName, setDisplayName] = (0, react.useState)(user.displayName);
			const [selected, setSelected] = (0, react.useState)([...user.roles]);
			const [pending, setPending] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				setPending(true);
				const result = await api.updateUser(user.userId, {
					displayName: displayName.trim(),
					roles: selected
				});
				setPending(false);
				if (!result.ok) {
					onError(result.error.message);
					return;
				}
				onError("");
				await onDone();
			};
			return (0, react_jsx_runtime.jsxs)("form", {
				className: AdminOverlay_module_css_default.editor,
				onSubmit: (event) => {
					submit(event);
				},
				children: [
					(0, react_jsx_runtime.jsx)(FormHeading, {
						title: `编辑 @${user.username}`,
						description: "角色变更会在用户下一次身份刷新时生效。"
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.formGrid,
						children: (0, react_jsx_runtime.jsx)(Field, {
							label: "显示名",
							children: (0, react_jsx_runtime.jsx)("input", {
								value: displayName,
								onChange: (e) => {
									setDisplayName(e.target.value);
								},
								required: true
							})
						})
					}),
					(0, react_jsx_runtime.jsx)(RoleChecks, {
						roles,
						selected,
						onChange: setSelected
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.editorActions,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							type: "submit",
							disabled: pending,
							children: pending ? "正在保存…" : "保存更改"
						})
					})
				]
			});
		}
		function ResetPasswordForm({ user, api, onDone, onError }) {
			const [password, setPassword] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				setPending(true);
				const result = await api.setUserPassword(user.userId, password);
				setPending(false);
				if (!result.ok) {
					onError(result.error.message);
					return;
				}
				onError("");
				onDone();
			};
			return (0, react_jsx_runtime.jsxs)("form", {
				className: AdminOverlay_module_css_default.editor,
				onSubmit: (event) => {
					submit(event);
				},
				children: [
					(0, react_jsx_runtime.jsx)(FormHeading, {
						title: `重置 @${user.username} 的密码`,
						description: "保存后，该用户的所有登录会话会立即失效。"
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.formGrid,
						children: (0, react_jsx_runtime.jsx)(Field, {
							label: "新密码",
							children: (0, react_jsx_runtime.jsx)("input", {
								type: "password",
								autoComplete: "new-password",
								minLength: 8,
								value: password,
								onChange: (e) => {
									setPassword(e.target.value);
								},
								required: true
							})
						})
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.editorActions,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							type: "submit",
							disabled: pending,
							children: pending ? "正在重置…" : "重置密码"
						})
					})
				]
			});
		}
		function visiblePermission(permission) {
			return permission !== "session.read.shared" && permission !== "session.read.all";
		}
		function RolesTab({ roles, permissions, api, onError }) {
			const [creating, setCreating] = (0, react.useState)(false);
			const [editing, setEditing] = (0, react.useState)(null);
			const [confirmDelete, setConfirmDelete] = (0, react.useState)(null);
			const mutate = mutation(roles.reload, onError);
			return (0, react_jsx_runtime.jsxs)("section", {
				className: AdminOverlay_module_css_default.section,
				children: [
					(0, react_jsx_runtime.jsx)(SectionHead, {
						title: "角色",
						description: "群组会话按成员身份开放，管理员只读。",
						action: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, {}),
							onClick: () => {
								setEditing(null);
								setCreating((value) => !value);
							},
							children: "新建角色"
						})
					}),
					(creating || editing !== null) && (0, react_jsx_runtime.jsx)(RoleForm, {
						role: editing,
						available: permissions,
						api,
						onDone: async () => {
							setCreating(false);
							setEditing(null);
							await roles.reload();
						},
						onError
					}, editing?.roleId ?? "create"),
					(0, react_jsx_runtime.jsx)(LoadState, {
						load: roles,
						reload: roles.reload,
						children: (items) => (0, react_jsx_runtime.jsx)(Table, {
							columns: [
								"角色",
								"权限",
								"类型",
								"操作"
							],
							empty: "还没有角色。",
							children: items.map((role) => (0, react_jsx_runtime.jsxs)("tr", { children: [
								(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)(PrimaryCell, {
									title: role.label,
									subtitle: role.roleId
								}) }),
								(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)("div", {
									className: AdminOverlay_module_css_default.permissionList,
									children: role.permissions.filter(visiblePermission).map((permission) => (0, react_jsx_runtime.jsx)("code", { children: permission }, permission))
								}) }),
								(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)("span", {
									className: AdminOverlay_module_css_default.tag,
									children: role.builtIn ? "内置" : "自定义"
								}) }),
								(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsxs)("div", {
									className: AdminOverlay_module_css_default.actions,
									children: [(0, react_jsx_runtime.jsx)(IconAction, {
										label: `编辑 ${role.label}`,
										disabled: role.builtIn,
										onClick: () => {
											setEditing(role);
											setCreating(false);
										},
										children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutlineRegular, {})
									}), confirmDelete === role.roleId ? (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
										size: "sm",
										variant: "outline",
										disabled: role.builtIn,
										onClick: () => {
											mutate(() => api.deleteRole(role.roleId)).then(() => {
												setConfirmDelete(null);
											});
										},
										children: "确认删除"
									}) : (0, react_jsx_runtime.jsx)(IconAction, {
										label: `删除 ${role.label}`,
										danger: true,
										disabled: role.builtIn,
										onClick: () => {
											setConfirmDelete(role.roleId);
										},
										children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutlineRegular, {})
									})]
								}) })
							] }, role.roleId))
						})
					})
				]
			});
		}
		function RoleForm({ role, available, api, onDone, onError }) {
			const [label, setLabel] = (0, react.useState)(role?.label ?? "");
			const [permissions, setPermissions] = (0, react.useState)(role?.permissions ?? []);
			const [pending, setPending] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				setPending(true);
				const result = role === null ? await api.createRole(label.trim(), permissions) : await api.updateRole(role.roleId, {
					label: label.trim(),
					permissions
				});
				setPending(false);
				if (!result.ok) {
					onError(result.error.message);
					return;
				}
				onError("");
				await onDone();
			};
			return (0, react_jsx_runtime.jsxs)("form", {
				className: AdminOverlay_module_css_default.editor,
				onSubmit: (event) => {
					submit(event);
				},
				children: [
					(0, react_jsx_runtime.jsx)(FormHeading, {
						title: role === null ? "新建角色" : `编辑 ${role.label}`,
						description: "仅更改此处列出的权限。"
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.formGrid,
						children: (0, react_jsx_runtime.jsx)(Field, {
							label: "角色名称",
							children: (0, react_jsx_runtime.jsx)("input", {
								value: label,
								onChange: (e) => {
									setLabel(e.target.value);
								},
								required: true
							})
						})
					}),
					available.status === "ready" ? (0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.checkGrid,
						"aria-label": "权限",
						children: available.items.filter((permission) => permission !== "admin.access" && visiblePermission(permission)).map((permission) => (0, react_jsx_runtime.jsx)(Check, {
							label: permission,
							checked: permissions.includes(permission),
							onChange: (checked) => {
								setPermissions(checked ? [...permissions, permission] : permissions.filter((item) => item !== permission));
							}
						}, permission))
					}) : (0, react_jsx_runtime.jsx)("p", {
						className: AdminOverlay_module_css_default.secondary,
						children: available.status === "error" ? available.message : "权限正在加载…"
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.editorActions,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							type: "submit",
							disabled: pending,
							children: pending ? "正在保存…" : role === null ? "创建角色" : "保存更改"
						})
					})
				]
			});
		}
		function GroupsTab({ groups, users, api, onError }) {
			const [creating, setCreating] = (0, react.useState)(false);
			const [editing, setEditing] = (0, react.useState)(null);
			const [confirmDelete, setConfirmDelete] = (0, react.useState)(null);
			const mutate = mutation(groups.reload, onError);
			const names = (0, react.useMemo)(() => new Map(users.status === "ready" ? users.items.map((user) => [String(user.userId), user.username]) : []), [users]);
			return (0, react_jsx_runtime.jsxs)("section", {
				className: AdminOverlay_module_css_default.section,
				children: [
					(0, react_jsx_runtime.jsx)(SectionHead, {
						title: "群组",
						description: "按团队或项目组织成员，并作为会话共享范围。",
						action: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, {}),
							onClick: () => {
								setCreating((value) => !value);
								setEditing(null);
							},
							children: "创建群组"
						})
					}),
					(creating || editing !== null) && (0, react_jsx_runtime.jsx)(GroupForm, {
						group: editing,
						api,
						onDone: async () => {
							setCreating(false);
							setEditing(null);
							await groups.reload();
						},
						onError
					}),
					(0, react_jsx_runtime.jsx)(LoadState, {
						load: groups,
						reload: groups.reload,
						children: (items) => (0, react_jsx_runtime.jsx)(Table, {
							columns: [
								"群组",
								"成员",
								"添加成员",
								"操作"
							],
							empty: "还没有群组。",
							children: items.map((group) => (0, react_jsx_runtime.jsx)(GroupRow, {
								group,
								names,
								api,
								mutate,
								editing: () => {
									setEditing(group);
									setCreating(false);
								},
								confirmDelete,
								setConfirmDelete
							}, group.groupId))
						})
					})
				]
			});
		}
		function GroupForm({ group, api, onDone, onError }) {
			const [name, setName] = (0, react.useState)(group?.name ?? "");
			const [pending, setPending] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				setPending(true);
				const result = group === null ? await api.createGroup(name.trim()) : await api.renameGroup(group.groupId, name.trim());
				setPending(false);
				if (!result.ok) {
					onError(result.error.message);
					return;
				}
				onError("");
				await onDone();
			};
			return (0, react_jsx_runtime.jsxs)("form", {
				className: AdminOverlay_module_css_default.editor,
				onSubmit: (event) => {
					submit(event);
				},
				children: [
					(0, react_jsx_runtime.jsx)(FormHeading, {
						title: group === null ? "创建群组" : `重命名 ${group.name}`,
						description: "群组名称会显示在共享会话的访问范围中。"
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.formGrid,
						children: (0, react_jsx_runtime.jsx)(Field, {
							label: "群组名称",
							children: (0, react_jsx_runtime.jsx)("input", {
								value: name,
								onChange: (e) => {
									setName(e.target.value);
								},
								required: true
							})
						})
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: AdminOverlay_module_css_default.editorActions,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							type: "submit",
							disabled: pending,
							children: pending ? "正在保存…" : group === null ? "创建群组" : "保存名称"
						})
					})
				]
			});
		}
		function GroupRow({ group, names, api, mutate, editing, confirmDelete, setConfirmDelete }) {
			const [invite, setInvite] = (0, react.useState)("");
			const add = async (event) => {
				event.preventDefault();
				if (invite.trim() === "") return;
				const username = invite.trim();
				setInvite("");
				await mutate(() => api.addMember(group.groupId, username));
			};
			return (0, react_jsx_runtime.jsxs)("tr", { children: [
				(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)(PrimaryCell, {
					title: group.name,
					subtitle: `${group.memberIds.length} 位成员`
				}) }),
				(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsx)("div", {
					className: AdminOverlay_module_css_default.members,
					children: group.memberIds.map((id) => {
						const username = names.get(String(id)) ?? String(id);
						const owner = id === group.ownerId;
						return (0, react_jsx_runtime.jsxs)("span", {
							className: AdminOverlay_module_css_default.member,
							children: [
								"@",
								username,
								owner && (0, react_jsx_runtime.jsx)("small", { children: "所有者" }),
								!owner && (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									"aria-label": `移除 ${username}`,
									onClick: () => {
										mutate(() => api.removeMember(group.groupId, username));
									},
									children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconCloseOutlineRegular, {})
								})
							]
						}, id);
					})
				}) }),
				(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsxs)("form", {
					className: AdminOverlay_module_css_default.invite,
					onSubmit: (event) => {
						add(event);
					},
					children: [(0, react_jsx_runtime.jsx)("input", {
						"aria-label": `添加成员到 ${group.name}`,
						placeholder: "输入用户名",
						value: invite,
						onChange: (e) => {
							setInvite(e.target.value);
						}
					}), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
						type: "submit",
						size: "sm",
						variant: "outline",
						children: "添加"
					})]
				}) }),
				(0, react_jsx_runtime.jsx)("td", { children: (0, react_jsx_runtime.jsxs)("div", {
					className: AdminOverlay_module_css_default.actions,
					children: [(0, react_jsx_runtime.jsx)(IconAction, {
						label: `重命名 ${group.name}`,
						onClick: editing,
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutlineRegular, {})
					}), confirmDelete === group.groupId ? (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
						size: "sm",
						variant: "outline",
						onClick: () => {
							mutate(() => api.deleteGroup(group.groupId)).then(() => {
								setConfirmDelete(null);
							});
						},
						children: "确认删除"
					}) : (0, react_jsx_runtime.jsx)(IconAction, {
						label: `删除 ${group.name}`,
						danger: true,
						onClick: () => {
							setConfirmDelete(group.groupId);
						},
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutlineRegular, {})
					})]
				}) })
			] });
		}
		function RoleChecks({ roles, selected, onChange }) {
			if (roles.status !== "ready") return (0, react_jsx_runtime.jsx)("p", {
				className: AdminOverlay_module_css_default.secondary,
				children: "角色正在加载…"
			});
			return (0, react_jsx_runtime.jsx)("div", {
				className: AdminOverlay_module_css_default.checkGrid,
				"aria-label": "角色",
				children: roles.items.filter((role) => role.roleId !== "admin").map((role) => (0, react_jsx_runtime.jsx)(Check, {
					label: role.label,
					hint: role.roleId,
					checked: selected.includes(role.roleId),
					onChange: (checked) => {
						onChange(checked ? [...selected, role.roleId] : selected.filter((id) => id !== role.roleId));
					}
				}, role.roleId))
			});
		}
		function Check({ label, hint, checked, onChange }) {
			return (0, react_jsx_runtime.jsxs)("label", {
				className: AdminOverlay_module_css_default.check,
				children: [(0, react_jsx_runtime.jsx)("input", {
					type: "checkbox",
					checked,
					onChange: (e) => {
						onChange(e.target.checked);
					}
				}), (0, react_jsx_runtime.jsxs)("span", { children: [(0, react_jsx_runtime.jsx)("strong", { children: label }), hint !== void 0 && (0, react_jsx_runtime.jsx)("small", { children: hint })] })]
			});
		}
		function SectionHead({ title, description, action }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				className: AdminOverlay_module_css_default.sectionHead,
				children: [(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("h3", { children: title }), (0, react_jsx_runtime.jsx)("p", { children: description })] }), action]
			});
		}
		function FormHeading({ title, description }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				className: AdminOverlay_module_css_default.formHeading,
				children: [(0, react_jsx_runtime.jsx)("h4", { children: title }), (0, react_jsx_runtime.jsx)("p", { children: description })]
			});
		}
		function Field({ label, children }) {
			return (0, react_jsx_runtime.jsxs)("label", {
				className: AdminOverlay_module_css_default.field,
				children: [(0, react_jsx_runtime.jsx)("span", { children: label }), children]
			});
		}
		function PrimaryCell({ title, subtitle }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				className: AdminOverlay_module_css_default.primaryCell,
				children: [(0, react_jsx_runtime.jsx)("strong", { children: title }), (0, react_jsx_runtime.jsx)("span", { children: subtitle })]
			});
		}
		function Status({ active, children }) {
			return (0, react_jsx_runtime.jsxs)("span", {
				className: AdminOverlay_module_css_default.status,
				"data-active": active,
				children: [(0, react_jsx_runtime.jsx)("i", {}), children]
			});
		}
		function IconAction({ label, danger = false, disabled = false, onClick, children }) {
			return (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: AdminOverlay_module_css_default.iconAction,
				"data-danger": danger,
				disabled,
				"aria-label": label,
				title: label,
				onClick,
				children
			});
		}
		function Table({ columns, empty, children }) {
			const hasRows = Array.isArray(children) ? children.length > 0 : children !== null && children !== void 0;
			return (0, react_jsx_runtime.jsx)("div", {
				className: AdminOverlay_module_css_default.tableWrap,
				children: (0, react_jsx_runtime.jsxs)("table", {
					className: AdminOverlay_module_css_default.table,
					children: [(0, react_jsx_runtime.jsx)("thead", { children: (0, react_jsx_runtime.jsx)("tr", { children: columns.map((column) => (0, react_jsx_runtime.jsx)("th", { children: column }, column)) }) }), (0, react_jsx_runtime.jsx)("tbody", { children: hasRows ? children : (0, react_jsx_runtime.jsx)("tr", { children: (0, react_jsx_runtime.jsx)("td", {
						colSpan: columns.length,
						className: AdminOverlay_module_css_default.empty,
						children: empty
					}) }) })]
				})
			});
		}
		function LoadState({ load, reload, children }) {
			if (load.status === "loading") return (0, react_jsx_runtime.jsx)("div", {
				className: AdminOverlay_module_css_default.loading,
				children: "正在加载…"
			});
			if (load.status === "error") return (0, react_jsx_runtime.jsxs)("div", {
				className: AdminOverlay_module_css_default.loadError,
				children: [(0, react_jsx_runtime.jsx)("span", { children: load.message }), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
					size: "sm",
					variant: "outline",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconRefreshOutlineRegular, {}),
					onClick: () => {
						reload();
					},
					children: "重试"
				})]
			});
			return children(load.items);
		}
		function useLoad(query) {
			const [load, setLoad] = (0, react.useState)({ status: "loading" });
			const run = (0, react.useCallback)(async () => {
				try {
					setLoad({
						status: "ready",
						items: await query()
					});
				} catch (error) {
					setLoad({
						status: "error",
						message: error instanceof Error ? error.message : String(error)
					});
				}
			}, [query]);
			(0, react.useEffect)(() => {
				run();
			}, [run]);
			return {
				...load,
				reload: run
			};
		}
		function mutation(reload, onError) {
			return async (run) => {
				const result = await run();
				if (!result.ok) {
					onError(result.error?.message ?? "操作失败。");
					return;
				}
				onError("");
				await reload();
			};
		}
		function optionalCount(load) {
			return load.status === "ready" ? { count: load.items.length } : {};
		}
		function fail(error) {
			throw new Error(error.message);
		}
		function formatDate(value) {
			return new Intl.DateTimeFormat("zh-CN", {
				year: "numeric",
				month: "2-digit",
				day: "2-digit"
			}).format(new Date(value));
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/SharedOverlay.module.css.mjs
		const css$2 = ".y1i48G_root{flex-direction:column;min-width:0;display:flex}.y1i48G_header{justify-content:space-between;align-items:flex-start;gap:16px;padding-bottom:14px;display:flex}.y1i48G_header h2,.y1i48G_header p,.y1i48G_empty h3,.y1i48G_empty p{margin:0}.y1i48G_header h2{color:var(--dsw-alias-label-primary);font-size:16px;font-weight:600;line-height:24px}.y1i48G_header p{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.y1i48G_tabs{border-bottom:1px solid var(--dsw-alias-border-l1);gap:4px;min-height:44px;padding:4px 0 0;display:flex}.y1i48G_tabs button{min-width:138px;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;background:0 0;border:none;align-items:center;gap:7px;padding:0 14px 8px;font-size:13px;display:flex;position:relative}.y1i48G_tabs button:after{content:\"\";background:0 0;height:2px;position:absolute;bottom:-1px;left:12px;right:12px}.y1i48G_tabs button[aria-current=page]{color:var(--dsw-alias-label-primary);font-weight:500}.y1i48G_tabs button[aria-current=page]:after{background:var(--dsw-alias-brand-primary)}.y1i48G_tabs button span{background:var(--dsw-alias-bg-layer-1);min-width:20px;color:var(--dsw-alias-label-tertiary);text-align:center;border-radius:8px;margin-left:auto;padding:0 6px;font-size:11px;line-height:18px}.y1i48G_error{background:var(--dsw-alias-state-error-secondary,#fff0f0);color:var(--dsw-alias-state-error-primary);flex:none;justify-content:space-between;align-items:center;gap:12px;padding:8px 24px;font-size:12px;display:flex}.y1i48G_body{min-height:0;padding:16px 0 0}.y1i48G_list{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);border-radius:12px;overflow:hidden}.y1i48G_sessionRow{border:none;border-bottom:1px solid var(--dsw-alias-border-l1);width:100%;min-height:64px;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;background:0 0;align-items:center;gap:12px;padding:10px 14px;display:flex}.y1i48G_sessionRow:last-child,.y1i48G_manageRow:last-child{border-bottom:none}.y1i48G_sessionRow:hover{background:var(--dsw-alias-interactive-bg-hover)}.y1i48G_sessionIcon{background:var(--dsw-alias-bg-layer-1);width:34px;height:34px;color:var(--dsw-alias-brand-primary);border-radius:9px;flex:none;place-items:center;display:grid}.y1i48G_sessionInfo{flex-direction:column;flex:1;min-width:0;display:flex}.y1i48G_sessionInfo strong{color:var(--dsw-alias-label-primary);text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500;overflow:hidden}.y1i48G_sessionInfo small{color:var(--dsw-alias-label-tertiary);font-size:11px}.y1i48G_group,.y1i48G_readonly,.y1i48G_shared{background:var(--dsw-alias-bg-layer-1);min-height:22px;color:var(--dsw-alias-label-secondary);border-radius:6px;align-items:center;gap:4px;padding:2px 8px;font-size:11px;display:inline-flex}.y1i48G_readonly{color:var(--dsw-alias-label-tertiary);background:0 0}.y1i48G_shared{color:var(--dsw-alias-state-success-primary,#168a53)}.y1i48G_manageRow{border-bottom:1px solid var(--dsw-alias-border-l1);grid-template-columns:minmax(180px,1fr) minmax(260px,1.3fr) auto;align-items:center;gap:16px;min-height:76px;padding:12px 14px;display:grid}.y1i48G_manageHead{align-items:center;gap:8px;min-width:0;display:flex}.y1i48G_groupChecks{flex-wrap:wrap;align-items:center;gap:6px;display:flex}.y1i48G_groupChecks label{background:var(--dsw-alias-bg-layer-1);min-height:28px;color:var(--dsw-alias-label-secondary);cursor:pointer;border-radius:7px;align-items:center;gap:6px;padding:3px 8px;font-size:11px;display:inline-flex}.y1i48G_groupChecks input{width:14px;height:14px;accent-color:var(--dsw-alias-brand-primary);margin:0}.y1i48G_noGroups{color:var(--dsw-alias-label-tertiary);font-size:11px}.y1i48G_state,.y1i48G_empty{min-height:320px;color:var(--dsw-alias-label-tertiary);justify-content:center;align-items:center;font-size:13px;display:flex}.y1i48G_empty{text-align:center;flex-direction:column;gap:8px}.y1i48G_empty>span{background:var(--dsw-alias-bg-layer-2);width:44px;height:44px;color:var(--dsw-alias-label-tertiary);border-radius:12px;place-items:center;display:grid}.y1i48G_empty h3{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500}.y1i48G_empty p{max-width:300px;font-size:12px;line-height:18px}.y1i48G_footer{border-top:1px solid var(--dsw-alias-border-l1);min-height:42px;color:var(--dsw-alias-label-tertiary);justify-content:flex-end;align-items:center;padding:8px 0 0;font-size:11px;display:flex}@media (width<=720px){.y1i48G_header{padding-bottom:10px}.y1i48G_tabs{padding-inline:0}.y1i48G_tabs button{flex:1;justify-content:center;min-width:0;padding-inline:8px}.y1i48G_body{padding-top:14px}.y1i48G_manageRow{grid-template-columns:1fr}.y1i48G_sessionRow{flex-wrap:wrap;align-items:flex-start}}";
		const tagId$2 = "@duiba/dsh-client-ui-enterprise/SharedOverlay.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId$2;
			tag.textContent = css$2;
			document.head.appendChild(tag);
		}
		var SharedOverlay_module_css_default = {
			"error": "y1i48G_error",
			"header": "y1i48G_header",
			"group": "y1i48G_group",
			"empty": "y1i48G_empty",
			"noGroups": "y1i48G_noGroups",
			"manageRow": "y1i48G_manageRow",
			"footer": "y1i48G_footer",
			"shared": "y1i48G_shared",
			"sessionInfo": "y1i48G_sessionInfo",
			"manageHead": "y1i48G_manageHead",
			"state": "y1i48G_state",
			"root": "y1i48G_root",
			"list": "y1i48G_list",
			"sessionRow": "y1i48G_sessionRow",
			"readonly": "y1i48G_readonly",
			"groupChecks": "y1i48G_groupChecks",
			"body": "y1i48G_body",
			"tabs": "y1i48G_tabs",
			"sessionIcon": "y1i48G_sessionIcon"
		};
		//#endregion
		//#region lib/types/client/SharedOverlay.js
		/** Read-only library of group-shared Sessions visible to the current identity. */
		/** Group-shared Session library. Group assignment is immutable and has no sharing controls. */
		function SharedSettings({ api, openSession, onOpenSession }) {
			const [rows, setRows] = (0, react.useState)([]);
			const [loading, setLoading] = (0, react.useState)(true);
			const [error, setError] = (0, react.useState)("");
			const reload = (0, react.useCallback)(async () => {
				setLoading(true);
				const library = await api.sharedSessions();
				setLoading(false);
				if (!library.ok) {
					setError(library.error.message);
					return;
				}
				setRows(library.value);
				setError("");
			}, [api]);
			(0, react.useEffect)(() => {
				reload();
			}, [reload]);
			const selectSession = (sessionId) => {
				openSession(sessionId);
				onOpenSession();
			};
			return (0, react_jsx_runtime.jsxs)("section", {
				className: SharedOverlay_module_css_default.root,
				"aria-labelledby": "enterprise-shared-title",
				children: [
					(0, react_jsx_runtime.jsxs)("header", {
						className: SharedOverlay_module_css_default.header,
						children: [(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("h2", {
							id: "enterprise-shared-title",
							children: "群组会话"
						}), (0, react_jsx_runtime.jsx)("p", { children: "当前账号可见的群组历史" })] }), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							size: "sm",
							variant: "ghost",
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconRefreshOutlineRegular, {}),
							onClick: () => {
								reload();
							},
							children: "刷新"
						})]
					}),
					error !== "" && (0, react_jsx_runtime.jsxs)("div", {
						className: SharedOverlay_module_css_default.error,
						role: "alert",
						children: [error, (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							size: "sm",
							variant: "ghost",
							onClick: () => {
								reload();
							},
							children: "重试"
						})]
					}),
					(0, react_jsx_runtime.jsx)("div", {
						className: SharedOverlay_module_css_default.body,
						children: loading ? (0, react_jsx_runtime.jsx)("div", {
							className: SharedOverlay_module_css_default.state,
							children: "正在加载群组会话…"
						}) : (0, react_jsx_runtime.jsx)(Library, {
							rows,
							openSession: selectSession
						})
					}),
					(0, react_jsx_runtime.jsx)("footer", {
						className: SharedOverlay_module_css_default.footer,
						children: (0, react_jsx_runtime.jsx)("span", { children: "只有会话创建者可以继续发送消息" })
					})
				]
			});
		}
		function Library({ rows, openSession }) {
			if (rows.length === 0) return (0, react_jsx_runtime.jsx)(Empty, {
				icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutlineRegular, {}),
				title: "暂无群组会话",
				description: "群组成员创建的会话会按群组显示在这里。"
			});
			return (0, react_jsx_runtime.jsx)("div", {
				className: SharedOverlay_module_css_default.list,
				children: rows.map((row) => (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: SharedOverlay_module_css_default.sessionRow,
					onClick: () => {
						openSession(row.sessionId);
					},
					children: [
						(0, react_jsx_runtime.jsx)("span", {
							className: SharedOverlay_module_css_default.sessionIcon,
							children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutlineRegular, {})
						}),
						(0, react_jsx_runtime.jsxs)("span", {
							className: SharedOverlay_module_css_default.sessionInfo,
							children: [(0, react_jsx_runtime.jsx)("strong", { children: row.title || "未命名会话" }), (0, react_jsx_runtime.jsxs)("small", { children: [
								row.ownerName,
								" · ",
								formatTime(row.updatedAt)
							] })]
						}),
						(0, react_jsx_runtime.jsx)("span", {
							className: SharedOverlay_module_css_default.group,
							children: row.groupName
						}),
						(0, react_jsx_runtime.jsx)("span", {
							className: SharedOverlay_module_css_default.readonly,
							children: "只读"
						})
					]
				}, row.sessionId))
			});
		}
		function Empty({ icon, title, description }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				className: SharedOverlay_module_css_default.empty,
				children: [
					(0, react_jsx_runtime.jsx)("span", { children: icon }),
					(0, react_jsx_runtime.jsx)("h3", { children: title }),
					(0, react_jsx_runtime.jsx)("p", { children: description })
				]
			});
		}
		function formatTime(value) {
			return new Intl.DateTimeFormat("zh-CN", {
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit"
			}).format(new Date(value));
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/EnterpriseSettingsSection.module.css.mjs
		const css$1 = ".zqLHca_root{flex-direction:column;min-width:0;display:flex}.zqLHca_identity{border-bottom:1px solid var(--dsw-alias-border-l1);align-items:center;gap:10px;min-width:0;padding:2px 0 18px;display:flex}.zqLHca_avatar{background:var(--dsw-alias-label-primary);width:36px;height:36px;color:var(--dsw-alias-bg-layer-2);border-radius:50%;flex:none;place-items:center;font-size:13px;font-weight:600;display:grid}.zqLHca_account{flex-direction:column;flex:1;min-width:0;display:flex}.zqLHca_account strong{color:var(--dsw-alias-label-primary);text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:500;overflow:hidden}.zqLHca_account small{color:var(--dsw-alias-label-tertiary);font-size:12px}.zqLHca_role{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border-radius:6px;flex:none;padding:3px 8px;font-size:11px}.zqLHca_tabs{border-bottom:1px solid var(--dsw-alias-border-l1);gap:4px;padding:12px 0 10px;display:flex;overflow-x:auto}.zqLHca_tabs button{min-width:0;height:34px;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;white-space:nowrap;background:0 0;border:1px solid #0000;border-radius:7px;flex:none;align-items:center;gap:7px;padding:0 11px;font-size:13px;display:inline-flex}.zqLHca_tabs button:hover{background:var(--dsw-alias-interactive-bg-hover)}.zqLHca_tabs button[aria-current=page]{border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:500}.zqLHca_content{min-width:0;padding-top:18px}@media (width<=720px){.zqLHca_identity{padding-top:0}.zqLHca_tabs{margin-inline:-4px}.zqLHca_tabs button{padding-inline:9px}.zqLHca_content{padding-top:14px}}";
		const tagId$1 = "@duiba/dsh-client-ui-enterprise/EnterpriseSettingsSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			document.head.appendChild(tag);
		}
		var EnterpriseSettingsSection_module_css_default = {
			"role": "zqLHca_role",
			"content": "zqLHca_content",
			"identity": "zqLHca_identity",
			"tabs": "zqLHca_tabs",
			"account": "zqLHca_account",
			"avatar": "zqLHca_avatar",
			"root": "zqLHca_root"
		};
		//#endregion
		//#region lib/types/client/EnterpriseSettingsSection.js
		/** Enterprise account, sharing, and administration controls inside Settings. */
		/** One Settings page that owns every enterprise control. */
		function EnterpriseSettingsSection({ api, close, loadIdentity, retryIdentity, openSession, redirectToLogin, signOut, useIdentity }) {
			const identity = useIdentity((value) => value);
			const isAdmin = identityCan(identity, "admin.access");
			const [tab, setTab] = (0, react.useState)("account");
			(0, react.useEffect)(() => {
				loadIdentity();
			}, [loadIdentity]);
			(0, react.useEffect)(() => {
				if (!isAdmin && tab === "admin") setTab("account");
			}, [isAdmin, tab]);
			if (identity.status === "unavailable") return retryButton(retryIdentity);
			if (identity.status === "password-changed") return (0, react_jsx_runtime.jsx)(AccountSettings, { changed: true, redirectToLogin });
			if (identity.status !== "authenticated") return null;
			const { username, displayName } = identity.principal;
			const name = displayName || username;
			const tabs = [
				{
					id: "account",
					label: "当前账户",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutlineRegular, {})
				},
				{
					id: "shared",
					label: "群组会话",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutlineRegular, {})
				},
				...isAdmin ? [{
					id: "admin",
					label: "管理后台",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChecklistOutlineRegular, {})
				}] : []
			];
			return (0, react_jsx_runtime.jsxs)("section", {
				className: EnterpriseSettingsSection_module_css_default.root,
				children: [
					(0, react_jsx_runtime.jsxs)("header", {
						className: EnterpriseSettingsSection_module_css_default.identity,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								className: EnterpriseSettingsSection_module_css_default.avatar,
								children: initialOf(name)
							}),
							(0, react_jsx_runtime.jsxs)("span", {
								className: EnterpriseSettingsSection_module_css_default.account,
								children: [(0, react_jsx_runtime.jsx)("strong", { children: name }), (0, react_jsx_runtime.jsx)("small", { children: username === "" ? "" : `@${username}` })]
							}),
							(0, react_jsx_runtime.jsx)("span", {
								className: EnterpriseSettingsSection_module_css_default.role,
								children: isAdmin ? "管理员" : "成员"
							})
						]
					}),
					(0, react_jsx_runtime.jsx)("nav", {
						className: EnterpriseSettingsSection_module_css_default.tabs,
						"aria-label": "企业管理导航",
						children: tabs.map((item) => (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							"aria-current": tab === item.id ? "page" : void 0,
							onClick: () => {
								setTab(item.id);
							},
							children: [item.icon, (0, react_jsx_runtime.jsx)("span", { children: item.label })]
						}, item.id))
					}),
					(0, react_jsx_runtime.jsxs)("div", {
						className: EnterpriseSettingsSection_module_css_default.content,
						children: [
							tab === "account" && (0, react_jsx_runtime.jsx)(AccountSettings, {
								api,
								signOut,
								redirectToLogin
							}),
							tab === "shared" && (0, react_jsx_runtime.jsx)(SharedSettings, {
								api,
								openSession,
								onOpenSession: close
							}),
							tab === "admin" && isAdmin && (0, react_jsx_runtime.jsx)(AdminSettings, {
								api,
								selfUsername: username
							})
						]
					})
				]
			});
		}
		function initialOf(name) {
			return (Array.from(new Intl.Segmenter(void 0, { granularity: "grapheme" }).segment(name), (part) => part.segment)[0] ?? "?").toUpperCase();
		}
		//#endregion
		//#region \0dsh-css:/Users/qianmeng/Dev/github-project/deepseek-harness-duiba/packages/client/ui-enterprise/src/client/EnterpriseDirectoryFlow.module.css.mjs
		const css = ".uzYfdW_field{color:var(--dsw-alias-label-secondary);gap:8px;font-size:13px;display:grid}.uzYfdW_field select{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);width:100%;min-height:36px;color:inherit;font:inherit;border-radius:6px;padding:0 10px}.uzYfdW_error{color:var(--dsw-alias-state-error-primary);margin-top:10px;font-size:12px;line-height:1.5}";
		const tagId = "@duiba/dsh-client-ui-enterprise/EnterpriseDirectoryFlow.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@duiba/dsh-client-ui-enterprise";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var EnterpriseDirectoryFlow_module_css_default = {
			"error": "uzYfdW_error",
			"field": "uzYfdW_field"
		};
		//#endregion
		//#region lib/types/client/EnterpriseDirectoryFlow.js
		/** Enterprise group selection wrapped around the composed directory picker. */
		/**
		* Require an explicit writable group before delegating directory selection to
		* the lower-priority native or browse occupant.
		* @param props - standard owner conversation plus Enterprise creation services.
		* @returns the group dialog or the delegated directory picker.
		*/
		function EnterpriseDirectoryFlow(props) {
			const { open, busy, scopes, beginWorkspaceCreation, cancelWorkspaceCreation, renderFactorySlot } = props;
			const [status, setStatus] = (0, react.useState)("selecting");
			const [selectedScopeId, setSelectedScopeId] = (0, react.useState)(scopes[0]?.scopeId ?? "");
			const [failure, setFailure] = (0, react.useState)(null);
			const run = (0, react.useRef)(0);
			const reservation = (0, react.useRef)(false);
			const openRef = (0, react.useRef)(open);
			openRef.current = open;
			const cancelReservation = (0, react.useCallback)(() => {
				if (!reservation.current) return;
				reservation.current = false;
				cancelWorkspaceCreation();
			}, [cancelWorkspaceCreation]);
			const reset = (0, react.useCallback)(() => {
				run.current += 1;
				cancelReservation();
				setStatus("selecting");
				setFailure(null);
			}, [cancelReservation]);
			(0, react.useEffect)(() => {
				if (!open) reset();
			}, [open, reset]);
			(0, react.useEffect)(() => () => {
				run.current += 1;
				cancelReservation();
			}, [cancelReservation]);
			const start = (0, react.useCallback)(async (scopeId) => {
				const currentRun = ++run.current;
				setFailure(null);
				setStatus("starting");
				try {
					await beginWorkspaceCreation(scopeId);
					if (currentRun !== run.current || !openRef.current) {
						await cancelWorkspaceCreation();
						return;
					}
					reservation.current = true;
					setStatus("picking");
				} catch (error) {
					if (currentRun !== run.current) return;
					const message = error instanceof Error ? error.message : String(error);
					if (scopes.length === 1) {
						props.onError(message);
						return;
					}
					setFailure(message);
					setStatus("selecting");
				}
			}, [beginWorkspaceCreation, cancelWorkspaceCreation, scopes, props.onError]);
			(0, react.useEffect)(() => {
				const [onlyScope] = scopes;
				if (open && onlyScope !== void 0 && scopes.length === 1 && status === "selecting") start(onlyScope.scopeId);
			}, [
				open,
				scopes,
				start,
				status
			]);
			const cancel = (0, react.useCallback)(() => {
				reset();
				props.onCancel();
			}, [props.onCancel, reset]);
			const reportError = (0, react.useCallback)((message) => {
				reset();
				props.onError(message);
			}, [props.onError, reset]);
			const picked = (0, react.useCallback)((path) => {
				if (!reservation.current) return;
				// The host now owns completion or rollback, even if the picker unmounts.
				reservation.current = false;
				props.onPicked(path);
			}, [props.onPicked]);
			if (!open) return null;
			if (status === "picking") return renderFactorySlot(props.surface, {
				open, busy, onPicked: picked, onCancel: cancel, onError: reportError
			}, { fallback: null });
			if (scopes.length === 1) return null;
			return (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
				open: true,
				onClose: status === "starting" ? () => {} : cancel,
				closeLabel: "关闭",
				title: "选择工作区群组",
				description: "新工作区将永久属于所选群组。",
				footer: (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
					variant: "outline",
					disabled: status === "starting",
					onClick: cancel,
					children: "取消"
				}), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
					variant: "primary",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconFolderCloseRegular, { size: 16 }),
					disabled: selectedScopeId === "" || status === "starting",
					onClick: () => {
						start(selectedScopeId);
					},
					children: status === "starting" ? "正在准备…" : "选择文件夹"
				})] }),
				children: [(0, react_jsx_runtime.jsxs)("label", {
					className: EnterpriseDirectoryFlow_module_css_default.field,
					children: [(0, react_jsx_runtime.jsx)("span", { children: "目标群组" }), (0, react_jsx_runtime.jsx)("select", {
						value: selectedScopeId,
						disabled: status === "starting",
						onChange: (event) => {
							setSelectedScopeId(event.target.value);
						},
						children: scopes.map((scope) => (0, react_jsx_runtime.jsx)("option", {
							value: scope.scopeId,
							children: scope.label
						}, scope.scopeId))
					})]
				}), failure !== null && (0, react_jsx_runtime.jsx)("div", {
					className: EnterpriseDirectoryFlow_module_css_default.error,
					role: "alert",
					children: failure
				})]
			});
		}
		//#endregion
		//#region lib/types/client/composer-access.js
		/** Fail-closed Enterprise write-access projection into the standard composer block registry. */
		const CHECKING_REASON = "正在确认发送权限…";
		const READ_ONLY_REASON = "此会话为只读，只有创建者可以继续发送消息";
		const UNAVAILABLE_REASON = "非对话创建者，无法进行对话";
		/**
		* One dominant block that preserves the latest block published underneath it.
		* This lets Enterprise access compose with model availability without changing
		* the single-value registry owned by the standard conversation package.
		*/
		var ComposerBlockOverlay = class {
			blocks;
			sessionId;
			store;
			underlying;
			overlay;
			unsubscribe;
			writing = false;
			constructor(blocks, sessionId, reason) {
				this.blocks = blocks;
				this.sessionId = sessionId;
				this.store = blocks.storeFor(sessionId);
				this.underlying = this.store.getSnapshot();
				this.overlay = { reason };
				this.unsubscribe = this.store.subscribe(() => {
					if (this.writing) return;
					const current = this.store.getSnapshot();
					if (current === this.overlay) return;
					this.underlying = current;
					this.write(this.overlay);
				});
				this.write(this.overlay);
			}
			/** Replace the visible reason without disturbing the preserved lower block. */
			setReason(reason) {
				// rc.1 ignores equal reasons. Keep the exact object which the
				// registry retained so dispose can still recognize our block.
				if (this.overlay.reason === reason) return;
				const next = { reason };
				this.overlay = next;
				this.write(next);
			}
			/** Remove this overlay and restore the latest lower block. */
			dispose() {
				this.unsubscribe();
				if (this.store.getSnapshot() === this.overlay) this.write(this.underlying);
			}
			write(block) {
				this.writing = true;
				try {
					this.blocks.set(this.sessionId, block);
				} finally {
					this.writing = false;
				}
			}
		};
		/**
		* Disable the selected Session's composer until the Host confirms write access.
		* Selection changes invalidate older responses; transport failures remain
		* blocked until refresh, while the Host authorization policy remains final.
		* @param ctx - Enterprise client context.
		* @returns controls for invalidating and rechecking the current selection.
		*/
		function installComposerAccessGuard(ctx, unavailable) {
			let observed;
			let generation = 0;
			let overlay;
			let suspended = true;
			const release = () => {
				overlay?.dispose();
				overlay = void 0;
			};
			const sync = async (force = false) => {
				const { byId } = ctx.sessions.list.getSnapshot();
				const sessionId = Object.values(byId).find((row) => row.retainedBy.mainView > 0)?.id;
				if (!force && sessionId === observed) return;
				const current = ++generation;
				if (sessionId !== observed) {
					observed = sessionId;
					release();
				}
				if (sessionId === void 0) return;
				if (overlay) overlay.setReason(CHECKING_REASON);
				else overlay = new ComposerBlockOverlay(ctx.conversation.blocks, sessionId, CHECKING_REASON);
				if (suspended) return;
				let result;
				try {
					result = await ctx.remote.sessionAccessRemote.sessionAccess(sessionId);
				} catch {
					// Transport failures and denied checks both leave the block in place.
				}
				if (current !== generation) return;
				if (!result?.ok || typeof result.value?.writable !== "boolean") {
					unavailable();
					overlay?.setReason(UNAVAILABLE_REASON);
				} else if (result.value.writable) release();
				else overlay.setReason(READ_ONLY_REASON);
			};
			const unsubscribe = ctx.sessions.list.subscribe(() => sync());
			sync();
			return {
				block() {
					suspended = true;
					sync(true);
				},
				refresh() {
					suspended = false;
					return sync(true);
				},
				dispose() {
					generation++;
					unsubscribe();
					release();
				}
			};
		}
		//#endregion
		//#region lib/types/client/index.js
		/** Enterprise browser plugin: administration surfaces and group-scoped Workspace creation. */
		/** Lower priorities shadow the standard directory-flow occupant at priority zero. */
		const ENTERPRISE_DIRECTORY_FLOW_PRIORITY = -100;
		const DIRECTORY_FLOWS = [
			"conversation.hero.workspace.directoryFlow",
			"sidebar.workspaces.directoryFlow",
			"workspace.picker.directoryFlow"
		];
		/** Services required by the slot registrations, permission-based picker composition, and their callbacks. */
		const inject = [
			"loader",
			"slots",
			"sessions",
			"uiWorkspace",
			"conversation",
			"remote",
			"remote.authAdmin",
			"remote.authGroups",
			"remote.sessionAccessRemote"
		];
		/**
		* Remove the standard picker client entry while leaving its Host backend mounted.
		* Loader disposal retracts all three outlets without removing the leaf factories.
		* @param ctx - client context carrying the root Loader.
		*/
		async function withdrawDirectoryPickerSurfaces(ctx) {
			for (const entry of ctx.loader.entries()) {
				if (entry.options.name === "@deepseek-ai/dsh-host-directory-picker-auto") await ctx.loader.remove(entry.id);
			}
		}
		function installAccess(remoteCtx, identity) {
			const remote = remoteCtx.remote.sessionAccessRemote;
			const composer = installComposerAccessGuard(remoteCtx, () => identity.unavailable());
			// Stock slots must disappear even if the first cookie check fails.
			const removeStock = () => withdrawDirectoryPickerSurfaces(remoteCtx).then(() => true, () => false);
			let removed = removeStock();
			// Removing the stock outlets also removes their routing factory; the
			// advertised leaf remains registered and enforces its own access gate.
			const kind = globalThis.__DSH_DIRECTORY_PICKER_BACKEND__?.kind;
			const surface = kind === "browse" ? "directory.browser.web" : kind === "native" ? "directory.browser.native" : void 0;
			const cancelWorkspaceCreation = () => remote.cancelWorkspaceCreation();
			let flows;
			let closing;
			let previous;
			let revision = 0;
			const withdraw = () => {
				revision++;
				if (flows) {
					closing = flows.dispose();
					flows = void 0;
				}
			};
			return {
				block() {
					composer.block();
					withdraw();
				},
				async refresh(recovering) {
					const current = ++revision;
					const ready = await (removed ??= removeStock());
					if (current !== revision) return false;
					if (!ready) {
						removed = void 0;
						throw new Error("Workspace picker unavailable");
					}
					const result = await remote.workspaceCreationScopes();
					if (current !== revision) return false;
					if (!result.ok || !Array.isArray(result.value)) throw new Error("Workspace scopes unavailable");
					const scopes = result.value;
					const next = new Set();
					for (const row of scopes) {
						if (!nonblank(row?.scopeId) || typeof row.label !== "string" || row.readOnly !== false) {
							throw new Error("Invalid workspace scope");
						}
						next.add(row.scopeId);
					}
					// A stream can have populated shared rows before the first
					// successful lookup. Without a baseline we cannot prove no loss.
					if (recovering && !previous) {
						identity.navigate();
						return false;
					}
					if (previous) for (const id of previous) {
						if (!next.has(id)) {
							identity.navigate();
							return false;
						}
					}
					previous = next;
					await closing;
					if (current !== revision) return false;
					await composer.refresh();
					if (current !== revision) return false;
					if (scopes.length && surface) {
						const beginWorkspaceCreation = async (scopeId) => {
							if (current !== revision) throw new Error("请重新选择工作区群组。");
							const outcome = await remote.beginWorkspaceCreation(scopeId);
							if (!outcome.ok) throw new Error(outcome.error.message);
						};
						const injected = () => ({ scopes, surface, beginWorkspaceCreation, cancelWorkspaceCreation });
						flows = remoteCtx.inject(["slots"], (flowCtx) => {
							for (const name of DIRECTORY_FLOWS) {
								flowCtx.slots.inject(name, () => flowCtx.slots.register({
									name, priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY, inject: injected
								}, EnterpriseDirectoryFlow));
							}
						});
					}
					return true;
				},
				dispose() {
					withdraw();
					composer.dispose();
				}
			};
		}
		function apiOf(ctx, identity) {
			return {
				users: () => ctx.remote.authAdmin.users(),
				createUser: (username, displayName, password, roles) => ctx.remote.authAdmin.createUser(username, displayName, password, roles),
				updateUser: (userId, patch) => ctx.remote.authAdmin.updateUser(userId, patch),
				setUserPassword: (userId, password) => ctx.remote.authAdmin.setUserPassword(userId, password),
				deleteUser: (userId) => ctx.remote.authAdmin.deleteUser(userId),
				changeOwnPassword: (current, next) => identity.change(() => ctx.remote.authAdmin.changeOwnPassword(current, next)),
				roles: () => ctx.remote.authAdmin.roles(),
				permissions: () => ctx.remote.authAdmin.permissions(),
				createRole: (label, permissions) => ctx.remote.authAdmin.createRole(label, permissions),
				updateRole: (roleId, patch) => ctx.remote.authAdmin.updateRole(roleId, patch),
				deleteRole: (roleId) => ctx.remote.authAdmin.deleteRole(roleId),
				allGroups: () => ctx.remote.authAdmin.allGroups(),
				deleteGroup: (groupId) => ctx.remote.authAdmin.deleteGroup(groupId),
				createGroup: (name) => ctx.remote.authGroups.createGroup(name),
				renameGroup: (groupId, name) => ctx.remote.authGroups.renameGroup(groupId, name),
				addMember: (groupId, username) => ctx.remote.authGroups.addMember(groupId, username),
				removeMember: (groupId, username) => ctx.remote.authGroups.removeMember(groupId, username),
				sharedSessions: () => ctx.remote.sessionAccessRemote.library()
			};
		}
		// Without the stock card UI, chat would show archived proposals as code.
		function HiddenActionCard() {
			return null;
		}
		/** Contribute the identity badge and Enterprise Settings section. */
		function apply(ctx) {
			ctx.inject([
				"loader",
				"slots",
				"sessions",
				"uiWorkspace",
				"conversation",
				"remote.authAdmin",
				"remote.authGroups",
				"remote.sessionAccessRemote"
			], (scope) => {
				const identity = new IdentityController(scope);
				const account = {
					hooks: { identity: identity.store },
					retryIdentity: () => identity.load(true),
					redirectToLogin: () => identity.navigate("/login")
				};
				const settings = {
					...account,
					api: apiOf(scope, identity),
					loadIdentity: () => identity.load(),
					signOut: () => identity.change(),
					openSession: (sessionId) => scope.uiWorkspace.openSession(sessionId)
				};
				scope.effect(() => scope.slots.inject("sidebar.footer.action", () => scope.slots.register({
					name: "sidebar.footer.action",
					id: "enterprise-identity",
					order: 20,
					inject: () => account
				}, UserBadge)), "ui-enterprise: sidebar badge");
				scope.effect(() => scope.slots.inject("conversation.chat.markdown.fence", () => scope.slots.register({
					name: "conversation.chat.markdown.fence",
					key: "action-card",
					id: "enterprise-action-card"
				}, HiddenActionCard)), "ui-enterprise: hide action card markup");
				scope.effect(() => scope.slots.inject("settings.section", () => scope.slots.register({
					name: "settings.section",
					id: "enterprise",
					order: 30,
					label: "企业管理",
					inject: () => settings
				}, EnterpriseSettingsSection)), "ui-enterprise: settings section");
				// One boot probe covers both the badge and scope setup. A later
				// Settings mount still requests a fresh account snapshot.
				return identity.load();
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map
// Composing entry: the roster loads this id; it requires the three module
// registrations above and mounts them as child plugins in carrier → remotes →
// UI order. Each child keeps its own inject array, so service-gated activation
// is preserved; the entry-level inject union below preserves roster ordering.
window.__ModuleLoader__.load({
  id: "@duiba/dsh-web-enterprise",
  factory: (require) => {
    const carrier = require("@duiba/dsh-client-connection-enterprise")
    const remotes = require("@duiba/dsh-api-enterprise-remotes")
    const ui = require("@duiba/dsh-client-ui-enterprise")
    return {
      apply(ctx) {
        ctx.plugin(carrier)
        ctx.plugin(remotes)
        ctx.plugin(ui)
      },
    }
  },
})
