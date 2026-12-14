import { mountStyle } from "./style.js";
import EnterpriseDirectoryFlowSheet from "./EnterpriseDirectoryFlow.css";
import * as React from "react";
import * as UI from "@deepseek-ai/dsh-client-ui-primitives";

const EnterpriseDirectoryFlowStyles = mountStyle("EnterpriseDirectoryFlow", EnterpriseDirectoryFlowSheet, {
	error: "uzYfdW_error",
	field: "uzYfdW_field",
});

/** Enterprise group selection wrapped around the composed directory picker. */
/**
 * Require an explicit writable group before delegating directory selection to
 * the lower-priority native or browse occupant.
 * @param props - standard owner conversation plus Enterprise creation services.
 * @returns the group dialog or the delegated directory picker.
 */
function EnterpriseDirectoryFlow(props) {
	const { open, busy, scopes, beginWorkspaceCreation, cancelWorkspaceCreation, renderFactorySlot } = props;
	const [status, setStatus] = React.useState("selecting");
	const [selectedScopeId, setSelectedScopeId] = React.useState(scopes[0]?.scopeId ?? "");
	const [failure, setFailure] = React.useState(null);
	const run = React.useRef(0);
	const reservation = React.useRef(false);
	const openRef = React.useRef(open);
	openRef.current = open;
	const cancelReservation = React.useCallback(() => {
		if (!reservation.current) return;
		reservation.current = false;
		cancelWorkspaceCreation();
	}, [cancelWorkspaceCreation]);
	const reset = React.useCallback(() => {
		run.current += 1;
		cancelReservation();
		setStatus("selecting");
		setFailure(null);
	}, [cancelReservation]);
	React.useEffect(() => {
		if (!open) reset();
	}, [open, reset]);
	React.useEffect(
		() => () => {
			run.current += 1;
			cancelReservation();
		},
		[cancelReservation],
	);
	const start = React.useCallback(
		async (scopeId) => {
			const currentRun = ++run.current;
			setFailure(null);
			setStatus("starting");
			try {
				await beginWorkspaceCreation(scopeId);
				if (currentRun !== run.current || !openRef.current) {
					await cancelWorkspaceCreation();
					return;
				}
				reservation.current = true;
				setStatus("picking");
			} catch (error) {
				if (currentRun !== run.current) return;
				const message = error instanceof Error ? error.message : String(error);
				if (scopes.length === 1) {
					props.onError(message);
					return;
				}
				setFailure(message);
				setStatus("selecting");
			}
		},
		[beginWorkspaceCreation, cancelWorkspaceCreation, scopes, props.onError],
	);
	React.useEffect(() => {
		const [onlyScope] = scopes;
		if (open && onlyScope !== undefined && scopes.length === 1 && status === "selecting")
			start(onlyScope.scopeId);
	}, [open, scopes, start, status]);
	const cancel = React.useCallback(() => {
		reset();
		props.onCancel();
	}, [props.onCancel, reset]);
	const reportError = React.useCallback(
		(message) => {
			reset();
			props.onError(message);
		},
		[props.onError, reset],
	);
	const picked = React.useCallback(
		(path) => {
			if (!reservation.current) return;
			// The host now owns completion or rollback, even if the picker unmounts.
			reservation.current = false;
			props.onPicked(path);
		},
		[props.onPicked],
	);
	if (!open) return null;
	if (status === "picking")
		return renderFactorySlot(
			props.surface,
			{
				open,
				busy,
				onPicked: picked,
				onCancel: cancel,
				onError: reportError,
			},
			{ fallback: null },
		);
	if (scopes.length === 1) return null;
	return (
		<UI.Modal
			open={true}
			onClose={status === "starting" ? () => {} : cancel}
			closeLabel={"关闭"}
			title={"选择工作区群组"}
			description={"新工作区将永久属于所选群组。"}
			footer={
				<React.Fragment>
					{
						<UI.Button variant={"outline"} disabled={status === "starting"} onClick={cancel}>
							{"取消"}
						</UI.Button>
					}
					{
						<UI.Button
							variant={"primary"}
							icon={<UI.IconFolderCloseRegular size={16} />}
							disabled={selectedScopeId === "" || status === "starting"}
							onClick={() => {
								start(selectedScopeId);
							}}
						>
							{status === "starting" ? "正在准备…" : "选择文件夹"}
						</UI.Button>
					}
				</React.Fragment>
			}
		>
			{
				<label className={EnterpriseDirectoryFlowStyles.field}>
					{<span>{"目标群组"}</span>}
					{
						<select
							value={selectedScopeId}
							disabled={status === "starting"}
							onChange={(event) => {
								setSelectedScopeId(event.target.value);
							}}
						>
							{scopes.map((scope) => (
								<option key={scope.scopeId} value={scope.scopeId}>
									{scope.label}
								</option>
							))}
						</select>
					}
				</label>
			}
			{failure !== null && (
				<div className={EnterpriseDirectoryFlowStyles.error} role={"alert"}>
					{failure}
				</div>
			)}
		</UI.Modal>
	);
}

export { EnterpriseDirectoryFlow };
