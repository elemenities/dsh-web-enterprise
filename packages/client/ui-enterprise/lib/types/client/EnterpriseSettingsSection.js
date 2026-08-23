import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Enterprise account, sharing, and administration controls inside Settings. */
import { useEffect, useState } from 'react';
import { IconChecklistOutline14, IconLinkOutline16, IconUserOutline16, } from '@deepseek-ai/dsh-client-ui-primitives';
import { AccountSettings } from "./AccountOverlay.js";
import { AdminSettings } from "./AdminOverlay.js";
import { SharedSettings } from "./SharedOverlay.js";
import { identityCan } from "./identity.js";
import css from './EnterpriseSettingsSection.module.css';
/** One Settings page that owns every enterprise control. */
export function EnterpriseSettingsSection({ api, close, loadIdentity, openSession, redirectToLogin, signOut, useIdentity, }) {
    const identity = useIdentity(value => value);
    const isAdmin = identityCan(identity, 'admin.access');
    const [tab, setTab] = useState('account');
    useEffect(() => { void loadIdentity(); }, [loadIdentity]);
    useEffect(() => {
        if (!isAdmin && tab === 'admin')
            setTab('account');
    }, [isAdmin, tab]);
    const principal = identity.principal;
    const name = principal?.displayName || principal?.username || '正在加载';
    const username = principal?.username ?? '';
    const tabs = [
        { id: 'account', label: '当前账户', icon: _jsx(IconUserOutline16, {}) },
        { id: 'shared', label: '群组会话', icon: _jsx(IconLinkOutline16, {}) },
        ...(isAdmin ? [{ id: 'admin', label: '管理后台', icon: _jsx(IconChecklistOutline14, {}) }] : []),
    ];
    return (_jsxs("section", { className: css.root, children: [_jsxs("header", { className: css.identity, children: [_jsx("span", { className: css.avatar, children: initialOf(name) }), _jsxs("span", { className: css.account, children: [_jsx("strong", { children: name }), _jsx("small", { children: username === '' ? '' : `@${username}` })] }), _jsx("span", { className: css.role, children: isAdmin ? '管理员' : '成员' })] }), _jsx("nav", { className: css.tabs, "aria-label": "\u4F01\u4E1A\u7BA1\u7406\u5BFC\u822A", children: tabs.map(item => (_jsxs("button", { type: "button", "aria-current": tab === item.id ? 'page' : undefined, onClick: () => { setTab(item.id); }, children: [item.icon, _jsx("span", { children: item.label })] }, item.id))) }), _jsxs("div", { className: css.content, children: [tab === 'account' && _jsx(AccountSettings, { api: api, signOut: signOut, redirectToLogin: redirectToLogin }), tab === 'shared' && _jsx(SharedSettings, { api: api, openSession: openSession, onOpenSession: close }), tab === 'admin' && isAdmin && _jsx(AdminSettings, { api: api, selfUsername: username })] })] }));
}
function initialOf(name) {
    const first = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), part => part.segment)[0];
    return (first ?? '?').toUpperCase();
}
//# sourceMappingURL=EnterpriseSettingsSection.js.map