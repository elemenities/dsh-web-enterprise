import { mountStyle } from "./style.js";
import AccountOverlaySheet from "./AccountOverlay.css";
import * as React from "react";
import * as UI from "@deepseek-ai/dsh-client-ui-primitives";

const AccountOverlayStyles = mountStyle("AccountOverlay", AccountOverlaySheet, {
	signOutButton: "oACKwG_signOutButton",
	signOut: "oACKwG_signOut",
	successIcon: "oACKwG_successIcon",
	success: "oACKwG_success",
	error: "oACKwG_error",
	header: "oACKwG_header",
	root: "oACKwG_root",
	controls: "oACKwG_controls",
	actions: "oACKwG_actions",
	form: "oACKwG_form",
});

/** Account-security controls for every authenticated user. */
/** Manage the acting user's password and current login session; password changes revoke every session. */
function AccountSettings({ api, signOut, redirectToLogin, changed }) {
	const [current, setCurrent] = React.useState("");
	const [next, setNext] = React.useState("");
	const [confirm, setConfirm] = React.useState("");
	const [pending, setPending] = React.useState(false);
	const [error, setError] = React.useState("");
	const [logoutError, setLogoutError] = React.useState("");
	const [signingOut, setSigningOut] = React.useState(false);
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
	return (
		<section className={AccountOverlayStyles.root} aria-labelledby={"enterprise-account-title"}>
			{
				<header className={AccountOverlayStyles.header}>
					{<h2 id={"enterprise-account-title"}>{"账户与安全"}</h2>}
					{<p>{"管理密码和当前登录状态"}</p>}
				</header>
			}
			{changed ? (
				<div className={AccountOverlayStyles.success}>
					{<span className={AccountOverlayStyles.successIcon}>{<UI.IconCheckOutlineRegular />}</span>}
					{
						<div>
							{<h3>{"密码已更新"}</h3>}
							{<p>{"为保护账户，所有登录会话都已退出。请使用新密码重新登录。"}</p>}
						</div>
					}
					{
						<UI.Button variant={"primary"} onClick={redirectToLogin}>
							{"重新登录"}
						</UI.Button>
					}
				</div>
			) : (
				<div className={AccountOverlayStyles.controls}>
					{
						<form
							className={AccountOverlayStyles.form}
							onSubmit={(event) => {
								submit(event);
							}}
						>
							{
								<label>
									{"当前密码"}
									{
										<input
											type={"password"}
											autoComplete={"current-password"}
											value={current}
											onChange={(e) => {
												setCurrent(e.target.value);
											}}
											required={true}
										/>
									}
								</label>
							}
							{
								<label>
									{"新密码"}
									{
										<input
											type={"password"}
											autoComplete={"new-password"}
											minLength={8}
											value={next}
											onChange={(e) => {
												setNext(e.target.value);
											}}
											required={true}
										/>
									}
									{<small>{"至少 8 位字符"}</small>}
								</label>
							}
							{
								<label>
									{"确认新密码"}
									{
										<input
											type={"password"}
											autoComplete={"new-password"}
											minLength={8}
											value={confirm}
											onChange={(e) => {
												setConfirm(e.target.value);
											}}
											required={true}
										/>
									}
								</label>
							}
							{error !== "" && (
								<p className={AccountOverlayStyles.error} role={"alert"}>
									{error}
								</p>
							)}
							{
								<div className={AccountOverlayStyles.actions}>
									{
										<UI.Button
											variant={"primary"}
											type={"submit"}
											disabled={pending || signingOut}
										>
											{pending ? "正在更新…" : "更新密码"}
										</UI.Button>
									}
								</div>
							}
						</form>
					}
					{
						<div className={AccountOverlayStyles.signOut}>
							{
								<div>
									{<h3>{"退出登录"}</h3>}
									{<p>{"退出当前设备上的登录状态。"}</p>}
								</div>
							}
							{
								<UI.Button
									variant={"outline"}
									className={AccountOverlayStyles.signOutButton}
									disabled={signingOut || pending}
									onClick={() => {
										leave();
									}}
								>
									{signingOut ? "正在退出…" : "退出登录"}
								</UI.Button>
							}
							{logoutError && (
								<p className={AccountOverlayStyles.error} role={"alert"}>
									{logoutError}
								</p>
							)}
						</div>
					}
				</div>
			)}
		</section>
	);
}

export { AccountSettings };
