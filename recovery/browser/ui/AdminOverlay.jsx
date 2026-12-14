import { mountStyle } from "./style.js";
import AdminOverlaySheet from "./AdminOverlay.css";
import * as React from "react";
import * as UI from "@deepseek-ai/dsh-client-ui-primitives";

const AdminOverlayStyles = mountStyle("AdminOverlay", AdminOverlaySheet, {
	formHeading: "PYG3Tq_formHeading",
	members: "PYG3Tq_members",
	count: "PYG3Tq_count",
	tags: "PYG3Tq_tags",
	sectionHead: "PYG3Tq_sectionHead",
	tabs: "PYG3Tq_tabs",
	editorActions: "PYG3Tq_editorActions",
	loadError: "PYG3Tq_loadError",
	member: "PYG3Tq_member",
	actions: "PYG3Tq_actions",
	body: "PYG3Tq_body",
	secondary: "PYG3Tq_secondary",
	root: "PYG3Tq_root",
	invite: "PYG3Tq_invite",
	field: "PYG3Tq_field",
	iconAction: "PYG3Tq_iconAction",
	tableWrap: "PYG3Tq_tableWrap",
	errorBanner: "PYG3Tq_errorBanner",
	tab: "PYG3Tq_tab",
	loading: "PYG3Tq_loading",
	empty: "PYG3Tq_empty",
	tag: "PYG3Tq_tag",
	editor: "PYG3Tq_editor",
	formGrid: "PYG3Tq_formGrid",
	section: "PYG3Tq_section",
	status: "PYG3Tq_status",
	checkGrid: "PYG3Tq_checkGrid",
	check: "PYG3Tq_check",
	table: "PYG3Tq_table",
	permissionList: "PYG3Tq_permissionList",
	primaryCell: "PYG3Tq_primaryCell",
});

/** Enterprise administration workspace for users, roles, and groups. */
/** Administration Settings page. Every mutation is re-authorized by the Host. */
function AdminSettings({ api, selfUsername }) {
	const [tab, setTab] = React.useState("users");
	const [error, setError] = React.useState("");
	const users = useLoad(
		React.useCallback(async () => {
			const result = await api.users();
			return result.ok ? result.value : fail(result.error);
		}, [api]),
	);
	const roles = useLoad(
		React.useCallback(async () => {
			const result = await api.roles();
			return result.ok ? result.value : fail(result.error);
		}, [api]),
	);
	const groups = useLoad(
		React.useCallback(async () => {
			const result = await api.allGroups();
			return result.ok ? result.value : fail(result.error);
		}, [api]),
	);
	const permissions = useLoad(
		React.useCallback(async () => {
			const result = await api.permissions();
			return result.ok ? result.value : fail(result.error);
		}, [api]),
	);
	const tabs = [
		{
			id: "users",
			label: "用户",
			icon: <UI.IconUserOutlineRegular />,
			...optionalCount(users),
		},
		{
			id: "roles",
			label: "角色",
			icon: <UI.IconChecklistOutlineRegular />,
			...optionalCount(roles),
		},
		{
			id: "groups",
			label: "群组",
			icon: <UI.IconDataOutlineRegular />,
			...optionalCount(groups),
		},
	];
	return (
		<section className={AdminOverlayStyles.root} aria-label={"管理后台"}>
			{
				<nav className={AdminOverlayStyles.tabs} aria-label={"管理后台导航"}>
					{tabs.map((item) => (
						<button
							key={item.id}
							type={"button"}
							className={AdminOverlayStyles.tab}
							aria-current={tab === item.id ? "page" : undefined}
							onClick={() => {
								setTab(item.id);
								setError("");
							}}
						>
							{item.icon}
							{<span>{item.label}</span>}
							{item.count !== undefined && (
								<span className={AdminOverlayStyles.count}>{item.count}</span>
							)}
						</button>
					))}
				</nav>
			}
			{error !== "" && (
				<div className={AdminOverlayStyles.errorBanner} role={"alert"}>
					{error}
					{
						<button
							type={"button"}
							onClick={() => {
								setError("");
							}}
						>
							{"关闭"}
						</button>
					}
				</div>
			)}
			{
				<div className={AdminOverlayStyles.body}>
					{tab === "users" && (
						<UsersTab
							users={users}
							roles={roles}
							api={api}
							selfUsername={selfUsername}
							onError={setError}
						/>
					)}
					{tab === "roles" && (
						<RolesTab roles={roles} permissions={permissions} api={api} onError={setError} />
					)}
					{tab === "groups" && <GroupsTab groups={groups} users={users} api={api} onError={setError} />}
				</div>
			}
		</section>
	);
}

function UsersTab({ users, roles, api, selfUsername, onError }) {
	const [creating, setCreating] = React.useState(false);
	const [editing, setEditing] = React.useState(null);
	const [resetting, setResetting] = React.useState(null);
	const [confirmDelete, setConfirmDelete] = React.useState(null);
	const mutate = mutation(users.reload, onError);
	return (
		<section className={AdminOverlayStyles.section}>
			{
				<SectionHead
					title={"用户"}
					description={"创建账户、分配角色并控制登录状态。"}
					action={
						<UI.Button
							variant={"primary"}
							size={"sm"}
							icon={<UI.IconPlusOutlineRegular />}
							onClick={() => {
								setCreating((value) => !value);
							}}
						>
							{"添加用户"}
						</UI.Button>
					}
				/>
			}
			{creating && (
				<CreateUserForm
					roles={roles}
					api={api}
					onDone={async () => {
						setCreating(false);
						await users.reload();
					}}
					onError={onError}
				/>
			)}
			{editing !== null && (
				<EditUserForm
					key={editing.userId}
					user={editing}
					roles={roles}
					api={api}
					onDone={async () => {
						setEditing(null);
						await users.reload();
					}}
					onError={onError}
				/>
			)}
			{resetting !== null && (
				<ResetPasswordForm
					key={resetting.userId}
					user={resetting}
					api={api}
					onDone={() => {
						setResetting(null);
					}}
					onError={onError}
				/>
			)}
			{
				<LoadState load={users} reload={users.reload}>
					{(items) => (
						<Table columns={["用户", "角色", "状态", "创建时间", "操作"]} empty={"还没有用户。"}>
							{items.map((user) => {
								const self = selfUsername === user.username;
								return (
									<tr key={user.userId}>
										{
											<td>
												{
													<PrimaryCell
														title={user.displayName}
														subtitle={`@${user.username}`}
													/>
												}
											</td>
										}
										{
											<td>
												{
													<div className={AdminOverlayStyles.tags}>
														{user.roles.map((role) => (
															<span key={role} className={AdminOverlayStyles.tag}>
																{role}
															</span>
														))}
													</div>
												}
											</td>
										}
										{
											<td>
												{
													<Status active={!user.disabled}>
														{user.disabled ? "已停用" : "正常"}
													</Status>
												}
											</td>
										}
										{
											<td className={AdminOverlayStyles.secondary}>
												{formatDate(user.createdAt)}
											</td>
										}
										{
											<td>
												{
													<div className={AdminOverlayStyles.actions}>
														{
															<IconAction
																label={`编辑 ${user.username}`}
																onClick={() => {
																	setEditing(user);
																	setResetting(null);
																}}
															>
																{<UI.IconEditOutlineRegular />}
															</IconAction>
														}
														{
															<UI.Button
																size={"sm"}
																variant={"ghost"}
																disabled={self}
																onClick={() => {
																	mutate(() =>
																		api.updateUser(user.userId, {
																			disabled: !user.disabled,
																		}),
																	);
																}}
															>
																{user.disabled ? "启用" : "停用"}
															</UI.Button>
														}
														{
															<UI.Button
																size={"sm"}
																variant={"ghost"}
																disabled={self}
																onClick={() => {
																	setResetting(user);
																	setEditing(null);
																}}
															>
																{"重置密码"}
															</UI.Button>
														}
														{confirmDelete === user.userId ? (
															<UI.Button
																size={"sm"}
																variant={"outline"}
																disabled={self}
																onClick={() => {
																	mutate(() => api.deleteUser(user.userId)).then(
																		() => {
																			setConfirmDelete(null);
																		},
																	);
																}}
															>
																{"确认删除"}
															</UI.Button>
														) : (
															<IconAction
																label={`删除 ${user.username}`}
																danger={true}
																disabled={self}
																onClick={() => {
																	setConfirmDelete(user.userId);
																}}
															>
																{<UI.IconTrashOutlineRegular />}
															</IconAction>
														)}
													</div>
												}
											</td>
										}
									</tr>
								);
							})}
						</Table>
					)}
				</LoadState>
			}
		</section>
	);
}

function CreateUserForm({ roles, api, onDone, onError }) {
	const [username, setUsername] = React.useState("");
	const [displayName, setDisplayName] = React.useState("");
	const [password, setPassword] = React.useState("");
	const [selected, setSelected] = React.useState(["member"]);
	const [pending, setPending] = React.useState(false);
	const submit = async (event) => {
		event.preventDefault();
		setPending(true);
		const result = await api.createUser(username.trim(), displayName.trim(), password, selected);
		setPending(false);
		if (!result.ok) {
			onError(result.error.message);
			return;
		}
		onError("");
		await onDone();
	};
	return (
		<form
			className={AdminOverlayStyles.editor}
			onSubmit={(event) => {
				submit(event);
			}}
		>
			{<FormHeading title={"添加用户"} description={"新用户首次登录后可以在账户与安全中修改密码。"} />}
			{
				<div className={AdminOverlayStyles.formGrid}>
					{
						<Field label={"登录名"}>
							{
								<input
									autoComplete={"off"}
									value={username}
									onChange={(e) => {
										setUsername(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
					{
						<Field label={"显示名"}>
							{
								<input
									value={displayName}
									onChange={(e) => {
										setDisplayName(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
					{
						<Field label={"初始密码"}>
							{
								<input
									type={"password"}
									autoComplete={"new-password"}
									minLength={8}
									value={password}
									onChange={(e) => {
										setPassword(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
				</div>
			}
			{<RoleChecks roles={roles} selected={selected} onChange={setSelected} />}
			{
				<div className={AdminOverlayStyles.editorActions}>
					{
						<UI.Button variant={"primary"} size={"sm"} type={"submit"} disabled={pending}>
							{pending ? "正在创建…" : "创建用户"}
						</UI.Button>
					}
				</div>
			}
		</form>
	);
}

function EditUserForm({ user, roles, api, onDone, onError }) {
	const [displayName, setDisplayName] = React.useState(user.displayName);
	const [selected, setSelected] = React.useState([...user.roles]);
	const [pending, setPending] = React.useState(false);
	const submit = async (event) => {
		event.preventDefault();
		setPending(true);
		const result = await api.updateUser(user.userId, {
			displayName: displayName.trim(),
			roles: selected,
		});
		setPending(false);
		if (!result.ok) {
			onError(result.error.message);
			return;
		}
		onError("");
		await onDone();
	};
	return (
		<form
			className={AdminOverlayStyles.editor}
			onSubmit={(event) => {
				submit(event);
			}}
		>
			{
				<FormHeading
					title={`编辑 @${user.username}`}
					description={"角色变更会在用户下一次身份刷新时生效。"}
				/>
			}
			{
				<div className={AdminOverlayStyles.formGrid}>
					{
						<Field label={"显示名"}>
							{
								<input
									value={displayName}
									onChange={(e) => {
										setDisplayName(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
				</div>
			}
			{<RoleChecks roles={roles} selected={selected} onChange={setSelected} />}
			{
				<div className={AdminOverlayStyles.editorActions}>
					{
						<UI.Button variant={"primary"} size={"sm"} type={"submit"} disabled={pending}>
							{pending ? "正在保存…" : "保存更改"}
						</UI.Button>
					}
				</div>
			}
		</form>
	);
}

function ResetPasswordForm({ user, api, onDone, onError }) {
	const [password, setPassword] = React.useState("");
	const [pending, setPending] = React.useState(false);
	const submit = async (event) => {
		event.preventDefault();
		setPending(true);
		const result = await api.setUserPassword(user.userId, password);
		setPending(false);
		if (!result.ok) {
			onError(result.error.message);
			return;
		}
		onError("");
		onDone();
	};
	return (
		<form
			className={AdminOverlayStyles.editor}
			onSubmit={(event) => {
				submit(event);
			}}
		>
			{
				<FormHeading
					title={`重置 @${user.username} 的密码`}
					description={"保存后，该用户的所有登录会话会立即失效。"}
				/>
			}
			{
				<div className={AdminOverlayStyles.formGrid}>
					{
						<Field label={"新密码"}>
							{
								<input
									type={"password"}
									autoComplete={"new-password"}
									minLength={8}
									value={password}
									onChange={(e) => {
										setPassword(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
				</div>
			}
			{
				<div className={AdminOverlayStyles.editorActions}>
					{
						<UI.Button variant={"primary"} size={"sm"} type={"submit"} disabled={pending}>
							{pending ? "正在重置…" : "重置密码"}
						</UI.Button>
					}
				</div>
			}
		</form>
	);
}

function visiblePermission(permission) {
	return permission !== "session.read.shared" && permission !== "session.read.all";
}

function RolesTab({ roles, permissions, api, onError }) {
	const [creating, setCreating] = React.useState(false);
	const [editing, setEditing] = React.useState(null);
	const [confirmDelete, setConfirmDelete] = React.useState(null);
	const mutate = mutation(roles.reload, onError);
	return (
		<section className={AdminOverlayStyles.section}>
			{
				<SectionHead
					title={"角色"}
					description={"群组会话按成员身份开放，管理员只读。"}
					action={
						<UI.Button
							variant={"primary"}
							size={"sm"}
							icon={<UI.IconPlusOutlineRegular />}
							onClick={() => {
								setEditing(null);
								setCreating((value) => !value);
							}}
						>
							{"新建角色"}
						</UI.Button>
					}
				/>
			}
			{(creating || editing !== null) && (
				<RoleForm
					key={editing?.roleId ?? "create"}
					role={editing}
					available={permissions}
					api={api}
					onDone={async () => {
						setCreating(false);
						setEditing(null);
						await roles.reload();
					}}
					onError={onError}
				/>
			)}
			{
				<LoadState load={roles} reload={roles.reload}>
					{(items) => (
						<Table columns={["角色", "权限", "类型", "操作"]} empty={"还没有角色。"}>
							{items.map((role) => (
								<tr key={role.roleId}>
									{<td>{<PrimaryCell title={role.label} subtitle={role.roleId} />}</td>}
									{
										<td>
											{
												<div className={AdminOverlayStyles.permissionList}>
													{role.permissions
														.filter(visiblePermission)
														.map((permission) => (
															<code key={permission}>{permission}</code>
														))}
												</div>
											}
										</td>
									}
									{
										<td>
											{
												<span className={AdminOverlayStyles.tag}>
													{role.builtIn ? "内置" : "自定义"}
												</span>
											}
										</td>
									}
									{
										<td>
											{
												<div className={AdminOverlayStyles.actions}>
													{
														<IconAction
															label={`编辑 ${role.label}`}
															disabled={role.builtIn}
															onClick={() => {
																setEditing(role);
																setCreating(false);
															}}
														>
															{<UI.IconEditOutlineRegular />}
														</IconAction>
													}
													{confirmDelete === role.roleId ? (
														<UI.Button
															size={"sm"}
															variant={"outline"}
															disabled={role.builtIn}
															onClick={() => {
																mutate(() => api.deleteRole(role.roleId)).then(
																	() => {
																		setConfirmDelete(null);
																	},
																);
															}}
														>
															{"确认删除"}
														</UI.Button>
													) : (
														<IconAction
															label={`删除 ${role.label}`}
															danger={true}
															disabled={role.builtIn}
															onClick={() => {
																setConfirmDelete(role.roleId);
															}}
														>
															{<UI.IconTrashOutlineRegular />}
														</IconAction>
													)}
												</div>
											}
										</td>
									}
								</tr>
							))}
						</Table>
					)}
				</LoadState>
			}
		</section>
	);
}

function RoleForm({ role, available, api, onDone, onError }) {
	const [label, setLabel] = React.useState(role?.label ?? "");
	const [permissions, setPermissions] = React.useState(role?.permissions ?? []);
	const [pending, setPending] = React.useState(false);
	const submit = async (event) => {
		event.preventDefault();
		setPending(true);
		const result =
			role === null
				? await api.createRole(label.trim(), permissions)
				: await api.updateRole(role.roleId, {
						label: label.trim(),
						permissions,
					});
		setPending(false);
		if (!result.ok) {
			onError(result.error.message);
			return;
		}
		onError("");
		await onDone();
	};
	return (
		<form
			className={AdminOverlayStyles.editor}
			onSubmit={(event) => {
				submit(event);
			}}
		>
			{
				<FormHeading
					title={role === null ? "新建角色" : `编辑 ${role.label}`}
					description={"仅更改此处列出的权限。"}
				/>
			}
			{
				<div className={AdminOverlayStyles.formGrid}>
					{
						<Field label={"角色名称"}>
							{
								<input
									value={label}
									onChange={(e) => {
										setLabel(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
				</div>
			}
			{available.status === "ready" ? (
				<div className={AdminOverlayStyles.checkGrid} aria-label={"权限"}>
					{available.items
						.filter((permission) => permission !== "admin.access" && visiblePermission(permission))
						.map((permission) => (
							<Check
								key={permission}
								label={permission}
								checked={permissions.includes(permission)}
								onChange={(checked) => {
									setPermissions(
										checked
											? [...permissions, permission]
											: permissions.filter((item) => item !== permission),
									);
								}}
							/>
						))}
				</div>
			) : (
				<p className={AdminOverlayStyles.secondary}>
					{available.status === "error" ? available.message : "权限正在加载…"}
				</p>
			)}
			{
				<div className={AdminOverlayStyles.editorActions}>
					{
						<UI.Button variant={"primary"} size={"sm"} type={"submit"} disabled={pending}>
							{pending ? "正在保存…" : role === null ? "创建角色" : "保存更改"}
						</UI.Button>
					}
				</div>
			}
		</form>
	);
}

function GroupsTab({ groups, users, api, onError }) {
	const [creating, setCreating] = React.useState(false);
	const [editing, setEditing] = React.useState(null);
	const [confirmDelete, setConfirmDelete] = React.useState(null);
	const mutate = mutation(groups.reload, onError);
	const names = React.useMemo(
		() =>
			new Map(
				users.status === "ready" ? users.items.map((user) => [String(user.userId), user.username]) : [],
			),
		[users],
	);
	return (
		<section className={AdminOverlayStyles.section}>
			{
				<SectionHead
					title={"群组"}
					description={"按团队或项目组织成员，并作为会话共享范围。"}
					action={
						<UI.Button
							variant={"primary"}
							size={"sm"}
							icon={<UI.IconPlusOutlineRegular />}
							onClick={() => {
								setCreating((value) => !value);
								setEditing(null);
							}}
						>
							{"创建群组"}
						</UI.Button>
					}
				/>
			}
			{(creating || editing !== null) && (
				<GroupForm
					group={editing}
					api={api}
					onDone={async () => {
						setCreating(false);
						setEditing(null);
						await groups.reload();
					}}
					onError={onError}
				/>
			)}
			{
				<LoadState load={groups} reload={groups.reload}>
					{(items) => (
						<Table columns={["群组", "成员", "添加成员", "操作"]} empty={"还没有群组。"}>
							{items.map((group) => (
								<GroupRow
									key={group.groupId}
									group={group}
									names={names}
									api={api}
									mutate={mutate}
									editing={() => {
										setEditing(group);
										setCreating(false);
									}}
									confirmDelete={confirmDelete}
									setConfirmDelete={setConfirmDelete}
								/>
							))}
						</Table>
					)}
				</LoadState>
			}
		</section>
	);
}

function GroupForm({ group, api, onDone, onError }) {
	const [name, setName] = React.useState(group?.name ?? "");
	const [pending, setPending] = React.useState(false);
	const submit = async (event) => {
		event.preventDefault();
		setPending(true);
		const result =
			group === null
				? await api.createGroup(name.trim())
				: await api.renameGroup(group.groupId, name.trim());
		setPending(false);
		if (!result.ok) {
			onError(result.error.message);
			return;
		}
		onError("");
		await onDone();
	};
	return (
		<form
			className={AdminOverlayStyles.editor}
			onSubmit={(event) => {
				submit(event);
			}}
		>
			{
				<FormHeading
					title={group === null ? "创建群组" : `重命名 ${group.name}`}
					description={"群组名称会显示在共享会话的访问范围中。"}
				/>
			}
			{
				<div className={AdminOverlayStyles.formGrid}>
					{
						<Field label={"群组名称"}>
							{
								<input
									value={name}
									onChange={(e) => {
										setName(e.target.value);
									}}
									required={true}
								/>
							}
						</Field>
					}
				</div>
			}
			{
				<div className={AdminOverlayStyles.editorActions}>
					{
						<UI.Button variant={"primary"} size={"sm"} type={"submit"} disabled={pending}>
							{pending ? "正在保存…" : group === null ? "创建群组" : "保存名称"}
						</UI.Button>
					}
				</div>
			}
		</form>
	);
}

function GroupRow({ group, names, api, mutate, editing, confirmDelete, setConfirmDelete }) {
	const [invite, setInvite] = React.useState("");
	const add = async (event) => {
		event.preventDefault();
		if (invite.trim() === "") return;
		const username = invite.trim();
		setInvite("");
		await mutate(() => api.addMember(group.groupId, username));
	};
	return (
		<tr>
			{<td>{<PrimaryCell title={group.name} subtitle={`${group.memberIds.length} 位成员`} />}</td>}
			{
				<td>
					{
						<div className={AdminOverlayStyles.members}>
							{group.memberIds.map((id) => {
								const username = names.get(String(id)) ?? String(id);
								const owner = id === group.ownerId;
								return (
									<span key={id} className={AdminOverlayStyles.member}>
										{"@"}
										{username}
										{owner && <small>{"所有者"}</small>}
										{!owner && (
											<button
												type={"button"}
												aria-label={`移除 ${username}`}
												onClick={() => {
													mutate(() => api.removeMember(group.groupId, username));
												}}
											>
												{<UI.IconCloseOutlineRegular />}
											</button>
										)}
									</span>
								);
							})}
						</div>
					}
				</td>
			}
			{
				<td>
					{
						<form
							className={AdminOverlayStyles.invite}
							onSubmit={(event) => {
								add(event);
							}}
						>
							{
								<input
									aria-label={`添加成员到 ${group.name}`}
									placeholder={"输入用户名"}
									value={invite}
									onChange={(e) => {
										setInvite(e.target.value);
									}}
								/>
							}
							{
								<UI.Button type={"submit"} size={"sm"} variant={"outline"}>
									{"添加"}
								</UI.Button>
							}
						</form>
					}
				</td>
			}
			{
				<td>
					{
						<div className={AdminOverlayStyles.actions}>
							{
								<IconAction label={`重命名 ${group.name}`} onClick={editing}>
									{<UI.IconEditOutlineRegular />}
								</IconAction>
							}
							{confirmDelete === group.groupId ? (
								<UI.Button
									size={"sm"}
									variant={"outline"}
									onClick={() => {
										mutate(() => api.deleteGroup(group.groupId)).then(() => {
											setConfirmDelete(null);
										});
									}}
								>
									{"确认删除"}
								</UI.Button>
							) : (
								<IconAction
									label={`删除 ${group.name}`}
									danger={true}
									onClick={() => {
										setConfirmDelete(group.groupId);
									}}
								>
									{<UI.IconTrashOutlineRegular />}
								</IconAction>
							)}
						</div>
					}
				</td>
			}
		</tr>
	);
}

function RoleChecks({ roles, selected, onChange }) {
	if (roles.status !== "ready") return <p className={AdminOverlayStyles.secondary}>{"角色正在加载…"}</p>;
	return (
		<div className={AdminOverlayStyles.checkGrid} aria-label={"角色"}>
			{roles.items
				.filter((role) => role.roleId !== "admin")
				.map((role) => (
					<Check
						key={role.roleId}
						label={role.label}
						hint={role.roleId}
						checked={selected.includes(role.roleId)}
						onChange={(checked) => {
							onChange(
								checked ? [...selected, role.roleId] : selected.filter((id) => id !== role.roleId),
							);
						}}
					/>
				))}
		</div>
	);
}

function Check({ label, hint, checked, onChange }) {
	return (
		<label className={AdminOverlayStyles.check}>
			{
				<input
					type={"checkbox"}
					checked={checked}
					onChange={(e) => {
						onChange(e.target.checked);
					}}
				/>
			}
			{
				<span>
					{<strong>{label}</strong>}
					{hint !== undefined && <small>{hint}</small>}
				</span>
			}
		</label>
	);
}

function SectionHead({ title, description, action }) {
	return (
		<div className={AdminOverlayStyles.sectionHead}>
			{
				<div>
					{<h3>{title}</h3>}
					{<p>{description}</p>}
				</div>
			}
			{action}
		</div>
	);
}

function FormHeading({ title, description }) {
	return (
		<div className={AdminOverlayStyles.formHeading}>
			{<h4>{title}</h4>}
			{<p>{description}</p>}
		</div>
	);
}

function Field({ label, children }) {
	return (
		<label className={AdminOverlayStyles.field}>
			{<span>{label}</span>}
			{children}
		</label>
	);
}

function PrimaryCell({ title, subtitle }) {
	return (
		<div className={AdminOverlayStyles.primaryCell}>
			{<strong>{title}</strong>}
			{<span>{subtitle}</span>}
		</div>
	);
}

function Status({ active, children }) {
	return (
		<span className={AdminOverlayStyles.status} data-active={active}>
			{<i />}
			{children}
		</span>
	);
}

function IconAction({ label, danger = false, disabled = false, onClick, children }) {
	return (
		<button
			type={"button"}
			className={AdminOverlayStyles.iconAction}
			data-danger={danger}
			disabled={disabled}
			aria-label={label}
			title={label}
			onClick={onClick}
		>
			{children}
		</button>
	);
}

function Table({ columns, empty, children }) {
	const hasRows = Array.isArray(children) ? children.length > 0 : children !== null && children !== undefined;
	return (
		<div className={AdminOverlayStyles.tableWrap}>
			{
				<table className={AdminOverlayStyles.table}>
					{
						<thead>
							{
								<tr>
									{columns.map((column) => (
										<th key={column}>{column}</th>
									))}
								</tr>
							}
						</thead>
					}
					{
						<tbody>
							{hasRows ? (
								children
							) : (
								<tr>
									{
										<td colSpan={columns.length} className={AdminOverlayStyles.empty}>
											{empty}
										</td>
									}
								</tr>
							)}
						</tbody>
					}
				</table>
			}
		</div>
	);
}

function LoadState({ load, reload, children }) {
	if (load.status === "loading") return <div className={AdminOverlayStyles.loading}>{"正在加载…"}</div>;
	if (load.status === "error")
		return (
			<div className={AdminOverlayStyles.loadError}>
				{<span>{load.message}</span>}
				{
					<UI.Button
						size={"sm"}
						variant={"outline"}
						icon={<UI.IconRefreshOutlineRegular />}
						onClick={() => {
							reload();
						}}
					>
						{"重试"}
					</UI.Button>
				}
			</div>
		);
	return children(load.items);
}

function useLoad(query) {
	const [load, setLoad] = React.useState({ status: "loading" });
	const run = React.useCallback(async () => {
		try {
			setLoad({
				status: "ready",
				items: await query(),
			});
		} catch (error) {
			setLoad({
				status: "error",
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}, [query]);
	React.useEffect(() => {
		run();
	}, [run]);
	return {
		...load,
		reload: run,
	};
}

function mutation(reload, onError) {
	return async (run) => {
		const result = await run();
		if (!result.ok) {
			onError(result.error?.message ?? "操作失败。");
			return;
		}
		onError("");
		await reload();
	};
}

function optionalCount(load) {
	return load.status === "ready" ? { count: load.items.length } : {};
}

function fail(error) {
	throw new Error(error.message);
}

function formatDate(value) {
	return new Intl.DateTimeFormat("zh-CN", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date(value));
}

export { AdminSettings };
