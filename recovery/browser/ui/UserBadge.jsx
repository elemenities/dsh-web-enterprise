import { mountStyle } from "./style.js";
import UserBadgeSheet from "./UserBadge.css";
import { identityCan } from "./identity.js";

const UserBadgeStyles = mountStyle("UserBadge", UserBadgeSheet, {
	role: "VOqZ6G_role",
	pill: "VOqZ6G_pill",
	name: "VOqZ6G_name",
	identity: "VOqZ6G_identity",
	username: "VOqZ6G_username",
	rail: "VOqZ6G_rail",
	avatar: "VOqZ6G_avatar",
});

function retryButton(retryIdentity) {
	return (
		<button type={"button"} onClick={retryIdentity}>
			{"无法确认登录状态，点击重试"}
		</button>
	);
}

function UserBadge({ wide, useIdentity, retryIdentity, redirectToLogin }) {
	const identity = useIdentity((value) => value);
	if (identity.status === "unavailable") return retryButton(retryIdentity);
	if (identity.status === "password-changed")
		return (
			<button type={"button"} onClick={redirectToLogin}>
				{"重新登录"}
			</button>
		);
	if (!identity.principal) return <span>{"正在加载"}</span>;
	const { username, displayName } = identity.principal;
	const name = displayName || username;
	const isAdmin = identityCan(identity, "admin.access");
	return (
		<div
			className={`${UserBadgeStyles.pill}${wide ? "" : ` ${UserBadgeStyles.rail}`}`}
			title={name}
			aria-label={wide ? `${name} ${isAdmin ? "管理员" : "成员"}` : name}
		>
			{<span className={UserBadgeStyles.avatar}>{badgeInitial(name)}</span>}
			{
				<span className={UserBadgeStyles.identity}>
					{<span className={UserBadgeStyles.name}>{name}</span>}
					{<span className={UserBadgeStyles.username}>{username}</span>}
				</span>
			}
			{wide && <span className={UserBadgeStyles.role}>{isAdmin ? "管理员" : "成员"}</span>}
		</div>
	);
}

/** First grapheme uppercased for the avatar. */
function badgeInitial(name) {
	return (
		Array.from(
			new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name),
			(part) => part.segment,
		)[0] ?? "?"
	).toUpperCase();
}

export { retryButton, UserBadge };
