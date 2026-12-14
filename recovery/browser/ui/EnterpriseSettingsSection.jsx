import { mountStyle } from "./style.js";
import EnterpriseSettingsSectionSheet from "./EnterpriseSettingsSection.css";
import { identityCan } from "./identity.js";
import * as React from "react";
import { retryButton } from "./UserBadge.jsx";
import { AccountSettings } from "./AccountOverlay.jsx";
import * as UI from "@deepseek-ai/dsh-client-ui-primitives";
import { AdminSettings } from "./AdminOverlay.jsx";
import { SharedSettings } from "./SharedOverlay.jsx";

const EnterpriseSettingsSectionStyles = mountStyle("EnterpriseSettingsSection", EnterpriseSettingsSectionSheet, {
	role: "zqLHca_role",
	content: "zqLHca_content",
	identity: "zqLHca_identity",
	tabs: "zqLHca_tabs",
	account: "zqLHca_account",
	avatar: "zqLHca_avatar",
	root: "zqLHca_root",
});

/** Enterprise account, sharing, and administration controls inside Settings. */
/** One Settings page that owns every enterprise control. */
function EnterpriseSettingsSection({
	api,
	close,
	loadIdentity,
	retryIdentity,
	openSession,
	redirectToLogin,
	signOut,
	useIdentity,
}) {
	const identity = useIdentity((value) => value);
	const isAdmin = identityCan(identity, "admin.access");
	const [tab, setTab] = React.useState("account");
	React.useEffect(() => {
		loadIdentity();
	}, [loadIdentity]);
	React.useEffect(() => {
		if (!isAdmin && tab === "admin") setTab("account");
	}, [isAdmin, tab]);
	if (identity.status === "unavailable") return retryButton(retryIdentity);
	if (identity.status === "password-changed")
		return <AccountSettings changed={true} redirectToLogin={redirectToLogin} />;
	if (identity.status !== "authenticated") return null;
	const { username, displayName } = identity.principal;
	const name = displayName || username;
	const tabs = [
		{
			id: "account",
			label: "当前账户",
			icon: <UI.IconUserOutlineRegular />,
		},
		{
			id: "shared",
			label: "群组会话",
			icon: <UI.IconLinkOutlineRegular />,
		},
		...(isAdmin
			? [
					{
						id: "admin",
						label: "管理后台",
						icon: <UI.IconChecklistOutlineRegular />,
					},
				]
			: []),
	];
	return (
		<section className={EnterpriseSettingsSectionStyles.root}>
			{
				<header className={EnterpriseSettingsSectionStyles.identity}>
					{<span className={EnterpriseSettingsSectionStyles.avatar}>{initialOf(name)}</span>}
					{
						<span className={EnterpriseSettingsSectionStyles.account}>
							{<strong>{name}</strong>}
							{<small>{username === "" ? "" : `@${username}`}</small>}
						</span>
					}
					{<span className={EnterpriseSettingsSectionStyles.role}>{isAdmin ? "管理员" : "成员"}</span>}
				</header>
			}
			{
				<nav className={EnterpriseSettingsSectionStyles.tabs} aria-label={"企业管理导航"}>
					{tabs.map((item) => (
						<button
							key={item.id}
							type={"button"}
							aria-current={tab === item.id ? "page" : undefined}
							onClick={() => {
								setTab(item.id);
							}}
						>
							{item.icon}
							{<span>{item.label}</span>}
						</button>
					))}
				</nav>
			}
			{
				<div className={EnterpriseSettingsSectionStyles.content}>
					{tab === "account" && (
						<AccountSettings api={api} signOut={signOut} redirectToLogin={redirectToLogin} />
					)}
					{tab === "shared" && (
						<SharedSettings api={api} openSession={openSession} onOpenSession={close} />
					)}
					{tab === "admin" && isAdmin && <AdminSettings api={api} selfUsername={username} />}
				</div>
			}
		</section>
	);
}

function initialOf(name) {
	return (
		Array.from(
			new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name),
			(part) => part.segment,
		)[0] ?? "?"
	).toUpperCase();
}

export { EnterpriseSettingsSection };
