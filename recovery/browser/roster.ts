interface Plugin {
	readonly inject?: readonly string[];
	apply(ctx: Context): unknown;
}
interface Context {
	plugin(child: Plugin): unknown;
}

// Preserve each child's own injection contract and lifetime. No services are
// requested on the root seat itself.
export function compose(require: (id: string) => Plugin): Plugin {
	const carrier = require("@duiba/dsh-client-connection-enterprise");
	const remotes = require("@duiba/dsh-api-enterprise-remotes");
	const ui = require("@duiba/dsh-client-ui-enterprise");
	return {
		apply(ctx) {
			ctx.plugin(carrier);
			ctx.plugin(remotes);
			ctx.plugin(ui);
		},
	};
}
