function header(headers, name) {
	if (headers instanceof Headers) return headers.get(name) ?? undefined;
	const value = headers[name];
	return typeof value === "string" ? value : undefined;
}

function parseAuthority(authority) {
	try {
		return new URL(`http://${authority}`);
	} catch {
		return;
	}
}

function isLoopbackHostname(hostname) {
	if (hostname === "localhost" || hostname === "[::1]") return true;
	const parts = hostname.split(".");
	return (
		parts.length === 4 &&
		parts[0] === "127" &&
		parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
	);
}

function canonicalAuthority(entry, entryUrl) {
	const port = entryUrl.port !== "" ? entryUrl.port : new URL(`https://${entry}`).port;
	return port === "" ? entryUrl.hostname : `${entryUrl.hostname}:${port}`;
}

function assertTrustedAuthority(entry) {
	const entryUrl = parseAuthority(entry);
	if (entryUrl !== undefined && canonicalAuthority(entry, entryUrl) === entry.toLowerCase()) return;
	throw new Error(
		`client-connection: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`,
	);
}

function isTrustedAuthority(hostUrl, trustedHosts) {
	return trustedHosts.some((entry) => {
		const entryUrl = parseAuthority(entry);
		if (entryUrl === undefined) return false;
		return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
			? entryUrl.hostname === hostUrl.hostname
			: entryUrl.host === hostUrl.host;
	});
}

function loopbackPeer(socket) {
	const address = socket?.remoteAddress;
	return (
		address === "::1" || (typeof address === "string" && isLoopbackHostname(address.replace(/^::ffff:/, "")))
	);
}

// No proxy trust by default. Plain HTTP is only for a local socket and
// loopback authority, never inferred from caller-controlled proxy headers.
function isSessionTransport(request, trustedHosts) {
	const { headers, socket } = request;
	const tls = socket?.encrypted === true;
	if (
		!tls &&
		(!loopbackPeer(socket) ||
			Object.keys(headers).some((key) => key === "forwarded" || key.startsWith("x-forwarded-")))
	)
		return false;
	if (!isTrustedApiRequest(request, tls ? trustedHosts : [])) return false;
	const origin = header(headers, "origin");
	if (origin === undefined) return true;
	try {
		return origin === new URL(`${tls ? "https" : "http"}://${header(headers, "host")}`).origin;
	} catch {
		return false;
	}
}

function isTrustedApiRequest(request, trustedHosts) {
	const host = header(request.headers, "host");
	if (host === undefined) return false;
	const hostUrl = parseAuthority(host);
	if (hostUrl === undefined) return false;
	if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false;
	if (header(request.headers, "sec-fetch-site") === "cross-site") return false;
	const origin = header(request.headers, "origin");
	if (origin === undefined) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}

export { isTrustedApiRequest, isSessionTransport, assertTrustedAuthority, loopbackPeer };
