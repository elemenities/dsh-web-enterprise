import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Read-only library of group-shared Sessions visible to the current identity. */
import { useCallback, useEffect, useState } from 'react';
import { Button, IconLinkOutline16, IconRefreshOutline16 } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './SharedOverlay.module.css';
/** Group-shared Session library. Group assignment is immutable and has no sharing controls. */
export function SharedSettings({ api, openSession, onOpenSession }) {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const reload = useCallback(async () => {
        setLoading(true);
        const library = await api.sharedSessions();
        setLoading(false);
        if (!library.ok) {
            setError(library.error.message);
            return;
        }
        setRows(library.value);
        setError('');
    }, [api]);
    useEffect(() => { void reload(); }, [reload]);
    const selectSession = (sessionId) => {
        openSession(sessionId);
        onOpenSession();
    };
    return (_jsxs("section", { className: css.root, "aria-labelledby": "enterprise-shared-title", children: [_jsxs("header", { className: css.header, children: [_jsxs("div", { children: [_jsx("h2", { id: "enterprise-shared-title", children: "\u7FA4\u7EC4\u4F1A\u8BDD" }), _jsx("p", { children: "\u5F53\u524D\u8D26\u53F7\u53EF\u89C1\u7684\u7FA4\u7EC4\u5386\u53F2" })] }), _jsx(Button, { size: "sm", variant: "ghost", icon: _jsx(IconRefreshOutline16, {}), onClick: () => { void reload(); }, children: "\u5237\u65B0" })] }), error !== '' && (_jsxs("div", { className: css.error, role: "alert", children: [error, _jsx(Button, { size: "sm", variant: "ghost", onClick: () => { void reload(); }, children: "\u91CD\u8BD5" })] })), _jsx("div", { className: css.body, children: loading
                    ? _jsx("div", { className: css.state, children: "\u6B63\u5728\u52A0\u8F7D\u7FA4\u7EC4\u4F1A\u8BDD\u2026" })
                    : _jsx(Library, { rows: rows, openSession: selectSession }) }), _jsx("footer", { className: css.footer, children: _jsx("span", { children: "\u53EA\u6709\u4F1A\u8BDD\u521B\u5EFA\u8005\u53EF\u4EE5\u7EE7\u7EED\u53D1\u9001\u6D88\u606F" }) })] }));
}
function Library({ rows, openSession }) {
    if (rows.length === 0) {
        return _jsx(Empty, { icon: _jsx(IconLinkOutline16, {}), title: "\u6682\u65E0\u7FA4\u7EC4\u4F1A\u8BDD", description: "\u7FA4\u7EC4\u6210\u5458\u521B\u5EFA\u7684\u4F1A\u8BDD\u4F1A\u6309\u7FA4\u7EC4\u663E\u793A\u5728\u8FD9\u91CC\u3002" });
    }
    return _jsx("div", { className: css.list, children: rows.map(row => (_jsxs("button", { type: "button", className: css.sessionRow, onClick: () => { openSession(row.sessionId); }, children: [_jsx("span", { className: css.sessionIcon, children: _jsx(IconLinkOutline16, {}) }), _jsxs("span", { className: css.sessionInfo, children: [_jsx("strong", { children: row.title || '未命名会话' }), _jsxs("small", { children: [row.ownerName, " \u00B7 ", formatTime(row.updatedAt)] })] }), _jsx("span", { className: css.group, children: row.groupName }), _jsx("span", { className: css.readonly, children: "\u53EA\u8BFB" })] }, row.sessionId))) });
}
function Empty({ icon, title, description }) {
    return _jsxs("div", { className: css.empty, children: [_jsx("span", { children: icon }), _jsx("h3", { children: title }), _jsx("p", { children: description })] });
}
function formatTime(value) {
    return new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    }).format(new Date(value));
}
//# sourceMappingURL=SharedOverlay.js.map