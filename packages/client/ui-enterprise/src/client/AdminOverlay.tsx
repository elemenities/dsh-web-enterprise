/** Enterprise administration workspace for users, roles, and groups. */

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, IconChecklistOutline14, IconCloseOutline16, IconDataOutline16,
  IconEditOutline16, IconPlusOutline16, IconRefreshOutline16, IconTrashOutline16,
  IconUserOutline16,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { AdminUserView, EnterpriseApi, GroupView, RoleView } from './api.ts'
import css from './AdminOverlay.module.css'

type RemoteError = { code: string; message: string }
type Tab = 'users' | 'roles' | 'groups'
type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: T[] }
type Loaded<T> = Load<T> & { reload: () => Promise<void> }

/** Administration Settings page. Every mutation is re-authorized by the Host. */
export function AdminSettings({ api, selfUsername }: { api: EnterpriseApi; selfUsername: string }): ReactNode {
  const [tab, setTab] = useState<Tab>('users')
  const [error, setError] = useState('')

  const users = useLoad(useCallback(async () => {
    const result = await api.users()
    return result.ok ? result.value : fail(result.error)
  }, [api]))
  const roles = useLoad(useCallback(async () => {
    const result = await api.roles()
    return result.ok ? result.value : fail(result.error)
  }, [api]))
  const groups = useLoad(useCallback(async () => {
    const result = await api.allGroups()
    return result.ok ? result.value : fail(result.error)
  }, [api]))
  const permissions = useLoad(useCallback(async () => {
    const result = await api.permissions()
    return result.ok ? result.value : fail(result.error)
  }, [api]))

  const tabs: Array<{ id: Tab; label: string; icon: ReactNode; count?: number }> = [
    { id: 'users', label: '用户', icon: <IconUserOutline16 />, ...optionalCount(users) },
    { id: 'roles', label: '角色', icon: <IconChecklistOutline14 />, ...optionalCount(roles) },
    { id: 'groups', label: '群组', icon: <IconDataOutline16 />, ...optionalCount(groups) },
  ]

  return (
    <section className={css.root} aria-label="管理后台">
      <nav className={css.tabs} aria-label="管理后台导航">
        {tabs.map(item => (
          <button
            key={item.id}
            type="button"
            className={css.tab}
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => { setTab(item.id); setError('') }}
          >
            {item.icon}<span>{item.label}</span>
            {item.count !== undefined && <span className={css.count}>{item.count}</span>}
          </button>
        ))}
      </nav>
      {error !== '' && (
        <div className={css.errorBanner} role="alert">
          {error}
          <button type="button" onClick={() => { setError('') }}>关闭</button>
        </div>
      )}
      <div className={css.body}>
        {tab === 'users' && <UsersTab users={users} roles={roles} api={api} selfUsername={selfUsername} onError={setError} />}
        {tab === 'roles' && <RolesTab roles={roles} permissions={permissions} api={api} onError={setError} />}
        {tab === 'groups' && <GroupsTab groups={groups} users={users} api={api} onError={setError} />}
      </div>
    </section>
  )
}

function UsersTab({ users, roles, api, selfUsername, onError }: {
  users: Loaded<AdminUserView>
  roles: Loaded<RoleView>
  api: EnterpriseApi
  selfUsername: string
  onError: (message: string) => void
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AdminUserView | null>(null)
  const [resetting, setResetting] = useState<AdminUserView | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const mutate = mutation(users.reload, onError)

  return (
    <section className={css.section}>
      <SectionHead
        title="用户"
        description="创建账户、分配角色并控制登录状态。"
        action={(
          <Button
            variant="primary"
            size="sm"
            icon={<IconPlusOutline16 />}
            onClick={() => { setCreating(value => !value) }}
          >
            添加用户
          </Button>
        )}
      />
      {creating && (
        <CreateUserForm
          roles={roles}
          api={api}
          onDone={async () => { setCreating(false); await users.reload() }}
          onError={onError}
        />
      )}
      {editing !== null && (
        <EditUserForm
          key={editing.userId}
          user={editing}
          roles={roles}
          api={api}
          onDone={async () => { setEditing(null); await users.reload() }}
          onError={onError}
        />
      )}
      {resetting !== null && (
        <ResetPasswordForm
          key={resetting.userId}
          user={resetting}
          api={api}
          onDone={() => { setResetting(null) }}
          onError={onError}
        />
      )}
      <LoadState load={users} reload={users.reload}>{items => (
        <Table columns={['用户', '角色', '状态', '创建时间', '操作']} empty="还没有用户。">
          {items.map((user) => {
            const self = selfUsername === user.username
            return (
              <tr key={user.userId}>
                <td><PrimaryCell title={user.displayName} subtitle={`@${user.username}`} /></td>
                <td>
                  <div className={css.tags}>
                    {user.roles.map(role => <span className={css.tag} key={role}>{role}</span>)}
                  </div>
                </td>
                <td><Status active={!user.disabled}>{user.disabled ? '已停用' : '正常'}</Status></td>
                <td className={css.secondary}>{formatDate(user.createdAt)}</td>
                <td>
                  <div className={css.actions}>
                    <IconAction
                      label={`编辑 ${user.username}`}
                      onClick={() => { setEditing(user); setResetting(null) }}
                    >
                      <IconEditOutline16 />
                    </IconAction>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={self}
                      onClick={() => {
                        void mutate(() => api.updateUser(user.userId, { disabled: !user.disabled }))
                      }}
                    >
                      {user.disabled ? '启用' : '停用'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={self}
                      onClick={() => { setResetting(user); setEditing(null) }}
                    >
                      重置密码
                    </Button>
                    {confirmDelete === user.userId
                      ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={self}
                          onClick={() => {
                            void mutate(() => api.deleteUser(user.userId))
                              .then(() => { setConfirmDelete(null) })
                          }}
                        >
                          确认删除
                        </Button>
                      )
                      : (
                        <IconAction
                          label={`删除 ${user.username}`}
                          danger
                          disabled={self}
                          onClick={() => { setConfirmDelete(user.userId) }}
                        >
                          <IconTrashOutline16 />
                        </IconAction>
                      )}
                  </div>
                </td>
              </tr>
            )
          })}
        </Table>
      )}</LoadState>
    </section>
  )
}

function CreateUserForm({ roles, api, onDone, onError }: {
  roles: Loaded<RoleView>
  api: EnterpriseApi
  onDone: () => Promise<void>
  onError: (message: string) => void
}): ReactNode {
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [selected, setSelected] = useState<string[]>(['member'])
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setPending(true)
    const result = await api.createUser(username.trim(), displayName.trim(), password, selected)
    setPending(false)
    if (!result.ok) { onError(result.error.message); return }
    onError(''); await onDone()
  }
  return (
    <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
      <FormHeading title="添加用户" description="新用户首次登录后可以在账户与安全中修改密码。" />
      <div className={css.formGrid}>
        <Field label="登录名">
          <input autoComplete="off" value={username} onChange={(e) => { setUsername(e.target.value) }} required />
        </Field>
        <Field label="显示名">
          <input value={displayName} onChange={(e) => { setDisplayName(e.target.value) }} required />
        </Field>
        <Field label="初始密码">
          <input
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(e) => { setPassword(e.target.value) }}
            required
          />
        </Field>
      </div>
      <RoleChecks roles={roles} selected={selected} onChange={setSelected} />
      <div className={css.editorActions}>
        <Button variant="primary" size="sm" type="submit" disabled={pending}>
          {pending ? '正在创建…' : '创建用户'}
        </Button>
      </div>
    </form>
  )
}

function EditUserForm({ user, roles, api, onDone, onError }: {
  user: AdminUserView
  roles: Loaded<RoleView>
  api: EnterpriseApi
  onDone: () => Promise<void>
  onError: (message: string) => void
}): ReactNode {
  const [displayName, setDisplayName] = useState(user.displayName)
  const [selected, setSelected] = useState<string[]>([...user.roles])
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setPending(true)
    const result = await api.updateUser(user.userId, { displayName: displayName.trim(), roles: selected })
    setPending(false)
    if (!result.ok) { onError(result.error.message); return }
    onError(''); await onDone()
  }
  return (
    <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
      <FormHeading title={`编辑 @${user.username}`} description="角色变更会在用户下一次身份刷新时生效。" />
      <div className={css.formGrid}>
        <Field label="显示名">
          <input value={displayName} onChange={(e) => { setDisplayName(e.target.value) }} required />
        </Field>
      </div>
      <RoleChecks roles={roles} selected={selected} onChange={setSelected} />
      <div className={css.editorActions}>
        <Button variant="primary" size="sm" type="submit" disabled={pending}>
          {pending ? '正在保存…' : '保存更改'}
        </Button>
      </div>
    </form>
  )
}

function ResetPasswordForm({ user, api, onDone, onError }: {
  user: AdminUserView
  api: EnterpriseApi
  onDone: () => void
  onError: (message: string) => void
}): ReactNode {
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setPending(true)
    const result = await api.setUserPassword(user.userId, password)
    setPending(false)
    if (!result.ok) { onError(result.error.message); return }
    onError(''); onDone()
  }
  return (
    <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
      <FormHeading title={`重置 @${user.username} 的密码`} description="保存后，该用户的所有登录会话会立即失效。" />
      <div className={css.formGrid}>
        <Field label="新密码">
          <input
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(e) => { setPassword(e.target.value) }}
            required
          />
        </Field>
      </div>
      <div className={css.editorActions}>
        <Button variant="primary" size="sm" type="submit" disabled={pending}>
          {pending ? '正在重置…' : '重置密码'}
        </Button>
      </div>
    </form>
  )
}

function RolesTab({ roles, permissions, api, onError }: {
  roles: Loaded<RoleView>
  permissions: Loaded<string>
  api: EnterpriseApi
  onError: (message: string) => void
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<RoleView | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const mutate = mutation(roles.reload, onError)
  return (
    <section className={css.section}>
      <SectionHead
        title="角色"
        description="用权限组合定义成员在企业空间中的操作范围。"
        action={(
          <Button
            variant="primary"
            size="sm"
            icon={<IconPlusOutline16 />}
            onClick={() => { setCreating(value => !value) }}
          >
            新建角色
          </Button>
        )}
      />
      {(creating || editing !== null) && (
        <RoleForm
          role={editing}
          available={permissions}
          api={api}
          onDone={async () => { setCreating(false); setEditing(null); await roles.reload() }}
          onError={onError}
        />
      )}
      <LoadState load={roles} reload={roles.reload}>{items => (
        <Table columns={['角色', '权限', '类型', '操作']} empty="还没有角色。">
          {items.map(role => (
            <tr key={role.roleId}>
              <td><PrimaryCell title={role.label} subtitle={role.roleId} /></td>
              <td>
                <div className={css.permissionList}>
                  {role.permissions.map(permission => <code key={permission}>{permission}</code>)}
                </div>
              </td>
              <td><span className={css.tag}>{role.builtIn ? '内置' : '自定义'}</span></td>
              <td><div className={css.actions}>
                <IconAction
                  label={`编辑 ${role.label}`}
                  disabled={role.builtIn}
                  onClick={() => { setEditing(role); setCreating(false) }}
                >
                  <IconEditOutline16 />
                </IconAction>
                {confirmDelete === role.roleId
                  ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={role.builtIn}
                      onClick={() => {
                        void mutate(() => api.deleteRole(role.roleId))
                          .then(() => { setConfirmDelete(null) })
                      }}
                    >
                      确认删除
                    </Button>
                  )
                  : (
                    <IconAction
                      label={`删除 ${role.label}`}
                      danger
                      disabled={role.builtIn}
                      onClick={() => { setConfirmDelete(role.roleId) }}
                    >
                      <IconTrashOutline16 />
                    </IconAction>
                  )}
              </div></td>
            </tr>
          ))}
        </Table>
      )}</LoadState>
    </section>
  )
}

function RoleForm({ role, available, api, onDone, onError }: {
  role: RoleView | null
  available: Loaded<string>
  api: EnterpriseApi
  onDone: () => Promise<void>
  onError: (message: string) => void
}): ReactNode {
  const [label, setLabel] = useState(role?.label ?? '')
  const [permissions, setPermissions] = useState<string[]>(role === null ? [] : [...role.permissions])
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setPending(true)
    const result = role === null
      ? await api.createRole(label.trim(), permissions)
      : await api.updateRole(role.roleId, { label: label.trim(), permissions })
    setPending(false)
    if (!result.ok) { onError(result.error.message); return }
    onError(''); await onDone()
  }
  return (
    <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
      <FormHeading title={role === null ? '新建角色' : `编辑 ${role.label}`} description="权限会完整替换为当前选择。" />
      <div className={css.formGrid}>
        <Field label="角色名称">
          <input value={label} onChange={(e) => { setLabel(e.target.value) }} required />
        </Field>
      </div>
      {available.status === 'ready'
        ? (
          <div className={css.checkGrid} aria-label="权限">
            {available.items.filter(permission => permission !== 'admin.access').map(permission => (
              <Check
                key={permission}
                label={permission}
                checked={permissions.includes(permission)}
                onChange={(checked) => {
                  setPermissions(checked
                    ? [...permissions, permission]
                    : permissions.filter(item => item !== permission))
                }}
              />
            ))}
          </div>
        )
        : <p className={css.secondary}>{available.status === 'error' ? available.message : '权限正在加载…'}</p>}
      <div className={css.editorActions}>
        <Button variant="primary" size="sm" type="submit" disabled={pending}>
          {pending ? '正在保存…' : role === null ? '创建角色' : '保存更改'}
        </Button>
      </div>
    </form>
  )
}

function GroupsTab({ groups, users, api, onError }: {
  groups: Loaded<GroupView>
  users: Loaded<AdminUserView>
  api: EnterpriseApi
  onError: (message: string) => void
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<GroupView | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const mutate = mutation(groups.reload, onError)
  const names = useMemo(
    () => new Map(users.status === 'ready' ? users.items.map(user => [String(user.userId), user.username]) : []),
    [users],
  )
  return (
    <section className={css.section}>
      <SectionHead
        title="群组"
        description="按团队或项目组织成员，并作为会话共享范围。"
        action={(
          <Button
            variant="primary"
            size="sm"
            icon={<IconPlusOutline16 />}
            onClick={() => { setCreating(value => !value); setEditing(null) }}
          >
            创建群组
          </Button>
        )}
      />
      {(creating || editing !== null) && (
        <GroupForm
          group={editing}
          api={api}
          onDone={async () => { setCreating(false); setEditing(null); await groups.reload() }}
          onError={onError}
        />
      )}
      <LoadState load={groups} reload={groups.reload}>{items => (
        <Table columns={['群组', '成员', '添加成员', '操作']} empty="还没有群组。">
          {items.map(group => (
            <GroupRow
              key={group.groupId}
              group={group}
              names={names}
              api={api}
              mutate={mutate}
              editing={() => { setEditing(group); setCreating(false) }}
              confirmDelete={confirmDelete}
              setConfirmDelete={setConfirmDelete}
            />
          ))}
        </Table>
      )}</LoadState>
    </section>
  )
}

function GroupForm({ group, api, onDone, onError }: {
  group: GroupView | null
  api: EnterpriseApi
  onDone: () => Promise<void>
  onError: (message: string) => void
}): ReactNode {
  const [name, setName] = useState(group?.name ?? '')
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setPending(true)
    const result = group === null
      ? await api.createGroup(name.trim())
      : await api.renameGroup(group.groupId, name.trim())
    setPending(false)
    if (!result.ok) { onError(result.error.message); return }
    onError(''); await onDone()
  }
  return (
    <form className={css.editor} onSubmit={(event) => { void submit(event) }}>
      <FormHeading
        title={group === null ? '创建群组' : `重命名 ${group.name}`}
        description="群组名称会显示在共享会话的访问范围中。"
      />
      <div className={css.formGrid}>
        <Field label="群组名称">
          <input value={name} onChange={(e) => { setName(e.target.value) }} required />
        </Field>
      </div>
      <div className={css.editorActions}>
        <Button variant="primary" size="sm" type="submit" disabled={pending}>
          {pending ? '正在保存…' : group === null ? '创建群组' : '保存名称'}
        </Button>
      </div>
    </form>
  )
}

function GroupRow({ group, names, api, mutate, editing, confirmDelete, setConfirmDelete }: {
  group: GroupView
  names: Map<string, string>
  api: EnterpriseApi
  mutate: (run: () => Promise<{ ok: boolean; error?: RemoteError }>) => Promise<void>
  editing: () => void
  confirmDelete: string | null
  setConfirmDelete: (id: string | null) => void
}): ReactNode {
  const [invite, setInvite] = useState('')
  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); if (invite.trim() === '') return
    const username = invite.trim(); setInvite('')
    await mutate(() => api.addMember(group.groupId, username))
  }
  return (
    <tr>
      <td><PrimaryCell title={group.name} subtitle={`${group.memberIds.length} 位成员`} /></td>
      <td><div className={css.members}>{group.memberIds.map((id) => {
        const username = names.get(String(id)) ?? String(id)
        const owner = id === group.ownerId
        return (
          <span className={css.member} key={id}>
            @{username}
            {owner && <small>所有者</small>}
            {!owner && (
              <button
                type="button"
                aria-label={`移除 ${username}`}
                onClick={() => { void mutate(() => api.removeMember(group.groupId, username)) }}
              >
                <IconCloseOutline16 />
              </button>
            )}
          </span>
        )
      })}</div></td>
      <td>
        <form className={css.invite} onSubmit={(event) => { void add(event) }}>
          <input
            aria-label={`添加成员到 ${group.name}`}
            placeholder="输入用户名"
            value={invite}
            onChange={(e) => { setInvite(e.target.value) }}
          />
          <Button type="submit" size="sm" variant="outline">添加</Button>
        </form>
      </td>
      <td>
        <div className={css.actions}>
          <IconAction label={`重命名 ${group.name}`} onClick={editing}><IconEditOutline16 /></IconAction>
          {confirmDelete === group.groupId
            ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void mutate(() => api.deleteGroup(group.groupId))
                    .then(() => { setConfirmDelete(null) })
                }}
              >
                确认删除
              </Button>
            )
            : (
              <IconAction
                label={`删除 ${group.name}`}
                danger
                onClick={() => { setConfirmDelete(group.groupId) }}
              >
                <IconTrashOutline16 />
              </IconAction>
            )}
        </div>
      </td>
    </tr>
  )
}

function RoleChecks({ roles, selected, onChange }: {
  roles: Loaded<RoleView>
  selected: string[]
  onChange: (roles: string[]) => void
}): ReactNode {
  if (roles.status !== 'ready') return <p className={css.secondary}>角色正在加载…</p>
  return (
    <div className={css.checkGrid} aria-label="角色">
      {roles.items.filter(role => role.roleId !== 'admin').map(role => (
        <Check
          key={role.roleId}
          label={role.label}
          hint={role.roleId}
          checked={selected.includes(role.roleId)}
          onChange={(checked) => {
            onChange(checked ? [...selected, role.roleId] : selected.filter(id => id !== role.roleId))
          }}
        />
      ))}
    </div>
  )
}

function Check({ label, hint, checked, onChange }: {
  label: string
  hint?: string
  checked: boolean
  onChange: (checked: boolean) => void
}): ReactNode {
  return (
    <label className={css.check}>
      <input type="checkbox" checked={checked} onChange={(e) => { onChange(e.target.checked) }} />
      <span><strong>{label}</strong>{hint !== undefined && <small>{hint}</small>}</span>
    </label>
  )
}

function SectionHead({ title, description, action }: { title: string; description: string; action: ReactNode }): ReactNode {
  return <div className={css.sectionHead}><div><h3>{title}</h3><p>{description}</p></div>{action}</div>
}

function FormHeading({ title, description }: { title: string; description: string }): ReactNode {
  return <div className={css.formHeading}><h4>{title}</h4><p>{description}</p></div>
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return <label className={css.field}><span>{label}</span>{children}</label>
}
function PrimaryCell({ title, subtitle }: { title: string; subtitle: string }): ReactNode {
  return <div className={css.primaryCell}><strong>{title}</strong><span>{subtitle}</span></div>
}
function Status({ active, children }: { active: boolean; children: ReactNode }): ReactNode {
  return <span className={css.status} data-active={active}><i />{children}</span>
}
function IconAction({ label, danger = false, disabled = false, onClick, children }: {
  label: string
  danger?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): ReactNode {
  return (
    <button
      type="button"
      className={css.iconAction}
      data-danger={danger}
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function Table({ columns, empty, children }: { columns: string[]; empty: string; children: ReactNode }): ReactNode {
  const hasRows = Array.isArray(children) ? children.length > 0 : children !== null && children !== undefined
  return (
    <div className={css.tableWrap}>
      <table className={css.table}>
        <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{hasRows ? children : <tr><td colSpan={columns.length} className={css.empty}>{empty}</td></tr>}</tbody>
      </table>
    </div>
  )
}

function LoadState<T>({ load, reload, children }: {
  load: Load<T>
  reload: () => Promise<void>
  children: (items: T[]) => ReactNode
}): ReactNode {
  if (load.status === 'loading') return <div className={css.loading}>正在加载…</div>
  if (load.status === 'error') {
    return (
      <div className={css.loadError}>
        <span>{load.message}</span>
        <Button size="sm" variant="outline" icon={<IconRefreshOutline16 />} onClick={() => { void reload() }}>
          重试
        </Button>
      </div>
    )
  }
  return children(load.items)
}

function useLoad<T>(query: () => Promise<T[]>): Loaded<T> {
  const [load, setLoad] = useState<Load<T>>({ status: 'loading' })
  const run = useCallback(async (): Promise<void> => {
    try { setLoad({ status: 'ready', items: await query() }) }
    catch (error) { setLoad({ status: 'error', message: error instanceof Error ? error.message : String(error) }) }
  }, [query])
  useEffect(() => { void run() }, [run])
  return { ...load, reload: run }
}

function mutation(
  reload: () => Promise<void>,
  onError: (message: string) => void,
): (run: () => Promise<{ ok: boolean; error?: RemoteError }>) => Promise<void> {
  return async (run) => {
    const result = await run()
    if (!result.ok) { onError(result.error?.message ?? '操作失败。'); return }
    onError(''); await reload()
  }
}

function optionalCount<T>(load: Load<T>): { count: number } | Record<never, never> {
  return load.status === 'ready' ? { count: load.items.length } : {}
}
function fail(error: RemoteError): never { throw new Error(error.message) }
function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value))
}
