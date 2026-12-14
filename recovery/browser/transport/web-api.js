import { AbstractApiClient } from "./fetch-client.js";

/** Browser API carrier: HTTP upstream plus one WebSocket per downstream event stream. */
/** Browser platform subclass: unary/respond use fetch; mux/host use downlink-only WebSockets. */
class WebApiClient extends AbstractApiClient {
	doFetch(input, init) {
		return globalThis.fetch(input, init);
	}
}

export { WebApiClient };
