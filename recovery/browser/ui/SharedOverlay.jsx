import { mountStyle } from "./style.js";
import SharedOverlaySheet from "./SharedOverlay.css";
import * as React from "react";
import * as UI from "@deepseek-ai/dsh-client-ui-primitives";

const SharedOverlayStyles = mountStyle("SharedOverlay", SharedOverlaySheet, {
	error: "y1i48G_error",
	header: "y1i48G_header",
	group: "y1i48G_group",
	empty: "y1i48G_empty",
	noGroups: "y1i48G_noGroups",
	manageRow: "y1i48G_manageRow",
	footer: "y1i48G_footer",
	shared: "y1i48G_shared",
	sessionInfo: "y1i48G_sessionInfo",
	manageHead: "y1i48G_manageHead",
	state: "y1i48G_state",
	root: "y1i48G_root",
	list: "y1i48G_list",
	sessionRow: "y1i48G_sessionRow",
	readonly: "y1i48G_readonly",
	groupChecks: "y1i48G_groupChecks",
	body: "y1i48G_body",
	tabs: "y1i48G_tabs",
	sessionIcon: "y1i48G_sessionIcon",
});

/** Read-only library of group-shared Sessions visible to the current identity. */
/** Group-shared Session library. Group assignment is immutable and has no sharing controls. */
function SharedSettings({ api, openSession, onOpenSession }) {
	const [rows, setRows] = React.useState([]);
	const [loading, setLoading] = React.useState(true);
	const [error, setError] = React.useState("");
	const reload = React.useCallback(async () => {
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
	React.useEffect(() => {
		reload();
	}, [reload]);
	const selectSession = (sessionId) => {
		openSession(sessionId);
		onOpenSession();
	};
	return (
		<section className={SharedOverlayStyles.root} aria-labelledby={"enterprise-shared-title"}>
			{
				<header className={SharedOverlayStyles.header}>
					{
						<div>
							{<h2 id={"enterprise-shared-title"}>{"群组会话"}</h2>}
							{<p>{"当前账号可见的群组历史"}</p>}
						</div>
					}
					{
						<UI.Button
							size={"sm"}
							variant={"ghost"}
							icon={<UI.IconRefreshOutlineRegular />}
							onClick={() => {
								reload();
							}}
						>
							{"刷新"}
						</UI.Button>
					}
				</header>
			}
			{error !== "" && (
				<div className={SharedOverlayStyles.error} role={"alert"}>
					{error}
					{
						<UI.Button
							size={"sm"}
							variant={"ghost"}
							onClick={() => {
								reload();
							}}
						>
							{"重试"}
						</UI.Button>
					}
				</div>
			)}
			{
				<div className={SharedOverlayStyles.body}>
					{loading ? (
						<div className={SharedOverlayStyles.state}>{"正在加载群组会话…"}</div>
					) : (
						<Library rows={rows} openSession={selectSession} />
					)}
				</div>
			}
			{
				<footer className={SharedOverlayStyles.footer}>
					{<span>{"只有会话创建者可以继续发送消息"}</span>}
				</footer>
			}
		</section>
	);
}

function Library({ rows, openSession }) {
	if (rows.length === 0)
		return (
			<Empty
				icon={<UI.IconLinkOutlineRegular />}
				title={"暂无群组会话"}
				description={"群组成员创建的会话会按群组显示在这里。"}
			/>
		);
	return (
		<div className={SharedOverlayStyles.list}>
			{rows.map((row) => (
				<button
					key={row.sessionId}
					type={"button"}
					className={SharedOverlayStyles.sessionRow}
					onClick={() => {
						openSession(row.sessionId);
					}}
				>
					{<span className={SharedOverlayStyles.sessionIcon}>{<UI.IconLinkOutlineRegular />}</span>}
					{
						<span className={SharedOverlayStyles.sessionInfo}>
							{<strong>{row.title || "未命名会话"}</strong>}
							{
								<small>
									{row.ownerName}
									{" · "}
									{formatTime(row.updatedAt)}
								</small>
							}
						</span>
					}
					{<span className={SharedOverlayStyles.group}>{row.groupName}</span>}
					{<span className={SharedOverlayStyles.readonly}>{"只读"}</span>}
				</button>
			))}
		</div>
	);
}

function Empty({ icon, title, description }) {
	return (
		<div className={SharedOverlayStyles.empty}>
			{<span>{icon}</span>}
			{<h3>{title}</h3>}
			{<p>{description}</p>}
		</div>
	);
}

function formatTime(value) {
	return new Intl.DateTimeFormat("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	}).format(new Date(value));
}

export { SharedSettings };
