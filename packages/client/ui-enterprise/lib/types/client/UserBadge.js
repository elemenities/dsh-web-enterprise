import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Sidebar identity summary. */
import { useEffect } from 'react';
import { identityCan } from "./identity.js";
import css from './UserBadge.module.css';
/** Signed-in identity summary; account controls live in Settings. */
export function UserBadge({ wide, useIdentity, loadIdentity }) {
    const identity = useIdentity(value => value);
    useEffect(() => { void loadIdentity(); }, [loadIdentity]);
    const name = identity.principal?.displayName || identity.principal?.username || '正在加载';
    const username = identity.principal?.username ?? '';
    const isAdmin = identityCan(identity, 'admin.access');
    return (_jsxs("div", { className: `${css.pill}${wide ? '' : ` ${css.rail}`}`, title: name, "aria-label": wide ? `${name} ${isAdmin ? '管理员' : '成员'}` : name, children: [_jsx("span", { className: css.avatar, children: initialOf(name) }), _jsxs("span", { className: css.identity, children: [_jsx("span", { className: css.name, children: name }), _jsx("span", { className: css.username, children: username })] }), wide && _jsx("span", { className: css.role, children: isAdmin ? '管理员' : '成员' })] }));
}
/** First grapheme uppercased for the avatar. */
function initialOf(name) {
    const first = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), part => part.segment)[0];
    return (first ?? '?').toUpperCase();
}
//# sourceMappingURL=UserBadge.js.map