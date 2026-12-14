const plugin = "@duiba/dsh-client-ui-enterprise";

/** Keep the original module keys, selectors and order across repeated loader mounts. */
export function mountStyle<T extends Record<string, string>>(name: string, css: string, classes: T): T {
	const id = `${plugin}/${name}.module.css`;
	if (typeof document !== "undefined" && document.querySelector(`style[data-plugin-css=${JSON.stringify(id)}]`) === null) {
		const tag = document.createElement("style");
		tag.dataset.plugin = plugin;
		tag.dataset.pluginCss = id;
		tag.textContent = css;
		document.head.appendChild(tag);
	}
	return classes;
}
