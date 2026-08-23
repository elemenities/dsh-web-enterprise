import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Enterprise group selection wrapped around the composed directory picker. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconFolderClose16, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './EnterpriseDirectoryFlow.module.css';
/**
 * Require an explicit writable group before delegating directory selection to
 * the lower-priority native or browse occupant.
 * @param props - standard owner conversation plus Enterprise creation services.
 * @returns the group dialog or the delegated directory picker.
 */
export function EnterpriseDirectoryFlow(props) {
    const { open, busy, scopes, beginWorkspaceCreation, cancelWorkspaceCreation, renderDelegate, } = props;
    const [status, setStatus] = useState('selecting');
    const [selectedScopeId, setSelectedScopeId] = useState(scopes[0]?.scopeId ?? '');
    const [failure, setFailure] = useState(null);
    const run = useRef(0);
    const reservation = useRef(false);
    const openRef = useRef(open);
    openRef.current = open;
    const cancelReservation = useCallback(() => {
        if (!reservation.current)
            return;
        reservation.current = false;
        void cancelWorkspaceCreation();
    }, [cancelWorkspaceCreation]);
    const reset = useCallback(() => {
        run.current += 1;
        cancelReservation();
        setStatus('selecting');
        setFailure(null);
    }, [cancelReservation]);
    useEffect(() => {
        if (!open)
            reset();
    }, [open, reset]);
    useEffect(() => () => {
        run.current += 1;
        cancelReservation();
    }, [cancelReservation]);
    const start = useCallback(async (scopeId) => {
        const currentRun = ++run.current;
        setFailure(null);
        setStatus('starting');
        try {
            await beginWorkspaceCreation(scopeId);
            if (currentRun !== run.current || !openRef.current) {
                await cancelWorkspaceCreation();
                return;
            }
            reservation.current = true;
            setStatus('picking');
        }
        catch (error) {
            if (currentRun !== run.current)
                return;
            const message = error instanceof Error ? error.message : String(error);
            setFailure(message);
            setStatus('selecting');
        }
    }, [beginWorkspaceCreation, cancelWorkspaceCreation]);
    useEffect(() => {
        const [onlyScope] = scopes;
        if (open && onlyScope !== undefined && scopes.length === 1 && status === 'selecting') {
            void start(onlyScope.scopeId);
        }
    }, [open, scopes, start, status]);
    const cancel = useCallback(() => {
        reset();
        props.onCancel();
    }, [props.onCancel, reset]);
    const reportError = useCallback((message) => {
        reset();
        props.onError(message);
    }, [props.onError, reset]);
    const delegated = status === 'picking'
        ? renderDelegate({
            open,
            busy,
            onPicked: props.onPicked,
            onCancel: cancel,
            onError: reportError,
        })
        : undefined;
    useEffect(() => {
        if (status === 'picking' && delegated === undefined) {
            reportError('当前部署没有可用的文件夹选择器。');
        }
    }, [delegated, reportError, status]);
    if (!open || scopes.length === 1 || status === 'picking')
        return delegated ?? null;
    return (_jsxs(Modal, { open: true, onClose: status === 'starting' ? () => { } : cancel, closeLabel: "\u5173\u95ED", title: "\u9009\u62E9\u5DE5\u4F5C\u533A\u7FA4\u7EC4", description: "\u65B0\u5DE5\u4F5C\u533A\u5C06\u6C38\u4E45\u5C5E\u4E8E\u6240\u9009\u7FA4\u7EC4\u3002", footer: (_jsxs(_Fragment, { children: [_jsx(Button, { variant: "outline", disabled: status === 'starting', onClick: cancel, children: "\u53D6\u6D88" }), _jsx(Button, { variant: "primary", icon: _jsx(IconFolderClose16, { size: 16 }), disabled: selectedScopeId === '' || status === 'starting', onClick: () => { void start(selectedScopeId); }, children: status === 'starting' ? '正在准备…' : '选择文件夹' })] })), children: [_jsxs("label", { className: css.field, children: [_jsx("span", { children: "\u76EE\u6807\u7FA4\u7EC4" }), _jsx("select", { value: selectedScopeId, disabled: status === 'starting', onChange: (event) => { setSelectedScopeId(event.target.value); }, children: scopes.map(scope => _jsx("option", { value: scope.scopeId, children: scope.label }, scope.scopeId)) })] }), failure !== null && _jsx("div", { className: css.error, role: "alert", children: failure })] }));
}
//# sourceMappingURL=EnterpriseDirectoryFlow.js.map