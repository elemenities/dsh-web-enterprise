import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Account-security controls for every authenticated user. */
import { useState } from 'react';
import { Button, IconCheckOutline16 } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './AccountOverlay.module.css';
/** Manage the acting user's password and current login session; password changes revoke every session. */
export function AccountSettings({ api, signOut, redirectToLogin }) {
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [changed, setChanged] = useState(false);
    const [signingOut, setSigningOut] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        if (next !== confirm) {
            setError('两次输入的新密码不一致。');
            return;
        }
        setPending(true);
        setError('');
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
    return (_jsxs("section", { className: css.root, "aria-labelledby": "enterprise-account-title", children: [_jsxs("header", { className: css.header, children: [_jsx("h2", { id: "enterprise-account-title", children: "\u8D26\u6237\u4E0E\u5B89\u5168" }), _jsx("p", { children: "\u7BA1\u7406\u5BC6\u7801\u548C\u5F53\u524D\u767B\u5F55\u72B6\u6001" })] }), changed
                ? (_jsxs("div", { className: css.success, children: [_jsx("span", { className: css.successIcon, children: _jsx(IconCheckOutline16, {}) }), _jsxs("div", { children: [_jsx("h3", { children: "\u5BC6\u7801\u5DF2\u66F4\u65B0" }), _jsx("p", { children: "\u4E3A\u4FDD\u62A4\u8D26\u6237\uFF0C\u6240\u6709\u767B\u5F55\u4F1A\u8BDD\u90FD\u5DF2\u9000\u51FA\u3002\u8BF7\u4F7F\u7528\u65B0\u5BC6\u7801\u91CD\u65B0\u767B\u5F55\u3002" })] }), _jsx(Button, { variant: "primary", onClick: redirectToLogin, children: "\u91CD\u65B0\u767B\u5F55" })] }))
                : (_jsxs("div", { className: css.controls, children: [_jsxs("form", { className: css.form, onSubmit: (event) => { void submit(event); }, children: [_jsxs("label", { children: ["\u5F53\u524D\u5BC6\u7801", _jsx("input", { type: "password", autoComplete: "current-password", value: current, onChange: (e) => { setCurrent(e.target.value); }, required: true })] }), _jsxs("label", { children: ["\u65B0\u5BC6\u7801", _jsx("input", { type: "password", autoComplete: "new-password", minLength: 8, value: next, onChange: (e) => { setNext(e.target.value); }, required: true }), _jsx("small", { children: "\u81F3\u5C11 8 \u4F4D\u5B57\u7B26" })] }), _jsxs("label", { children: ["\u786E\u8BA4\u65B0\u5BC6\u7801", _jsx("input", { type: "password", autoComplete: "new-password", minLength: 8, value: confirm, onChange: (e) => { setConfirm(e.target.value); }, required: true })] }), error !== '' && _jsx("p", { className: css.error, role: "alert", children: error }), _jsx("div", { className: css.actions, children: _jsx(Button, { variant: "primary", type: "submit", disabled: pending, children: pending ? '正在更新…' : '更新密码' }) })] }), _jsxs("div", { className: css.signOut, children: [_jsxs("div", { children: [_jsx("h3", { children: "\u9000\u51FA\u767B\u5F55" }), _jsx("p", { children: "\u9000\u51FA\u5F53\u524D\u8BBE\u5907\u4E0A\u7684\u767B\u5F55\u72B6\u6001\u3002" })] }), _jsx(Button, { variant: "outline", className: css.signOutButton, disabled: signingOut, onClick: () => { void leave(); }, children: signingOut ? '正在退出…' : '退出登录' })] })] }))] }));
}
//# sourceMappingURL=AccountOverlay.js.map