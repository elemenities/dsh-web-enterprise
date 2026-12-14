/** Browser-safe UUID generation for client-side wire correlation. */
/**
 * Generate an RFC 4122 version 4 UUID without requiring a secure context.
 * @returns a UUID backed by `crypto.getRandomValues()`, which browsers expose on insecure origins.
 */
function randomUuid() {
	const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	view.setUint8(6, (view.getUint8(6) & 15) | 64);
	view.setUint8(8, (view.getUint8(8) & 63) | 128);
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export { randomUuid };
