const CHECKING_REASON = "正在确认发送权限…";

const READ_ONLY_REASON = "此会话为只读，只有创建者可以继续发送消息";

const UNAVAILABLE_REASON = "非对话创建者，无法进行对话";

/**
 * One dominant block that preserves the latest block published underneath it.
 * This lets Enterprise access compose with model availability without changing
 * the single-value registry owned by the standard conversation package.
 */
class ComposerBlockOverlay {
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
}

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
		overlay = undefined;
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
		if (sessionId === undefined) return;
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
		},
	};
}

export { installComposerAccessGuard };
