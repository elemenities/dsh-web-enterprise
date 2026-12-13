// Reviewed against the published rc.1 Host ./typert exports, the base + web-app
// patches and shipped enterprise lib/. This is evidence, not a routing or grant table.
import { pluginMethods } from './rc1-plugin-cases.mjs';

export const roleCases = [
  { key: '1-admin', id: 'authAdmin/users', role: 'admin', expected: 'users' },
  { key: '1-reader', id: 'authAdmin/users', role: 'reader', expected: 'permission-denied' },
  { key: '3-before', id: 'commands/list', role: 'reader', expected: 'directory' },
  { key: '3-removed', id: 'commands/list', role: 'reader', expected: 'unreadable' },
  { key: '3-restored', id: 'commands/list', role: 'reader', expected: 'directory' },
  { key: '5-owner', id: 'commands/list', role: 'owner', expected: 'directory' },
  { key: '5-reader', id: 'commands/list', role: 'reader', expected: 'directory' },
  { key: '5-admin', id: 'commands/list', role: 'admin', expected: 'directory' },
  { key: '5-outsider', id: 'commands/list', role: 'outsider', expected: 'unreadable' },
];

export const browserMinimums = {
  admin: ['sessionAccessRemote/workspaceCreationScopes', 'credentials/describe', 'authAdmin/createUser'],
  outsider: ['sessionAccessRemote/workspaceCreationScopes'],
  owner: ['sessionAccessRemote/workspaceCreationScopes', 'sessionAccessRemote/beginWorkspaceCreation',
    'sessionAccessRemote/cancelWorkspaceCreation', 'sessionAccessRemote/sessionAccess', 'sessionAccessRemote/library',
    'directoryPicker/list', 'workspace/create', 'session/attachment', 'commands/list'],
  reader: ['sessionAccessRemote/workspaceCreationScopes', 'sessionAccessRemote/library',
    'sessionAccessRemote/sessionAccess', 'session/attachment'],
  'new member': ['settings/describe', 'settings/mutate', 'credentials/describe'],
};

export const unaryCases = [];
const packed = reference => ({ kind: 'packed', reference });
const focused = reference => ({ kind: 'focused', reference });
const source = (reference, reason) => ({ kind: 'source', reference, reason });
const target = 'target-contract';
const resource = 'resource-binding';
const host = 'deployment-authority';
const uncertain = 'insufficient-evidence';
const agent = ['agentId', 'lookup', 'agent'];
const files = ['workspaceFileScopeId', 'lookup', 'workspaceFileScope'];

// Strings are named JSON parameters, including sessionId. Only an explicit
// tuple is a lookup. Preserve rows (including duplicates) until validation.
function family(namespace, consumer, service = namespace, origin = 'strict') {
  return (method, wires, authority, decision, evidence, blocker = null, implementation = method) => {
    unaryCases.push({
      id: `${namespace}/${method}`, state: 'bound', origin, service, implementation, receiver: 'direct',
      parameters: wires.map(wire => typeof wire === 'string' ? [wire, 'json', null] : wire),
      consumer, authority, decision, evidence, blocker,
    });
  };
}

function outside(id, state, consumer, authority, decision, evidence) {
  unaryCases.push({ id, state, origin: state === 'special' ? 'special' : null,
    service: null, implementation: null, receiver: null, parameters: null,
    consumer, authority, decision, evidence, blocker: null });
}

// This bundle has browser contributions but no Host ./typert export. SRC
// arguments come from the prototype methods, not lib/client.js codecs.
const admin = family('authAdmin', 'lib/client.js AdminSettings and account settings:13032-13044', 'authAdmin', 'src');
const local = (line, reason) => source(`lib/host/auth-local.js:${line}; requirePermission/requirePrincipal:1029-1037`, reason);
const users = 'users.manage';
const roles = 'roles.manage';
const groups = 'group.manage.any';
admin('users', [], users, 'requirePermission before directory; member gets forbidden gateway/internal, not a transport 403', packed('admission: 1-admin, 1-reader'));
admin('createUser', ['username', 'displayName', 'password', 'roles'], users, 'requirePermission before creating the login; returns public user or provider error', packed('admission and browser createMember'));
admin('updateUser', ['userId', 'patch'], `${users} on userId`, 'requirePermission; provider applies allowed fields and revokes disabled logins', packed('admission: disable, revoke and restore'));
admin('setUserPassword', ['userId', 'password'], `${users} on another userId`, 'requirePermission and self-target check before reset and revocation', local(1275, 'Would invalidate all target logins'));
admin('deleteUser', ['userId'], `${users} on another userId`, 'requirePermission and self-target check before account and membership removal', local(1289, 'Would delete a fixture account'));
admin('changeOwnPassword', ['current', 'next'], 'acting principal only', 'requirePrincipal supplies userId; provider verifies current password before rotation', local(1302, 'Would revoke the acting logins'));
admin('roles', [], users, 'requirePermission before returning role views; forbidden otherwise', local(1314, 'Do not extract the role directory as an inventory probe'));
admin('permissions', [], roles, 'requirePermission before returning the closed permission catalog', local(1322, 'Do not collect administrative permissions as census data'));
admin('createRole', ['label', 'permissions'], roles, 'requirePermission before creating a custom role or returning a validation error', local(1332, 'Would change deployment RBAC'));
admin('updateRole', ['roleId', 'patch'], `${roles} on roleId`, 'requirePermission before changing the role label or grants', local(1346, 'Would change existing grants'));
admin('deleteRole', ['roleId'], `${roles} on roleId`, 'requirePermission; only unreferenced custom roles can be removed', local(1363, 'Would delete RBAC configuration'));
admin('allGroups', [], groups, 'requirePermission before listing all groups, not just memberships', local(1373, 'Do not collect other accounts’ groups as census data'));
admin('deleteGroup', ['groupId'], `${groups} on groupId`, 'requirePermission before deleting the named group', local(1382, 'Would invalidate shared workspace membership'));
const group = family('authGroups', 'lib/client.js:13045-13048 enterprise group controls', 'authGroups', 'src');
const manager = 'groupId owner or group.manage.any';
group('createGroup', ['name'], 'group.create for acting principal', 'requirePermission; creator becomes first member and owner', packed('rc1-sessions createGroup'));
group('renameGroup', ['groupId', 'name'], manager, 'assertGroupManager before replacing name or returning not-group-owner', local('621-628,929-933,1500', 'Would change shared group identity in the library'));
group('addMember', ['groupId', 'username'], manager, 'resolve username; directory checks actor before adding member, grant resets mux', packed('createGroup and membershipChanges: 4002'));
group('removeMember', ['groupId', 'username'], manager, 'resolve username; directory checks actor and protects owner, removal resets mux', packed('membershipChanges: 4003'));
family('authGroups', 'No default caller in lib/client.js:13032-13049; client contribution only', 'authGroups', 'src')(
  'myGroups', [], 'acting userId', 'requirePrincipal; listGroupsOf returns only this account’s memberships', local(1476, 'Avoid collecting membership data during registration'));
family('sessionAccessRemote', 'No default caller in lib/client.js:13032-13049; library used instead', 'sessionAccessRemote', 'src')(
  'myShares', [], 'creator userId, group-shared ledger', 'myShares filters by creator but reports writable even without checking current membership',
  source('lib/host/session-access.js:550-562', 'No live consumer proves the removed creator’s projection'), uncertain);
const access = family('sessionAccessRemote', 'lib/client.js:12976,13049,13112-13124 sidebar, library and picker', 'sessionAccessRemote', 'src');
access('sessionAccess', ['sessionId'], 'direct sessionId, current reader', 'Policy accepts a competing request.sessionId or abstains; sessionFields independently checks the actual ID and returns scope/writable or not-found', packed('checkReads and browser reader'), target);
access('library', [], 'current principal’s visible group sessions', 'libraryRows filters live and cold sessions; prefers live titles', packed('checkVisibility and persisted mixed library'));
access('workspaceCreationScopes', [], 'current writable groups', 'requirePrincipal; no personal or admin audit scopes in picker', packed('browser admin, outsider, owner and reader'));
access('beginWorkspaceCreation', ['scopeId'], 'acting account and writable group scopeId', 'provider reserves the group or returns workspace-create-rejected', packed('groupWorkspace and browser owner reservation recovery'));
access('cancelWorkspaceCreation', [], 'acting account reservation', 'provider cancels own pending choice, not another account’s reservation', packed('browser owner interrupted create and retry'));

const workspace = family('workspace', 'api/workspace-controller client and ui-workspace', 'workspaceController');
const manage = 'non-admin group owner of request.workspaceId';
const workspaceSource = reason => source('lib/host/session-access.js:376,1036-1058; api/workspace-controller/src/index.ts:93-205', reason);
workspace('create', ['request'], 'writable scope and request.path', 'admitWorkspaceCreation consumes a matching reservation or checks explicit scope; workspace-read-only on reuse; carrier completes assignment', packed('groupWorkspace and browser owner adoption'));
workspace('rename', ['request'], manage, 'canManageWorkspace or workspace-read-only before title change', packed('liveCreates workspace rename'));
workspace('delete', ['request'], manage, 'canManageWorkspace or workspace-read-only before registry removal', workspaceSource('Would remove the shared registration'));
workspace('insertBefore', ['request'], manage, 'canManageWorkspace checks moved workspace, not the optional anchor; otherwise workspace-read-only', workspaceSource('Would reorder the Host registry'));
workspace('initializeDefault', [], 'Host default workspace initialization', 'No workspaceId on wire; ordinary empty args get workspace-read-only, but fieldOf can accept an unrelated ID', workspaceSource('Would perform native directory lookup and potentially register a workspace'), host);
for (const method of ['insertSessionBefore', 'archiveSession']) {
  workspace(method, ['request'], 'writer of request.sessionId', 'write set takes precedence over workspace management; fieldOf can use aliases or abstain on missing ID instead of not-session-owner', workspaceSource('Would change session grouping or archive state'), target);
}
for (const method of ['unarchiveSession', 'pinSession', 'unpinSession']) {
  workspace(method, ['request'], 'writer of request.sessionId', 'workspace branch checks workspaceId instead of sessionId; normal args get workspace-read-only, unrelated workspace alias is not writer proof', workspaceSource('Would change the shared archive or pin set'), target);
}
workspace('archiveAllSessions', ['request'], manage, 'canManageWorkspace gates bulk archive, not each session writer; provider also refuses active sessions', workspaceSource('Would archive other creators’ sessions; no per-writer decision established'), target);
const picker = family('directoryPicker', 'ui-directory-picker-browse/native', 'directoryPickerController');
const pickerGuard = 'Carrier requires loopback Host, not admin or loopback client IP; trusted nonloopback gets 403';
picker('list', ['path'], 'loopback directory listing', pickerGuard, packed('browser owner directory picker; fetch-access mounted picker'));
picker('pick', [], 'loopback OS chooser', pickerGuard, focused('fetch-access mounted picker; dispatch harness avoids launching native UI'));
picker('createDirectory', ['path', 'name'], 'loopback directory creation', pickerGuard, focused('fetch-access mounted picker; no native directory write'));

const session = family('session', 'api/session-controller client, sidebar and conversation', 'sessionController');
session('list', ['_request'], 'current principal, visible sessions', 'projectIndexRead filters rows and adds access fields after native listing', packed('checkVisibility live, removed and cold'));
session('search', ['request'], 'current principal, request.query', 'projectIndexRead filters hits and snippets after bounded native search; hasMore precedes filtering', packed('checkVisibility seeded search'));
session('create', ['request'], 'writable request.workspaceId and optional request.sessionId', 'visibleWorkspace and authorizeNamedCreation reject hidden, read-only or foreign reuse; carrier records creator', packed('sessions, namedCreation and liveCreates'));
const passive = family('session', 'No default direct state/wait caller in api/session-controller/src/client; rc1-sessions checkReads', 'sessionController');
for (const method of ['state', 'wait']) {
  passive(method, ['request'], 'current reader of request.sessionId', 'native target requires the exact request field; session-not-readable before passive read', packed('checkReads: idle state and wait'));
}
session('projections', ['request'], 'current reader of request.sessionId', 'Exact native ID required; sequenced projections or session-not-readable', packed('checkReads: sequenced projections'));
for (const method of ['page', 'events']) {
  session(method, ['request'], 'current reader of request.address', 'resolveHistoryAddress and child ledger guard before history; session-not-readable or provider child refusal', packed('checkReads marker history and sessions child-address controls'));
}
session('attachment', ['request'], 'reader of request.sessionId and exact recorded image', 'readAttachment checks journal, history and live read access; 403 session-not-readable, 503 on unavailable proof', packed('checkImage and rejectImageSubstitutions'));
for (const method of ['rename', 'fork', 'selectModel', 'prompt', 'updateQueue', 'cancel']) {
  session(method, ['request'], 'current writer of source request.sessionId, never a returned child ID', 'mutationTarget, writer policy and final carrier recheck; invalid source or nonwriter gets 403 not-session-owner', packed('rejectWrites, sessions alias probes and owner rename'));
}
family('fileUploads', 'client-file-upload')('upload', [agent, 'request'], 'current direct agentId writer; request.data and name', 'JSON upload carrier pins writer through dispatch and delivery; receipt or private 403 not-session-owner', packed('writerOperations and rejectOperations'));
family('sessionStatus', 'ui-session-status')('mark', ['sessionId', 'action'], 'reader of direct sessionId', 'canRead or session-not-readable, including missing direct target', focused('admission direct mark policy; packed marked'));
family('userQuestions', 'ui-user-questions/src/client/index.ts:297')('answer', [agent, 'callId', 'answer'], 'writer of direct agentId for pending callId', 'canWrite or session-not-writable; policy abstention is not a successful answer', focused('admission direct answer policy, not event settlement'));
outside('$events/result', 'special', 'api/gateway forwarded events', 'writer and subscribed Peer for clientId, eventId and outcome', 'interceptor and mux.events.answer settle once; foreign/replay remote-access/denied, malformed gateway/bad-request in HTTP 200', packed('rc1-events events settlement controls'));

// lib/host/session-access.js:902-939,1036-1067,1081-1140. Optional
// discovery fallbacks are not proof that the required wire target was checked.
const commands = family('commands', 'ui-commands slash menu');
commands('list', [agent], 'reader of direct agentId', 'canRead or session-not-readable for canonical input; fieldOf prefers request.agentId and abstains on missing ID', packed('membershipChanges and persisted: 3-before/removed/restored, 5-owner/reader/admin/outsider'), target);
commands('execute', [agent, 'line', 'submittedAttachments'], 'writer of direct agentId', 'canWrite or not-session-owner for canonical input; request.agentId can override it and missing ID abstains', focused('admission command writer and membership loss, no execution'), target);
family('skills', 'ui-skill/src/client/index.ts:129', 'sessionSkillCatalog')('list', ['request'], 'reader of request.sessionId', 'canRead or session-not-readable; fieldOf falls back to aliases or abstains without a target', focused('admission skills private and group reads'), target);
const feedback = family('messageFeedback', 'ui-message-feedback');
feedback('list', ['request'], 'reader of request.sessionId', 'canRead or session-not-readable; nestedFieldOf prefers request.request.sessionId and can abstain', focused('admission message feedback private and group reads'), target);
for (const method of ['put', 'delete']) {
  feedback(method, ['request'], 'writer of request.sessionId', 'nestedFieldOf can select a competing nested request or abstain; provider version checks do not establish writer', source('lib/host/session-access.js:1135; feedback/message-feedback/src/index.ts', 'Would append feedback to a live journal'), target);
}
family('sessionFeedback', 'ui-message-feedback/src/client/surface.ts:42')('record', ['request'], 'writer of request.sessionId', 'Not in target writes; provider checks live session existence, not enterprise writer', source('feedback/command-feedback/src/index.ts:102', 'Would record a remark'), target);
const goalSource = source('goal/goal/src/index.ts:279-435,646; lib/host/session-access.js:916-939,1136', 'Do not inspect live objectives or mutate automatic continuation');
family('goals', 'ui-goal activation source')('get', [agent], 'reader of direct agentId', 'Outside target reads and writes; no enterprise reader decision on the live goal', goalSource, target);
for (const [method, wires, implementation] of [['create', [agent, 'request'], 'remoteExportCreate'], ['edit', [agent, 'ref', 'request']],
  ['pause', [agent, 'ref']], ['resume', [agent, 'ref']], ['complete', [agent, 'ref']], ['clear', [agent, 'ref']]]) {
  const consumer = ['create', 'complete'].includes(method) ? 'No direct call in ui-goal/src/client/index.ts:122-150' : 'ui-goal/src/client/index.ts:135-150';
  family('goals', consumer)(method, wires, 'writer of direct agentId', 'write set checks fieldOf(agentId) or returns not-session-owner; request alias takes precedence and absent target abstains', goalSource, target, implementation);
}
const presets = family('agentPresets', 'ui-agent-preset section-store and seat-store');
const presetSource = source('preset/agent-preset-registry/src/index.ts:236-270,366-408', 'Avoid extracting deployment declarations or changing live composition');
presets('list', [], 'Host preset selection catalog', 'Returns roster and default; no enterprise restriction or explicit shared-catalog decision', presetSource, uncertain, 'remoteExportList');
presets('read', ['agentPreset'], 'Host declaration by agentPreset', 'Provider checks existence, not authority to view plugin configuration YAML', presetSource, host, 'readDocument');
presets('composed', [agent], 'reader of direct agentId', 'Live composition read outside enterprise target reads', presetSource, target, 'remoteComposedPreset');
presets('select', [agent, 'agentPreset'], 'writer of direct agentId', 'Policy looks for sessionId, not agentId; abstains on canonical args. Provider turn lock is not writer authority', presetSource, target);
family('agentTeams', 'ui-agent-team')('setEnabled', [agent, 'enabled'], 'writer of direct agentId', 'Root team selection is not in enterprise target writes', source('team/agent-team/src/index.ts:111', 'Would change live team tools'), target);
const permission = family('permissionPresets', 'ui-permission-presets');
permission('catalog', [], 'Host process permission catalog', 'Process-level declarations, not live session settings; no explicit enterprise sharing decision', source('interaction/permission-presets/src/index.ts:322', 'Avoid extracting deployment permission policy'), uncertain);
permission('set', ['request'], 'writer of request.sessionId', 'Provider requires a live session, but target writes omit preset changes', source('interaction/permission-presets/src/index.ts:348-388', 'Would change sandbox and approval settings'), target, 'setPreset');
const sub = family('subagents', 'ui-subagent');
const childSource = source('subagent/subagent/src/index.ts:488,541,563; lib/host/session-access.js:1135', 'Do not prompt, reconfigure or interrupt a child');
sub('prompt', ['request'], 'current writer for request.childSessionId', 'Writes precede reads; fieldOf(parentSessionId) neither derives nor binds the child and can abstain', childSource, resource);
sub('interruptByUser', ['childSessionId'], 'current writer for direct childSessionId', 'Write policy seeks parentSessionId, not verified child ownership; idle no-op is not denial', childSource, resource);
sub('selectModelByUser', ['request'], 'current writer for request.childSessionId', 'No enterprise writer or parent binding; provider model validation is separate', childSource, resource);
family('job', 'api/job-controller client service:124 and ui-jobs', 'jobController')('kill', ['request'], 'writer of request.sessionId owning request.jobId', 'jobs.get checks job against supplied session or job/not-found, not that principal can write that session', source('api/job-controller/src/index.ts:112-129', 'Would stop real work'), resource);

const panel = family('dynamicCordisRunner', 'extensions/ui-cordis/src/client/index.ts:47-58');
const runner = family('dynamicCordisRunner', 'extensions/cordis-client-runner/src/client/index.ts:191-272');
const dynamic = line => source(`extensions/cordis-host-runner/src/index.ts:${line}; lib/host/session-access.js:1136`, 'No dynamic code exposure, execution or activation changes during inventory');
panel('inventory', [], 'reader of each row.agentId', 'projectIndexRead preserves only readable rows in native order', focused('fetch-access dynamic inventory projection after revocation'));
const agentWrite = 'Writer check can prefer request.agentId or abstain; ';
for (const method of ['stopFromPanel', 'undefineFromPanel']) {
  panel(method, [agent, 'pluginId'], 'direct agentId writer and owned pluginId', agentWrite + 'provider checks plugin ownership by agent', dynamic('253,506'), target);
}
runner('getClientCode', [agent, 'pluginId', 'pluginRunId'], 'reader of direct agentId and active run', 'Provider checks owned plugin and run; read policy accepts competing agent alias or abstains', dynamic(410), target);
for (const method of ['reportClientGuardFailure', 'reportRenderFailure']) {
  runner(method, [agent, 'pluginId', 'pluginRunId', 'failure'], 'direct agentId writer and active run', agentWrite + 'run-specific failure reporting is not principal authorization', dynamic('711,745'), target);
}
runner('resolveInspectQuery', ['agentId', 'requestId', 'resolution'], 'direct JSON agentId writer for requestId', agentWrite + 'inspect registry checks pending query against supplied ID', dynamic(538), target);
runner('runHostHalf', [agent, 'pluginId', 'packageId', 'mode', 'requestId', 'approveFutureVersions'], 'direct agentId writer and matching plugin plan', agentWrite + 'resolvePlan checks ownership and optional pending approval', dynamic(351), target);
runner('settleUserRun', [agent, 'pluginId', 'resolution'], 'direct agentId writer for pluginId', agentWrite + 'provider checks owned plugin before settlement', dynamic(464), target);
runner('resolveRequestRun', ['requestId', 'resolution'], 'writer for pending requestId', 'Provider checks pending run or accepted:false; no agentId on wire for writer policy and no trusted derivation', dynamic(439), resource);
runner('invoke', ['pluginId', 'pluginRunId', 'method', 'args'], 'writer for the active plugin run', 'Provider rejects stale runs but enterprise policy expects absent agentId, not run ownership', dynamic(768), resource);
runner('syncInspectManifest', ['providers'], 'Host inspect directory', 'Replaces process mirror without enterprise management decision', dynamic(524), host);

const device = family('deviceHub', 'host/device-hub/src/client/index.ts:41-104');
const deviceSource = line => source(`host/device-hub/src/index.ts:${line}`, 'Do not collect devices, submit identifying evidence or revoke credentials');
device('list', [], 'Host device directory', 'Owner Peer test or owner-required; all enterprise roles have owner Peers, not a directory grant', deviceSource(605), host);
family('deviceHub', 'remote-connection/src/client/index.ts:64 disabled by enterprise patch')('requestLogout', ['deviceId'], 'current device acting on another deviceId', 'Requires identified device distinct from target; no enterprise authority established for issuer revocation', deviceSource(244), host);
device('reportBrowserDetails', ['details'], 'same Peer and active interactive login', 'Requires login binding, answer interactions and presence or unbound/browser-report-unavailable; updates only that binding', deviceSource(688));
device('reportRecognition', ['source', 'evidence'], 'same Peer and configured recognition source', 'Bound Peer, matching source, verifier and unchanged binding required; unbound or recognition-unavailable otherwise', deviceSource(713));
family('deepseekChatImport', 'account/deepseek-chat-import/src/client/mount.ts:107,139,165')('limits', [], 'Host import limits and account availability', 'Provider owner-only check does not distinguish enterprise roles; not the refused account/archive Fetch routes', source('account/deepseek-chat-import/src/index.ts:155', 'Do not probe Host account availability or import data'), host);

const settings = family('settings', 'ui-settings and first-run Preview Notice', 'settingsController');
const credentials = family('credentials', 'ui-settings-models store', 'credentialsController');
const models = family('models', 'ui-settings-models', 'modelController');
const config = packed('rc1-fetch checkWebSettings, checkColdSettings and browser new member');
const configDenied = 'Mounted and shared carriers refuse deployment writes with private 403 before dispatch';
settings('describe', [], 'all authenticated accounts', 'Mounted read-only redacted view with Peer-local notice; shared handler refuses', config);
settings('mutate', ['ns', 'ops', 'expectedRevision'], 'current Peer, exact ui-settings-general notice at current revision', 'Only noticeArgs acknowledgement changes Peer view, not deployment revision; other mutations refused', config);
settings('update', ['ns', 'patch', 'expectedRevision'], 'Host settings patch', configDenied, config);
settings('replace', ['ns', 'section', 'expectedRevision'], 'Host settings replacement', configDenied, config);
settings('openSettingsDocument', [], 'Host document opener', 'Private 403 on both carriers, including loopback', focused('fetch-access blocked Host methods'));
credentials('describe', ['refs'], 'all authenticated accounts, bounded refs', 'Mounted configured and writable:false only; shared handler refuses', config);
credentials('set', ['ref', 'value'], 'Host credential ref write', configDenied, config);
credentials('unset', ['ref'], 'Host credential ref removal', configDenied, config);
models('catalog', [], 'all authenticated accounts', 'Mounted projected model catalog; shared handler refuses', config);
models('initializeDefaultModel', [], 'Host default initialization', configDenied, config);
const llm = family('llm', 'ui-settings-models/src/client/store.ts:269-270 and operations.ts:93');
const providerSource = source('llm/llm/src/index.ts:465,537,625; lib/host/session-access.js:1004', 'Avoid interrogating configured providers or collecting route metadata');
llm('listProviders', [], 'registered Host model routes', 'Outside projected models/catalog; no explicit sharing decision for registered adapters', providerSource, uncertain);
llm('listConfigurableProviders', [], 'including dormant provider declarations', 'Outside settings redaction; no explicit sharing decision for configurable provider metadata', providerSource, uncertain);
llm('discoverModels', ['settingsNs', 'request'], 'draft provider network access', 'No enterprise deployment check before provider interrogation', providerSource, host, 'remoteDiscoverModels');
family('web', 'ui-settings-web-search')('listProviders', [], 'registered search and fetch providers', 'Unfiltered picker roster outside shared settings projections; sharing decision unverified', source('web/web/src/index.ts:174; lib/host/session-access.js:1004', 'Avoid collecting search deployment metadata'), uncertain);

const hostRefusal = 'isBlockedHostEndpoint: private 403 before policy and gateway for all roles, including loopback';
const hostTest = focused('fetch-access blocked Host methods; packed rejectHostCapabilities samples');
const terminal = family('terminal', 'ui-sidebar-terminal', 'terminalController');
for (const [method, wires] of [['environment', [agent]], ['shells', [agent]], ['list', ['sessionId']], ['create', [agent, 'request']],
  ['rename', [agent, 'id', 'title']], ['handBack', [agent, 'id', 'confirmed']], ['close', [agent, 'id']]]) {
  terminal(method, wires, 'Host terminals, regardless of session ownership', hostRefusal, hostTest);
}
const workspaceFiles = family('workspaceFiles', 'ui-sidebar-files and ui-sidebar-documentpreview');
for (const [method, wires] of [['list', [files, 'path']], ['read', [files, 'path', 'range']], ['readBytes', [files, 'path', 'options']],
  ['stat', [files, 'path']], ['search', [files, 'request']]]) {
  workspaceFiles(method, wires, 'Host filesystem, irrespective of workspaceFileScopeId', hostRefusal, hostTest);
}
const desktop = family('desktopFiles', 'ui-file-actions; ui-open-in-app disabled by cordis.patch.yml');
desktop('canOpen', [], 'Host desktop capability', hostRefusal, hostTest);
for (const method of ['applications', 'open']) desktop(method, ['request'], 'Host desktop application access', hostRefusal, hostTest);
outside('session/openWorkspacePath', 'absent', 'Reserved carrier refusal, not in dsh-api-session-controller ./typert', 'Host desktop path', hostRefusal, hostTest);
const reference = packed('rc1-fetch rejectReferenceAccess and defaultReferences');
family('fileReferences', 'ui-reference disabled by cordis.patch.yml')('list', [agent, 'query'], 'Host file completion for agentId', hostRefusal, reference, null, 'remoteList');
outside('sessionReferenceResolver/candidates', 'absent', 'session-reference and ui-reference disabled by cordis.patch.yml', 'session discovery', hostRefusal, reference);
const pluginWires = {
  listBundles: ['options'], listPlugins: [], listVersionExemptions: [], registries: [], inspect: ['spec', 'options'],
  listVersions: ['name', 'options'], readBundleDetail: ['name', 'language', 'options'], waitForInstall: ['requestId'],
  setVersionExemption: ['packageVersion', 'runtimeVersion', 'enabled', 'acceptRisk'], setPluginEnabled: ['id', 'enabled'],
  setBundleEnabled: ['name', 'enabled'], installBundle: ['spec', 'options'], updateBundle: ['name', 'version', 'options'],
  removeBundle: ['name'], cancelInstall: ['requestId'], list: [], act: [agent, 'cardId', 'verb', 'payload'], describe: [agent, 'cardId'],
};
const pluginTest = packed('rc1-fetch rejectPluginAccess full matrix');
for (const [namespace, methods] of Object.entries(pluginMethods)) {
  const consumer = 'ui-plugin-manager and recommendation/card controls disabled by cordis.patch.yml';
  for (const method of methods) {
    if (namespace === 'pluginRegistryProbe' && method === 'fastest') {
      outside('pluginRegistryProbe/fastest', 'absent', consumer, 'Host registry selection', hostRefusal, pluginTest);
    } else {
      family(namespace, consumer)(method, pluginWires[method], 'Host profile inventory, management and card actions', hostRefusal, pluginTest);
    }
  }
}

// No pluginMarket Host row in base/web-app. The browser contribution alone
// does not register it or put setIndexes(urls) behind the pluginManager gate.
const schedule = family('schedule', 'ui-schedule task manager');
const taskSource = source('schedule/schedule/src/index.ts:394-585; lib/host/session-access.js:1004', 'Do not enumerate, schedule, deliver or modify real Host tasks');
schedule('catalog', [], 'all Host tasks', 'Unbounded catalog, no enterprise session projection', taskSource, host);
schedule('history', ['request'], 'Host task request.id and cursor', 'Provider bounds page size and checks task, not reader of delivery sessions', taskSource, host, 'remoteHistory');
schedule('create', ['request'], 'Host task and optional request.target', 'Human remote creation, no enterprise authority for task or future destination', taskSource, host, 'remoteCreate');
schedule('edit', ['request'], 'Host task request.id and patch/delete', 'Revision conflict check is not enterprise authorization for edits or retargeting', taskSource, host, 'remoteEdit');
schedule('run', ['request'], 'Host task request.id', 'Delivery admission checks timing and archived target, not enterprise writer', taskSource, host);
schedule('deleteInactive', [], 'all ended Host tasks', 'Bulk deletion has no per-principal task decision', taskSource, host);
schedule('deliveryLimits', [], 'Host scheduler limits', 'No task activation but no explicit sharing decision for scheduler configuration', taskSource, uncertain);
const taskApi = family('schedule', 'No default call in ui-schedule; ScheduleCatalogAction uses list as access key');
taskApi('list', ['request'], 'Host-wide task page', 'Active filter and pagination are not principal projections', taskSource, host, 'remoteList');
taskApi('view', ['request'], 'Host task request.id', 'Returns task or schedule_not_found without an enterprise task decision', taskSource, host);
const account = family('account', 'ui-settings-account', 'deepseekAccount');
const notifications = family('account', 'ui-account-notifications', 'deepseekAccount');
const accountSource = source('account/deepseek-account/src/index.ts:213-329,554-669; lib/host/session-access.js:1004', 'Do not inspect a deployment account, contact Platform or start OAuth');
const platform = 'Host Platform account, not the enterprise login';
family('account', 'No default direct call; ui-settings-account/src/client/index.ts:114 uses watch', 'deepseekAccount')(
  'getState', [], platform, 'Stored presence and sign-in attempt, no enterprise account scope', accountSource, host);
account('getProfile', ['client'], platform, 'Platform identity query not scoped to enterprise principal', accountSource, host);
account('getBalance', ['client'], platform, 'Wallet query not scoped to enterprise principal', accountSource, host);
account('hasRunningAccountTasks', [], platform, 'Pre-signout work check has no enterprise task filter', accountSource, host);
account('startSignIn', ['client', 'callbackOrigin', 'loginSource'], platform, 'Starts or joins Host authorization without enterprise deployment grant', accountSource, host);
account('cancelSignIn', ['attemptId'], platform, 'Named sign-in attempt check is not enterprise account authority', accountSource, host);
account('signOut', ['client'], platform, 'Removes Host grant, not enterprise logout; no deployment grant check', accountSource, host);
notifications('getNotifications', ['client'], platform, 'Unconsumed Platform feed, no enterprise projection', accountSource, host);
notifications('getNotificationContent', ['id', 'client'], platform, 'Notification by id including consumed content, no enterprise projection', accountSource, host);
notifications('reportNotificationEvent', ['id', 'event', 'client'], platform, 'Backend consumption event without enterprise account authority', accountSource, host);
const connector = family('connectorAccounts', 'ui-connector-account');
const connectorSource = source('client/ui-connector-account/src/index.ts:135-162; lib/host/session-access.js:1004', 'Do not initiate or interrupt connector authentication');
connector('start', ['key', 'operation'], 'Host connector key', 'Registry checks account and operation, not enterprise authority to start it', connectorSource, host);
connector('cancel', ['key', 'id'], 'Host connector key and operation id', 'Provider checks cancellable phase, not enterprise authority to cancel it', connectorSource, host);
const mcp = family('mcpManager', 'No default management caller; experimental/client-ui-connectors not in web-app');
const mcpSource = source('mcp/mcp-manager/src/index.ts:263-290; lib/host/session-access.js:1004', 'Do not contact or manage live servers');
mcp('probe', ['name'], 'Host server by name', 'No enterprise deployment check before management probe', mcpSource, host, 'probeFromClient');
mcp('restart', ['name'], 'Host server by name', 'No enterprise deployment check before server replacement', mcpSource, host);
const office = family('officeKit', 'ui-sidebar-documentpreview/src/client/office/index.ts:85,108');
office('generation', [], 'Host rendering generation', 'Cache generation, not a file read; no explicit enterprise sharing decision', source('document/office-kit/src/index.ts:421', 'Avoid probing the deployment converter'), uncertain, 'getGeneration');
office('render', [files, 'path', 'priority'], 'reader of workspaceFileScopeId and authorized file path', 'Provider calls readBytes and stat in process; no enterprise reader check on the session ID and not covered by workspaceFiles refusal', source('api/workspace-files/src/index.ts:249; document/office-kit/src/index.ts:406-438', 'Would open and convert a Host file'), target);
