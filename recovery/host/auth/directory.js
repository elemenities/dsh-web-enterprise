import { AuthDirectoryService } from "../../core/auth.js";
import { LocalAuthService } from "./service.js";
import { Service } from "@deepseek-ai/cordis";

/** `ctx.authDirectory` Provider backed by the local account domain. */
/** Local account projection for access-policy Consumers. */
class LocalAuthDirectoryProvider extends AuthDirectoryService {
	static inject = ["auth"];
	auth;
	constructor(ctx) {
		super(ctx);
		const auth = ctx.get("auth");
		if (!(auth instanceof LocalAuthService))
			throw new Error("host-auth-local: authDirectory requires the local auth Provider");
		this.auth = auth;
	}
	/** Wait for bootstrap seeding before publishing directory reads. */
	async [Service.init]() {
		await this.auth.whenReady();
	}
	/** @inheritdoc */
	listUsers() {
		return this.auth.listUsers().map(({ userId, displayName }) => ({
			userId,
			displayName,
		}));
	}
	/** @inheritdoc */
	listGroupsOf(userId) {
		return this.auth.listGroupsOf(userId);
	}
	/** @inheritdoc */
	listAllGroups() {
		return this.auth.listAllGroups();
	}
}

export { LocalAuthDirectoryProvider };
