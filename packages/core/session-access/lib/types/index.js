/** Session and Workspace access Service Definition. */
import { Service } from '@deepseek-ai/cordis';
/** Authorization contract implemented by a deployment-selected access provider. */
export class SessionAccessService extends Service {
    constructor(ctx) {
        super(ctx, 'sessionAccess');
    }
    /**
     * Decide whether a principal may read one Session.
     * @param principal - viewing principal, or `undefined` outside an authenticated request.
     * @param sessionId - target Session.
     * @returns whether the Session is readable.
     */
    canRead(principal, sessionId) {
        return this.sessionFields(principal, sessionId) !== undefined;
    }
    /**
     * Decide whether a principal may mutate one Session.
     * @param principal - acting principal, or `undefined` outside an authenticated request.
     * @param sessionId - target Session.
     * @returns whether the Session is writable.
     */
    canWrite(principal, sessionId) {
        return this.sessionFields(principal, sessionId)?.writable === true;
    }
    /**
     * Filter Session rows and attach caller-specific access fields.
     * @param principal - viewing principal, or `undefined` outside an authenticated request.
     * @param rows - candidate rows in caller order.
     * @returns visible rows with access fields.
     */
    filterRows(principal, rows) {
        return rows.flatMap((row) => {
            const fields = this.sessionFields(principal, row.sessionId);
            return fields === undefined ? [] : [{ ...row, ...fields }];
        });
    }
}
export default SessionAccessService;
//# sourceMappingURL=index.js.map