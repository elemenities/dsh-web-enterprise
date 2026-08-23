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
		/** Browser identity controller owned by one Enterprise plugin instance. */
		/** Owns identity polling and publishes stable snapshots to slot-bound hooks. */
		var IdentityController = class {
			request;
			signedOut;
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
			constructor(request, signedOut) {
				this.request = request;
				this.signedOut = signedOut;
			}
			/** Refresh the current account and redirect when the login session is absent. */
			async load() {
				let next;
				try {
					const response = await this.request("/api/auth/session", { headers: { accept: "application/json" } });
					if (!response.ok) throw new Error(`session probe: ${String(response.status)}`);
					const body = await response.json();
					next = body.authenticated && body.principal !== void 0 ? {
						status: "authenticated",
						principal: body.principal
					} : {
						status: "signed-out",
						principal: void 0
					};
				} catch {
					next = {
						status: "signed-out",
						principal: void 0
					};
				}
				this.publish(next);
				if (next.status === "signed-out") this.signedOut();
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
		/** Sidebar identity summary. */
		/** Signed-in identity summary; account controls live in Settings. */
		function UserBadge({ wide, useIdentity, loadIdentity }) {
			const identity = useIdentity((value) => value);
			(0, react.useEffect)(() => {
				loadIdentity();
			}, [loadIdentity]);
			const name = identity.principal?.displayName || identity.principal?.username || "正在加载";
			const username = identity.principal?.username ?? "";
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
		function AccountSettings({ api, signOut, redirectToLogin }) {
			const [current, setCurrent] = (0, react.useState)("");
			const [next, setNext] = (0, react.useState)("");
			const [confirm, setConfirm] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const [changed, setChanged] = (0, react.useState)(false);
			const [signingOut, setSigningOut] = (0, react.useState)(false);
			const submit = async (event) => {
				event.preventDefault();
				if (next !== confirm) {
					setError("两次输入的新密码不一致。");
					return;
				}
				setPending(true);
				setError("");
				const result = await api.changeOwnPassword(current, next);
				setPending(false);
				if (!result.ok) {
					setError(result.error.message);
					return;
				}
				setChanged(true);
			};
			const leave = async () => {
				setSigningOut(true);
				await signOut();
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
							children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconCheckOutline16, {})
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
									disabled: pending,
									children: pending ? "正在更新…" : "更新密码"
								})
							})
						]
					}), (0, react_jsx_runtime.jsxs)("div", {
						className: AccountOverlay_module_css_default.signOut,
						children: [(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("h3", { children: "退出登录" }), (0, react_jsx_runtime.jsx)("p", { children: "退出当前设备上的登录状态。" })] }), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							className: AccountOverlay_module_css_default.signOutButton,
							disabled: signingOut,
							onClick: () => {
								leave();
							},
							children: signingOut ? "正在退出…" : "退出登录"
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
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutline16, {}),
					...optionalCount(users)
				},
				{
					id: "roles",
					label: "角色",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChecklistOutline14, {}),
					...optionalCount(roles)
				},
				{
					id: "groups",
					label: "群组",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconDataOutline16, {}),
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
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutline16, {}),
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
												children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutline16, {})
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
												children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutline16, {})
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
						description: "用权限组合定义成员在企业空间中的操作范围。",
						action: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutline16, {}),
							onClick: () => {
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
					}),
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
									children: role.permissions.map((permission) => (0, react_jsx_runtime.jsx)("code", { children: permission }, permission))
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
										children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutline16, {})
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
										children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutline16, {})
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
			const [permissions, setPermissions] = (0, react.useState)(role === null ? [] : [...role.permissions]);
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
						description: "权限会完整替换为当前选择。"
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
						children: available.items.filter((permission) => permission !== "admin.access").map((permission) => (0, react_jsx_runtime.jsx)(Check, {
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
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutline16, {}),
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
									children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconCloseOutline16, {})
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
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconEditOutline16, {})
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
						children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutline16, {})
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
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconRefreshOutline16, {}),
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
							icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconRefreshOutline16, {}),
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
				icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutline16, {}),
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
							children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutline16, {})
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
		function EnterpriseSettingsSection({ api, close, loadIdentity, openSession, redirectToLogin, signOut, useIdentity }) {
			const identity = useIdentity((value) => value);
			const isAdmin = identityCan(identity, "admin.access");
			const [tab, setTab] = (0, react.useState)("account");
			(0, react.useEffect)(() => {
				loadIdentity();
			}, [loadIdentity]);
			(0, react.useEffect)(() => {
				if (!isAdmin && tab === "admin") setTab("account");
			}, [isAdmin, tab]);
			const principal = identity.principal;
			const name = principal?.displayName || principal?.username || "正在加载";
			const username = principal?.username ?? "";
			const tabs = [
				{
					id: "account",
					label: "当前账户",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutline16, {})
				},
				{
					id: "shared",
					label: "群组会话",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLinkOutline16, {})
				},
				...isAdmin ? [{
					id: "admin",
					label: "管理后台",
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChecklistOutline14, {})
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
			const { open, busy, scopes, beginWorkspaceCreation, cancelWorkspaceCreation, renderDelegate } = props;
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
					setFailure(error instanceof Error ? error.message : String(error));
					setStatus("selecting");
				}
			}, [beginWorkspaceCreation, cancelWorkspaceCreation]);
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
			const delegated = status === "picking" ? renderDelegate({
				open,
				busy,
				onPicked: props.onPicked,
				onCancel: cancel,
				onError: reportError
			}) : void 0;
			(0, react.useEffect)(() => {
				if (status === "picking" && delegated === void 0) reportError("当前部署没有可用的文件夹选择器。");
			}, [
				delegated,
				reportError,
				status
			]);
			if (!open || scopes.length === 1 || status === "picking") return delegated ?? null;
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
					icon: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconFolderClose16, { size: 16 }),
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
		* @returns disposer removing subscriptions and the active Enterprise block.
		*/
		function installComposerAccessGuard(ctx) {
			let observed;
			let generation = 0;
			let overlay;
			let disposed = false;
			const release = () => {
				overlay?.dispose();
				overlay = void 0;
			};
			const sync = () => {
				const sessionId = ctx.sessions.list.getSnapshot().current;
				if (sessionId === observed) return;
				observed = sessionId;
				generation += 1;
				const currentGeneration = generation;
				release();
				if (sessionId === void 0) return;
				overlay = new ComposerBlockOverlay(ctx.conversation.blocks, sessionId, CHECKING_REASON);
				ctx.remote.sessionAccessRemote.sessionAccess(sessionId).then((result) => {
					if (disposed || generation !== currentGeneration || observed !== sessionId) return;
					if (!result.ok) {
						overlay?.setReason(UNAVAILABLE_REASON);
						return;
					}
					if (result.value.writable) release();
					else overlay?.setReason(READ_ONLY_REASON);
				}, () => {
					if (disposed || generation !== currentGeneration || observed !== sessionId) return;
					overlay?.setReason(UNAVAILABLE_REASON);
				});
			};
			const unsubscribe = ctx.sessions.list.subscribe(sync);
			sync();
			return () => {
				disposed = true;
				generation += 1;
				unsubscribe();
				release();
			};
		}
		//#endregion
		//#region lib/types/client/index.js
		/** Enterprise browser plugin: administration surfaces and group-scoped Workspace creation. */
		/** Lower priorities shadow the standard directory-flow occupant at priority zero. */
		const ENTERPRISE_DIRECTORY_FLOW_PRIORITY = -100;
		/** Standard picker client entries removed when the current principal cannot create Group Workspaces. */
		const DIRECTORY_PICKER_SURFACES = new Set(["@deepseek-ai/dsh-client-ui-directory-picker-native", "@deepseek-ai/dsh-client-ui-directory-picker-browse"]);
		/** Services required by the slot registrations, permission-based picker composition, and their callbacks. */
		const inject = [
			"loader",
			"slots",
			"sessions",
			"conversation",
			"remote",
			"remote.authAdmin",
			"remote.authGroups",
			"remote.sessionAccessRemote"
		];
		/**
		* Remove the standard picker client entry while leaving its Host backend mounted.
		* Loader disposal retracts both directory-flow registrations before the UI settles.
		* @param ctx - client context carrying the root Loader.
		*/
		async function withdrawDirectoryPickerSurfaces(ctx) {
			const entries = [...ctx.loader.entries()].filter((entry) => DIRECTORY_PICKER_SURFACES.has(entry.options.name));
			for (const entry of entries.reverse()) await ctx.loader.remove(entry.id);
		}
		/** Render the first lower-priority directory-flow occupant through its registered inject face. */
		function renderDirectoryDelegate(ctx, slotName, owner) {
			const delegate = ctx.slots.entries(slotName).find((entry) => (entry.options.priority ?? 0) > ENTERPRISE_DIRECTORY_FLOW_PRIORITY);
			if (delegate === void 0) return void 0;
			if (delegate.children !== void 0 || delegate.store !== void 0 || delegate.locale !== void 0) throw new Error(`Enterprise directory-flow delegation does not support composed seats in "${slotName}"`);
			const component = delegate.component;
			return (0, react.createElement)(component, {
				...owner,
				...delegate.inject?.() ?? {}
			});
		}
		function apiOf(ctx) {
			return {
				users: () => ctx.remote.authAdmin.users(),
				createUser: (username, displayName, password, roles) => ctx.remote.authAdmin.createUser(username, displayName, password, roles),
				updateUser: (userId, patch) => ctx.remote.authAdmin.updateUser(userId, patch),
				setUserPassword: (userId, password) => ctx.remote.authAdmin.setUserPassword(userId, password),
				deleteUser: (userId) => ctx.remote.authAdmin.deleteUser(userId),
				changeOwnPassword: (current, next) => ctx.remote.authAdmin.changeOwnPassword(current, next),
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
		/** Contribute the identity badge and Enterprise Settings section. */
		function apply(ctx) {
			ctx.inject([
				"loader",
				"slots",
				"sessions",
				"conversation",
				"remote.authAdmin",
				"remote.authGroups",
				"remote.sessionAccessRemote"
			], (scope) => {
				const redirectToLogin = () => {
					globalThis.location.href = "/login";
				};
				const identity = new IdentityController(globalThis.fetch.bind(globalThis), redirectToLogin);
				const api = apiOf(scope);
				scope.effect(() => installComposerAccessGuard(scope), "ui-enterprise: composer write access");
				const signOut = async () => {
					await globalThis.fetch("/api/auth/logout", { method: "POST" }).catch(() => void 0);
					redirectToLogin();
				};
				const identityInjected = () => ({
					hooks: { identity: identity.store },
					loadIdentity: () => identity.load()
				});
				const settingsInjected = () => ({
					hooks: { identity: identity.store },
					api,
					loadIdentity: () => identity.load(),
					signOut,
					redirectToLogin,
					openSession: (sessionId) => {
						scope.sessions.open(sessionId);
					}
				});
				scope.effect(() => scope.slots.inject("sidebar.footer.action", () => scope.slots.register({
					name: "sidebar.footer.action",
					id: "enterprise-identity",
					order: 20,
					inject: identityInjected
				}, UserBadge)), "ui-enterprise: sidebar badge");
				scope.effect(() => scope.slots.inject("settings.section", () => scope.slots.register({
					name: "settings.section",
					id: "enterprise",
					order: 30,
					label: "企业管理",
					inject: settingsInjected
				}, EnterpriseSettingsSection)), "ui-enterprise: settings section");
				scope.inject(["remote.sessionAccessRemote"], async (remoteCtx) => {
					const result = await remoteCtx.remote.sessionAccessRemote.workspaceCreationScopes();
					if (!result.ok || result.value.length === 0) {
						await withdrawDirectoryPickerSurfaces(remoteCtx);
						return;
					}
					const scopes = result.value;
					const beginWorkspaceCreation = async (scopeId) => {
						const outcome = await remoteCtx.remote.sessionAccessRemote.beginWorkspaceCreation(scopeId);
						if (!outcome.ok) throw new Error(outcome.error.message);
					};
					const cancelWorkspaceCreation = async () => {
						await remoteCtx.remote.sessionAccessRemote.cancelWorkspaceCreation();
					};
					const injected = (slotName) => () => ({
						scopes,
						beginWorkspaceCreation,
						cancelWorkspaceCreation,
						renderDelegate: (owner) => renderDirectoryDelegate(remoteCtx, slotName, owner)
					});
					remoteCtx.slots.inject("conversation.hero.workspace.directoryFlow", () => remoteCtx.slots.inject("sidebar.workspaces.directoryFlow", function* () {
						yield remoteCtx.slots.register({
							name: "conversation.hero.workspace.directoryFlow",
							priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY,
							inject: injected("conversation.hero.workspace.directoryFlow")
						}, EnterpriseDirectoryFlow);
						yield remoteCtx.slots.register({
							name: "sidebar.workspaces.directoryFlow",
							priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY,
							inject: injected("sidebar.workspaces.directoryFlow")
						}, EnterpriseDirectoryFlow);
					}));
				});
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map