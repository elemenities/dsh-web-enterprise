import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Enterprise administration workspace for users, roles, and groups. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, IconChecklistOutline14, IconCloseOutline16, IconDataOutline16, IconEditOutline16, IconPlusOutline16, IconRefreshOutline16, IconTrashOutline16, IconUserOutline16, } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './AdminOverlay.module.css';
/** Administration Settings page. Every mutation is re-authorized by the Host. */
export function AdminSettings({ api, selfUsername }) {
    const [tab, setTab] = useState('users');
    const [error, setError] = useState('');
    const users = useLoad(useCallback(async () => {
        const result = await api.users();
        return result.ok ? result.value : fail(result.error);
    }, [api]));
    const roles = useLoad(useCallback(async () => {
        const result = await api.roles();
        return result.ok ? result.value : fail(result.error);
    }, [api]));
    const groups = useLoad(useCallback(async () => {
        const result = await api.allGroups();
        return result.ok ? result.value : fail(result.error);
    }, [api]));
    const permissions = useLoad(useCallback(async () => {
        const result = await api.permissions();
        return result.ok ? result.value : fail(result.error);
    }, [api]));
    const tabs = [
        { id: 'users', label: '用户', icon: _jsx(IconUserOutline16, {}), ...optionalCount(users) },
        { id: 'roles', label: '角色', icon: _jsx(IconChecklistOutline14, {}), ...optionalCount(roles) },
        { id: 'groups', label: '群组', icon: _jsx(IconDataOutline16, {}), ...optionalCount(groups) },
    ];
    return (_jsxs("section", { className: css.root, "aria-label": "\u7BA1\u7406\u540E\u53F0", children: [_jsx("nav", { className: css.tabs, "aria-label": "\u7BA1\u7406\u540E\u53F0\u5BFC\u822A", children: tabs.map(item => (_jsxs("button", { type: "button", className: css.tab, "aria-current": tab === item.id ? 'page' : undefined, onClick: () => { setTab(item.id); setError(''); }, children: [item.icon, _jsx("span", { children: item.label }), item.count !== undefined && _jsx("span", { className: css.count, children: item.count })] }, item.id))) }), error !== '' && (_jsxs("div", { className: css.errorBanner, role: "alert", children: [error, _jsx("button", { type: "button", onClick: () => { setError(''); }, children: "\u5173\u95ED" })] })), _jsxs("div", { className: css.body, children: [tab === 'users' && _jsx(UsersTab, { users: users, roles: roles, api: api, selfUsername: selfUsername, onError: setError }), tab === 'roles' && _jsx(RolesTab, { roles: roles, permissions: permissions, api: api, onError: setError }), tab === 'groups' && _jsx(GroupsTab, { groups: groups, users: users, api: api, onError: setError })] })] }));
}
function UsersTab({ users, roles, api, selfUsername, onError }) {
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState(null);
    const [resetting, setResetting] = useState(null);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const mutate = mutation(users.reload, onError);
    return (_jsxs("section", { className: css.section, children: [_jsx(SectionHead, { title: "\u7528\u6237", description: "\u521B\u5EFA\u8D26\u6237\u3001\u5206\u914D\u89D2\u8272\u5E76\u63A7\u5236\u767B\u5F55\u72B6\u6001\u3002", action: (_jsx(Button, { variant: "primary", size: "sm", icon: _jsx(IconPlusOutline16, {}), onClick: () => { setCreating(value => !value); }, children: "\u6DFB\u52A0\u7528\u6237" })) }), creating && (_jsx(CreateUserForm, { roles: roles, api: api, onDone: async () => { setCreating(false); await users.reload(); }, onError: onError })), editing !== null && (_jsx(EditUserForm, { user: editing, roles: roles, api: api, onDone: async () => { setEditing(null); await users.reload(); }, onError: onError }, editing.userId)), resetting !== null && (_jsx(ResetPasswordForm, { user: resetting, api: api, onDone: () => { setResetting(null); }, onError: onError }, resetting.userId)), _jsx(LoadState, { load: users, reload: users.reload, children: items => (_jsx(Table, { columns: ['用户', '角色', '状态', '创建时间', '操作'], empty: "\u8FD8\u6CA1\u6709\u7528\u6237\u3002", children: items.map((user) => {
                        const self = selfUsername === user.username;
                        return (_jsxs("tr", { children: [_jsx("td", { children: _jsx(PrimaryCell, { title: user.displayName, subtitle: `@${user.username}` }) }), _jsx("td", { children: _jsx("div", { className: css.tags, children: user.roles.map(role => _jsx("span", { className: css.tag, children: role }, role)) }) }), _jsx("td", { children: _jsx(Status, { active: !user.disabled, children: user.disabled ? '已停用' : '正常' }) }), _jsx("td", { className: css.secondary, children: formatDate(user.createdAt) }), _jsx("td", { children: _jsxs("div", { className: css.actions, children: [_jsx(IconAction, { label: `编辑 ${user.username}`, onClick: () => { setEditing(user); setResetting(null); }, children: _jsx(IconEditOutline16, {}) }), _jsx(Button, { size: "sm", variant: "ghost", disabled: self, onClick: () => {
                                                    void mutate(() => api.updateUser(user.userId, { disabled: !user.disabled }));
                                                }, children: user.disabled ? '启用' : '停用' }), _jsx(Button, { size: "sm", variant: "ghost", disabled: self, onClick: () => { setResetting(user); setEditing(null); }, children: "\u91CD\u7F6E\u5BC6\u7801" }), confirmDelete === user.userId
                                                ? (_jsx(Button, { size: "sm", variant: "outline", disabled: self, onClick: () => {
                                                        void mutate(() => api.deleteUser(user.userId))
                                                            .then(() => { setConfirmDelete(null); });
                                                    }, children: "\u786E\u8BA4\u5220\u9664" }))
                                                : (_jsx(IconAction, { label: `删除 ${user.username}`, danger: true, disabled: self, onClick: () => { setConfirmDelete(user.userId); }, children: _jsx(IconTrashOutline16, {}) }))] }) })] }, user.userId));
                    }) })) })] }));
}
function CreateUserForm({ roles, api, onDone, onError }) {
    const [username, setUsername] = useState('');
    const [displayName, setDisplayName] = useState('');
    const [password, setPassword] = useState('');
    const [selected, setSelected] = useState(['member']);
    const [pending, setPending] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        setPending(true);
        const result = await api.createUser(username.trim(), displayName.trim(), password, selected);
        setPending(false);
        if (!result.ok) {
            onError(result.error.message);
            return;
        }
        onError('');
        await onDone();
    };
    return (_jsxs("form", { className: css.editor, onSubmit: (event) => { void submit(event); }, children: [_jsx(FormHeading, { title: "\u6DFB\u52A0\u7528\u6237", description: "\u65B0\u7528\u6237\u9996\u6B21\u767B\u5F55\u540E\u53EF\u4EE5\u5728\u8D26\u6237\u4E0E\u5B89\u5168\u4E2D\u4FEE\u6539\u5BC6\u7801\u3002" }), _jsxs("div", { className: css.formGrid, children: [_jsx(Field, { label: "\u767B\u5F55\u540D", children: _jsx("input", { autoComplete: "off", value: username, onChange: (e) => { setUsername(e.target.value); }, required: true }) }), _jsx(Field, { label: "\u663E\u793A\u540D", children: _jsx("input", { value: displayName, onChange: (e) => { setDisplayName(e.target.value); }, required: true }) }), _jsx(Field, { label: "\u521D\u59CB\u5BC6\u7801", children: _jsx("input", { type: "password", autoComplete: "new-password", minLength: 8, value: password, onChange: (e) => { setPassword(e.target.value); }, required: true }) })] }), _jsx(RoleChecks, { roles: roles, selected: selected, onChange: setSelected }), _jsx("div", { className: css.editorActions, children: _jsx(Button, { variant: "primary", size: "sm", type: "submit", disabled: pending, children: pending ? '正在创建…' : '创建用户' }) })] }));
}
function EditUserForm({ user, roles, api, onDone, onError }) {
    const [displayName, setDisplayName] = useState(user.displayName);
    const [selected, setSelected] = useState([...user.roles]);
    const [pending, setPending] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        setPending(true);
        const result = await api.updateUser(user.userId, { displayName: displayName.trim(), roles: selected });
        setPending(false);
        if (!result.ok) {
            onError(result.error.message);
            return;
        }
        onError('');
        await onDone();
    };
    return (_jsxs("form", { className: css.editor, onSubmit: (event) => { void submit(event); }, children: [_jsx(FormHeading, { title: `编辑 @${user.username}`, description: "\u89D2\u8272\u53D8\u66F4\u4F1A\u5728\u7528\u6237\u4E0B\u4E00\u6B21\u8EAB\u4EFD\u5237\u65B0\u65F6\u751F\u6548\u3002" }), _jsx("div", { className: css.formGrid, children: _jsx(Field, { label: "\u663E\u793A\u540D", children: _jsx("input", { value: displayName, onChange: (e) => { setDisplayName(e.target.value); }, required: true }) }) }), _jsx(RoleChecks, { roles: roles, selected: selected, onChange: setSelected }), _jsx("div", { className: css.editorActions, children: _jsx(Button, { variant: "primary", size: "sm", type: "submit", disabled: pending, children: pending ? '正在保存…' : '保存更改' }) })] }));
}
function ResetPasswordForm({ user, api, onDone, onError }) {
    const [password, setPassword] = useState('');
    const [pending, setPending] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        setPending(true);
        const result = await api.setUserPassword(user.userId, password);
        setPending(false);
        if (!result.ok) {
            onError(result.error.message);
            return;
        }
        onError('');
        onDone();
    };
    return (_jsxs("form", { className: css.editor, onSubmit: (event) => { void submit(event); }, children: [_jsx(FormHeading, { title: `重置 @${user.username} 的密码`, description: "\u4FDD\u5B58\u540E\uFF0C\u8BE5\u7528\u6237\u7684\u6240\u6709\u767B\u5F55\u4F1A\u8BDD\u4F1A\u7ACB\u5373\u5931\u6548\u3002" }), _jsx("div", { className: css.formGrid, children: _jsx(Field, { label: "\u65B0\u5BC6\u7801", children: _jsx("input", { type: "password", autoComplete: "new-password", minLength: 8, value: password, onChange: (e) => { setPassword(e.target.value); }, required: true }) }) }), _jsx("div", { className: css.editorActions, children: _jsx(Button, { variant: "primary", size: "sm", type: "submit", disabled: pending, children: pending ? '正在重置…' : '重置密码' }) })] }));
}
function RolesTab({ roles, permissions, api, onError }) {
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState(null);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const mutate = mutation(roles.reload, onError);
    return (_jsxs("section", { className: css.section, children: [_jsx(SectionHead, { title: "\u89D2\u8272", description: "\u7528\u6743\u9650\u7EC4\u5408\u5B9A\u4E49\u6210\u5458\u5728\u4F01\u4E1A\u7A7A\u95F4\u4E2D\u7684\u64CD\u4F5C\u8303\u56F4\u3002", action: (_jsx(Button, { variant: "primary", size: "sm", icon: _jsx(IconPlusOutline16, {}), onClick: () => { setCreating(value => !value); }, children: "\u65B0\u5EFA\u89D2\u8272" })) }), (creating || editing !== null) && (_jsx(RoleForm, { role: editing, available: permissions, api: api, onDone: async () => { setCreating(false); setEditing(null); await roles.reload(); }, onError: onError })), _jsx(LoadState, { load: roles, reload: roles.reload, children: items => (_jsx(Table, { columns: ['角色', '权限', '类型', '操作'], empty: "\u8FD8\u6CA1\u6709\u89D2\u8272\u3002", children: items.map(role => (_jsxs("tr", { children: [_jsx("td", { children: _jsx(PrimaryCell, { title: role.label, subtitle: role.roleId }) }), _jsx("td", { children: _jsx("div", { className: css.permissionList, children: role.permissions.map(permission => _jsx("code", { children: permission }, permission)) }) }), _jsx("td", { children: _jsx("span", { className: css.tag, children: role.builtIn ? '内置' : '自定义' }) }), _jsx("td", { children: _jsxs("div", { className: css.actions, children: [_jsx(IconAction, { label: `编辑 ${role.label}`, disabled: role.builtIn, onClick: () => { setEditing(role); setCreating(false); }, children: _jsx(IconEditOutline16, {}) }), confirmDelete === role.roleId
                                            ? (_jsx(Button, { size: "sm", variant: "outline", disabled: role.builtIn, onClick: () => {
                                                    void mutate(() => api.deleteRole(role.roleId))
                                                        .then(() => { setConfirmDelete(null); });
                                                }, children: "\u786E\u8BA4\u5220\u9664" }))
                                            : (_jsx(IconAction, { label: `删除 ${role.label}`, danger: true, disabled: role.builtIn, onClick: () => { setConfirmDelete(role.roleId); }, children: _jsx(IconTrashOutline16, {}) }))] }) })] }, role.roleId))) })) })] }));
}
function RoleForm({ role, available, api, onDone, onError }) {
    const [label, setLabel] = useState(role?.label ?? '');
    const [permissions, setPermissions] = useState(role === null ? [] : [...role.permissions]);
    const [pending, setPending] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        setPending(true);
        const result = role === null
            ? await api.createRole(label.trim(), permissions)
            : await api.updateRole(role.roleId, { label: label.trim(), permissions });
        setPending(false);
        if (!result.ok) {
            onError(result.error.message);
            return;
        }
        onError('');
        await onDone();
    };
    return (_jsxs("form", { className: css.editor, onSubmit: (event) => { void submit(event); }, children: [_jsx(FormHeading, { title: role === null ? '新建角色' : `编辑 ${role.label}`, description: "\u6743\u9650\u4F1A\u5B8C\u6574\u66FF\u6362\u4E3A\u5F53\u524D\u9009\u62E9\u3002" }), _jsx("div", { className: css.formGrid, children: _jsx(Field, { label: "\u89D2\u8272\u540D\u79F0", children: _jsx("input", { value: label, onChange: (e) => { setLabel(e.target.value); }, required: true }) }) }), available.status === 'ready'
                ? (_jsx("div", { className: css.checkGrid, "aria-label": "\u6743\u9650", children: available.items.filter(permission => permission !== 'admin.access').map(permission => (_jsx(Check, { label: permission, checked: permissions.includes(permission), onChange: (checked) => {
                            setPermissions(checked
                                ? [...permissions, permission]
                                : permissions.filter(item => item !== permission));
                        } }, permission))) }))
                : _jsx("p", { className: css.secondary, children: available.status === 'error' ? available.message : '权限正在加载…' }), _jsx("div", { className: css.editorActions, children: _jsx(Button, { variant: "primary", size: "sm", type: "submit", disabled: pending, children: pending ? '正在保存…' : role === null ? '创建角色' : '保存更改' }) })] }));
}
function GroupsTab({ groups, users, api, onError }) {
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState(null);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const mutate = mutation(groups.reload, onError);
    const names = useMemo(() => new Map(users.status === 'ready' ? users.items.map(user => [String(user.userId), user.username]) : []), [users]);
    return (_jsxs("section", { className: css.section, children: [_jsx(SectionHead, { title: "\u7FA4\u7EC4", description: "\u6309\u56E2\u961F\u6216\u9879\u76EE\u7EC4\u7EC7\u6210\u5458\uFF0C\u5E76\u4F5C\u4E3A\u4F1A\u8BDD\u5171\u4EAB\u8303\u56F4\u3002", action: (_jsx(Button, { variant: "primary", size: "sm", icon: _jsx(IconPlusOutline16, {}), onClick: () => { setCreating(value => !value); setEditing(null); }, children: "\u521B\u5EFA\u7FA4\u7EC4" })) }), (creating || editing !== null) && (_jsx(GroupForm, { group: editing, api: api, onDone: async () => { setCreating(false); setEditing(null); await groups.reload(); }, onError: onError })), _jsx(LoadState, { load: groups, reload: groups.reload, children: items => (_jsx(Table, { columns: ['群组', '成员', '添加成员', '操作'], empty: "\u8FD8\u6CA1\u6709\u7FA4\u7EC4\u3002", children: items.map(group => (_jsx(GroupRow, { group: group, names: names, api: api, mutate: mutate, editing: () => { setEditing(group); setCreating(false); }, confirmDelete: confirmDelete, setConfirmDelete: setConfirmDelete }, group.groupId))) })) })] }));
}
function GroupForm({ group, api, onDone, onError }) {
    const [name, setName] = useState(group?.name ?? '');
    const [pending, setPending] = useState(false);
    const submit = async (event) => {
        event.preventDefault();
        setPending(true);
        const result = group === null
            ? await api.createGroup(name.trim())
            : await api.renameGroup(group.groupId, name.trim());
        setPending(false);
        if (!result.ok) {
            onError(result.error.message);
            return;
        }
        onError('');
        await onDone();
    };
    return (_jsxs("form", { className: css.editor, onSubmit: (event) => { void submit(event); }, children: [_jsx(FormHeading, { title: group === null ? '创建群组' : `重命名 ${group.name}`, description: "\u7FA4\u7EC4\u540D\u79F0\u4F1A\u663E\u793A\u5728\u5171\u4EAB\u4F1A\u8BDD\u7684\u8BBF\u95EE\u8303\u56F4\u4E2D\u3002" }), _jsx("div", { className: css.formGrid, children: _jsx(Field, { label: "\u7FA4\u7EC4\u540D\u79F0", children: _jsx("input", { value: name, onChange: (e) => { setName(e.target.value); }, required: true }) }) }), _jsx("div", { className: css.editorActions, children: _jsx(Button, { variant: "primary", size: "sm", type: "submit", disabled: pending, children: pending ? '正在保存…' : group === null ? '创建群组' : '保存名称' }) })] }));
}
function GroupRow({ group, names, api, mutate, editing, confirmDelete, setConfirmDelete }) {
    const [invite, setInvite] = useState('');
    const add = async (event) => {
        event.preventDefault();
        if (invite.trim() === '')
            return;
        const username = invite.trim();
        setInvite('');
        await mutate(() => api.addMember(group.groupId, username));
    };
    return (_jsxs("tr", { children: [_jsx("td", { children: _jsx(PrimaryCell, { title: group.name, subtitle: `${group.memberIds.length} 位成员` }) }), _jsx("td", { children: _jsx("div", { className: css.members, children: group.memberIds.map((id) => {
                        const username = names.get(String(id)) ?? String(id);
                        const owner = id === group.ownerId;
                        return (_jsxs("span", { className: css.member, children: ["@", username, owner && _jsx("small", { children: "\u6240\u6709\u8005" }), !owner && (_jsx("button", { type: "button", "aria-label": `移除 ${username}`, onClick: () => { void mutate(() => api.removeMember(group.groupId, username)); }, children: _jsx(IconCloseOutline16, {}) }))] }, id));
                    }) }) }), _jsx("td", { children: _jsxs("form", { className: css.invite, onSubmit: (event) => { void add(event); }, children: [_jsx("input", { "aria-label": `添加成员到 ${group.name}`, placeholder: "\u8F93\u5165\u7528\u6237\u540D", value: invite, onChange: (e) => { setInvite(e.target.value); } }), _jsx(Button, { type: "submit", size: "sm", variant: "outline", children: "\u6DFB\u52A0" })] }) }), _jsx("td", { children: _jsxs("div", { className: css.actions, children: [_jsx(IconAction, { label: `重命名 ${group.name}`, onClick: editing, children: _jsx(IconEditOutline16, {}) }), confirmDelete === group.groupId
                            ? (_jsx(Button, { size: "sm", variant: "outline", onClick: () => {
                                    void mutate(() => api.deleteGroup(group.groupId))
                                        .then(() => { setConfirmDelete(null); });
                                }, children: "\u786E\u8BA4\u5220\u9664" }))
                            : (_jsx(IconAction, { label: `删除 ${group.name}`, danger: true, onClick: () => { setConfirmDelete(group.groupId); }, children: _jsx(IconTrashOutline16, {}) }))] }) })] }));
}
function RoleChecks({ roles, selected, onChange }) {
    if (roles.status !== 'ready')
        return _jsx("p", { className: css.secondary, children: "\u89D2\u8272\u6B63\u5728\u52A0\u8F7D\u2026" });
    return (_jsx("div", { className: css.checkGrid, "aria-label": "\u89D2\u8272", children: roles.items.filter(role => role.roleId !== 'admin').map(role => (_jsx(Check, { label: role.label, hint: role.roleId, checked: selected.includes(role.roleId), onChange: (checked) => {
                onChange(checked ? [...selected, role.roleId] : selected.filter(id => id !== role.roleId));
            } }, role.roleId))) }));
}
function Check({ label, hint, checked, onChange }) {
    return (_jsxs("label", { className: css.check, children: [_jsx("input", { type: "checkbox", checked: checked, onChange: (e) => { onChange(e.target.checked); } }), _jsxs("span", { children: [_jsx("strong", { children: label }), hint !== undefined && _jsx("small", { children: hint })] })] }));
}
function SectionHead({ title, description, action }) {
    return _jsxs("div", { className: css.sectionHead, children: [_jsxs("div", { children: [_jsx("h3", { children: title }), _jsx("p", { children: description })] }), action] });
}
function FormHeading({ title, description }) {
    return _jsxs("div", { className: css.formHeading, children: [_jsx("h4", { children: title }), _jsx("p", { children: description })] });
}
function Field({ label, children }) {
    return _jsxs("label", { className: css.field, children: [_jsx("span", { children: label }), children] });
}
function PrimaryCell({ title, subtitle }) {
    return _jsxs("div", { className: css.primaryCell, children: [_jsx("strong", { children: title }), _jsx("span", { children: subtitle })] });
}
function Status({ active, children }) {
    return _jsxs("span", { className: css.status, "data-active": active, children: [_jsx("i", {}), children] });
}
function IconAction({ label, danger = false, disabled = false, onClick, children }) {
    return (_jsx("button", { type: "button", className: css.iconAction, "data-danger": danger, disabled: disabled, "aria-label": label, title: label, onClick: onClick, children: children }));
}
function Table({ columns, empty, children }) {
    const hasRows = Array.isArray(children) ? children.length > 0 : children !== null && children !== undefined;
    return (_jsx("div", { className: css.tableWrap, children: _jsxs("table", { className: css.table, children: [_jsx("thead", { children: _jsx("tr", { children: columns.map(column => _jsx("th", { children: column }, column)) }) }), _jsx("tbody", { children: hasRows ? children : _jsx("tr", { children: _jsx("td", { colSpan: columns.length, className: css.empty, children: empty }) }) })] }) }));
}
function LoadState({ load, reload, children }) {
    if (load.status === 'loading')
        return _jsx("div", { className: css.loading, children: "\u6B63\u5728\u52A0\u8F7D\u2026" });
    if (load.status === 'error') {
        return (_jsxs("div", { className: css.loadError, children: [_jsx("span", { children: load.message }), _jsx(Button, { size: "sm", variant: "outline", icon: _jsx(IconRefreshOutline16, {}), onClick: () => { void reload(); }, children: "\u91CD\u8BD5" })] }));
    }
    return children(load.items);
}
function useLoad(query) {
    const [load, setLoad] = useState({ status: 'loading' });
    const run = useCallback(async () => {
        try {
            setLoad({ status: 'ready', items: await query() });
        }
        catch (error) {
            setLoad({ status: 'error', message: error instanceof Error ? error.message : String(error) });
        }
    }, [query]);
    useEffect(() => { void run(); }, [run]);
    return { ...load, reload: run };
}
function mutation(reload, onError) {
    return async (run) => {
        const result = await run();
        if (!result.ok) {
            onError(result.error?.message ?? '操作失败。');
            return;
        }
        onError('');
        await reload();
    };
}
function optionalCount(load) {
    return load.status === 'ready' ? { count: load.items.length } : {};
}
function fail(error) { throw new Error(error.message); }
function formatDate(value) {
    return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(value));
}
//# sourceMappingURL=AdminOverlay.js.map