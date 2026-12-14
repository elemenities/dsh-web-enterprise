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
  admin: ['sessionAccessRemote/workspaceCreationScopes', 'credentials/describe', 'authAdmin/createUser',
    'authAdmin/permissions', 'authAdmin/roles', 'authAdmin/updateRole', 'llm/listProviders', 'llm/listConfigurableProviders'],
  outsider: ['sessionAccessRemote/workspaceCreationScopes'],
  owner: ['sessionAccessRemote/workspaceCreationScopes', 'sessionAccessRemote/beginWorkspaceCreation',
    'sessionAccessRemote/cancelWorkspaceCreation', 'sessionAccessRemote/sessionAccess', 'sessionAccessRemote/library',
    'directoryPicker/list', 'workspace/create', 'session/attachment', 'commands/list'],
  reader: ['sessionAccessRemote/workspaceCreationScopes', 'sessionAccessRemote/library',
    'sessionAccessRemote/sessionAccess', 'session/attachment'],
  'new member': ['settings/describe', 'settings/mutate', 'credentials/describe', 'llm/listProviders', 'llm/listConfigurableProviders'],
};

export const unaryCases = [];
const packed = reference => ({ kind: 'packed', reference });
const focused = reference => ({ kind: 'focused', reference });
const source = (reference, reason) => ({ kind: 'source', reference, reason });
const hostRefusal = 'isBlockedHostEndpoint: private 403 on both carriers before Fetch, policy and gateway for all roles';
const hostTest = focused('fetch-access blocked Host methods; packed rejectHostCapabilities samples');
const scopedRead = 'Current reader of the canonical target through delivery or session-not-readable';
const scopedWrite = 'Current sole writer of the canonical target through delivery or not-session-owner';
const scopedTest = focused('admission canonical authority matrix; fetch-access mounted unary targets and shared refusals');
const boundReads = packed('rc1-sessions checkBoundOperations: personal, group, reader, outsider and audit');
const display = packed('rc1-fetch checkWebCatalogs and fetch-access display projections');
const deployment = packed('rc1-fetch rejectDeployment: inert web requests and focused carrier matrix');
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
admin('changeOwnPassword', ['current', 'next'], 'acting principal only', 'Verify current password, revoke all logins and acknowledge completion without returning account data', packed('admission: bad password, rotation, two logins invalidated and new login'));
const roleEdit = packed('browser admin: unassigned role edit preserves hidden legacy permissions');
admin('roles', [], users, 'requirePermission before returning role views; forbidden otherwise', roleEdit);
admin('permissions', [], roles, 'requirePermission before returning the closed permission catalog', roleEdit);
admin('createRole', ['label', 'permissions'], roles, 'requirePermission before creating a custom role or returning a validation error', roleEdit);
admin('updateRole', ['roleId', 'patch'], `${roles} on roleId`, 'requirePermission before changing the role label or grants', roleEdit);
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
  'myShares', [], 'creator and current reader of group-shared ledger', 'Removed creators lose the row; derive writable from live access',
  packed('checkVisibility: reader-created share before removal, after removal, regrant and restart'));
const access = family('sessionAccessRemote', 'lib/client.js:12976,13049,13112-13124 sidebar, library and picker', 'sessionAccessRemote', 'src');
access('sessionAccess', ['sessionId'], 'direct sessionId, current reader', scopedRead, packed('checkReads, checkForks and browser reader'));
access('library', [], 'current principal’s visible group sessions', 'libraryRows filters live and cold sessions; prefers live titles', packed('checkVisibility and persisted mixed library'));
access('workspaceCreationScopes', [], 'current writable groups', 'requirePrincipal; no personal or admin audit scopes in picker', packed('browser admin, outsider, owner and reader'));
access('beginWorkspaceCreation', ['scopeId'], 'acting account and writable group scopeId', 'provider reserves the group or returns workspace-create-rejected', packed('groupWorkspace and browser owner reservation recovery'));
access('cancelWorkspaceCreation', [], 'acting account reservation', 'provider cancels own pending choice, not another account’s reservation', packed('browser owner interrupted create and retry'));

const workspace = family('workspace', 'api/workspace-controller client and ui-workspace', 'workspaceController');
const manage = 'non-admin group owner of request.workspaceId';
workspace('create', ['request'], 'writable scope and request.path', 'Five-minute ready selection or explicit scope, then assignment and visible row only', packed('groupWorkspace and browser owner adoption'));
workspace('rename', ['request'], manage, 'Require management and project nested session IDs', packed('liveCreates workspace rename'));
workspace('delete', ['request'], manage, 'Check before deletion; return only a deletion receipt', scopedTest);
workspace('insertBefore', ['request'], manage, 'Require management of both workspaces and filter returned registry order', scopedTest);
workspace('initializeDefault', [], 'Host default workspace initialization', hostRefusal, deployment);
workspace('insertSessionBefore', ['request'], 'writer of request.sessionId', 'Require writable workspace, member row and readable in-row anchor, project result', scopedTest);
for (const method of ['archiveSession', 'unarchiveSession', 'pinSession', 'unpinSession']) {
  workspace(method, ['request'], 'writer of request.sessionId', `${scopedWrite}; filter registry-wide session IDs`, boundReads);
}
workspace('archiveAllSessions', ['request'], 'bulk archive without individual writer binding', hostRefusal, deployment);
const picker = family('directoryPicker', 'ui-directory-picker-browse/native', 'directoryPickerController');
const pickerGuard = 'Carrier requires both a loopback socket and loopback Host; forwarded headers cannot grant access';
picker('list', ['path'], 'loopback directory listing', pickerGuard, packed('browser owner directory picker; fetch-access mounted picker'));
picker('pick', [], 'loopback OS chooser', pickerGuard, focused('fetch-access mounted picker; dispatch harness avoids launching native UI'));
picker('createDirectory', ['path', 'name'], 'loopback directory creation', pickerGuard, focused('fetch-access mounted picker; no native directory write'));

const session = family('session', 'api/session-controller client, sidebar and conversation', 'sessionController');
session('list', ['_request'], 'current principal, visible sessions', 'Project live access fields and recheck returned rows through delivery', packed('checkVisibility live, removed and cold'));
session('search', ['request'], 'unscoped native limit and metadata', hostRefusal, packed('checkVisibility denies title and content search before dispatch'));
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
session('selectModel', ['request'], 'current writer of source request.sessionId', 'Recheck writer; session controller has no profile editor for default persistence', packed('rejectWrites and checkRegistrations native selection editor isolation'));
for (const method of ['rename', 'fork', 'prompt', 'updateQueue', 'cancel']) {
  session(method, ['request'], 'current writer of source request.sessionId', 'Recheck source at dispatch; commit the actual fork child with its original scope before delivery', packed('rejectWrites, alias probes, owner rename, forkImages and checkForks'));
}
family('fileUploads', 'client-file-upload')('upload', [agent, 'request'], 'current direct agentId writer; request.data and name', 'JSON upload carrier pins writer through dispatch and delivery; receipt or private 403 not-session-owner', packed('writerOperations and rejectOperations'));
family('sessionStatus', 'ui-session-status')('mark', ['sessionId', 'action'], 'reader of direct sessionId', 'canRead or session-not-readable, including missing direct target', focused('admission direct mark policy; packed marked'));
family('userQuestions', 'ui-user-questions/src/client/index.ts:297')('answer', [agent, 'callId', 'answer'], 'writer of direct agentId for pending callId', 'canWrite or session-not-writable; policy abstention is not a successful answer', focused('admission direct answer policy, not event settlement'));
outside('$events/result', 'special', 'api/gateway forwarded events', 'writer and subscribed Peer for clientId, eventId and outcome', 'interceptor and mux.events.answer settle once; foreign/replay remote-access/denied, malformed gateway/bad-request in HTTP 200', packed('rc1-events events settlement controls'));

const commands = family('commands', 'ui-commands slash menu');
commands('list', [agent], 'reader of direct agentId', scopedRead, packed('rejectMalformedCommandTargets, membershipChanges 3-before/removed/restored, persisted 5-owner/reader/admin/outsider'));
commands('execute', [agent, 'line', 'submittedAttachments'], 'writer of direct agentId', scopedWrite, scopedTest);
family('skills', 'ui-skill', 'sessionSkillCatalog')('list', ['request'], 'reader of request.sessionId', scopedRead, boundReads);
for (const id of ['messageFeedback/list', 'messageFeedback/put', 'messageFeedback/delete', 'sessionFeedback/record']) {
  outside(id, 'absent', 'Feedback collection withdrawn', 'Host feedback', hostRefusal, deployment);
}
family('goals', 'ui-goal activation source')('get', [agent], 'reader of direct agentId', scopedRead, boundReads);
for (const [method, wires, implementation] of [['create', [agent, 'request'], 'remoteExportCreate'], ['edit', [agent, 'ref', 'request']],
  ['pause', [agent, 'ref']], ['resume', [agent, 'ref']], ['complete', [agent, 'ref']], ['clear', [agent, 'ref']]]) {
  const consumer = ['create', 'complete'].includes(method) ? 'No direct call in ui-goal/src/client/index.ts:122-150' : 'ui-goal/src/client/index.ts:135-150';
  family('goals', consumer)(method, wires, 'writer of direct agentId', scopedWrite, scopedTest, null, implementation);
}
const presets = family('agentPresets', 'ui-agent-preset section-store and seat-store');
presets('list', [], 'authenticated display catalog', 'Preset names, ordering, default and fixed broken state only', display, null, 'remoteExportList');
presets('read', ['agentPreset'], 'Host declaration by agentPreset', hostRefusal, deployment, null, 'readDocument');
presets('composed', [agent], 'reader of direct agentId', scopedRead, boundReads, null, 'remoteComposedPreset');
presets('select', [agent, 'agentPreset'], 'writer of direct agentId, not deployment defaults', scopedWrite, scopedTest);
family('agentTeams', 'ui-agent-team')('setEnabled', [agent, 'enabled'], 'writer of direct agentId', scopedWrite, scopedTest);
const permission = family('permissionPresets', 'ui-permission-presets');
permission('catalog', [], 'authenticated display catalog', 'Only ordered option names, values and default preset', display);
permission('set', ['request'], 'writer of request.sessionId', scopedWrite, scopedTest, null, 'setPreset');
const sub = family('subagents', 'ui-subagent');
sub('prompt', ['request'], 'unbound child', hostRefusal, deployment);
sub('interruptByUser', ['childSessionId'], 'unbound child', hostRefusal, deployment);
sub('selectModelByUser', ['request'], 'unbound child', hostRefusal, deployment);
family('job', 'api/job-controller client service and ui-jobs', 'jobController')('kill', ['request'], 'unbound native job', hostRefusal, deployment);

const panel = family('dynamicCordisRunner', 'ui-cordis disabled by enterprise patch');
const runner = family('dynamicCordisRunner', 'cordis-client-runner disabled by enterprise patch');
panel('inventory', [], 'reader of each row.agentId', 'Return only readable rows in native order through delivery', focused('fetch-access dynamic inventory projection after revocation'));
for (const method of ['stopFromPanel', 'undefineFromPanel']) panel(method, [agent, 'pluginId'], 'unbound dynamic plugin', hostRefusal, deployment);
runner('getClientCode', [agent, 'pluginId', 'pluginRunId'], 'dynamic code', hostRefusal, deployment);
for (const method of ['reportClientGuardFailure', 'reportRenderFailure']) {
  runner(method, [agent, 'pluginId', 'pluginRunId', 'failure'], 'unbound dynamic run', hostRefusal, deployment);
}
runner('resolveInspectQuery', ['agentId', 'requestId', 'resolution'], 'unbound inspect query', hostRefusal, deployment);
runner('runHostHalf', [agent, 'pluginId', 'packageId', 'mode', 'requestId', 'approveFutureVersions'], 'Host execution', hostRefusal, deployment);
runner('settleUserRun', [agent, 'pluginId', 'resolution'], 'unbound dynamic run', hostRefusal, deployment);
runner('resolveRequestRun', ['requestId', 'resolution'], 'pending requestId', hostRefusal, deployment);
runner('invoke', ['pluginId', 'pluginRunId', 'method', 'args'], 'active plugin run', hostRefusal, deployment);
runner('syncInspectManifest', ['providers'], 'Host inspect directory', hostRefusal, deployment);

const device = family('deviceHub', 'host/device-hub/src/client/index.ts:41-104');
device('list', [], 'Host device directory', hostRefusal, deployment);
family('deviceHub', 'remote-connection disabled by enterprise patch')('requestLogout', ['deviceId'], 'another device login', hostRefusal, deployment);
device('reportBrowserDetails', ['details'], 'device reporting', 'Not an authorized web operation', focused('fetch-access unreviewed siblings'));
device('reportRecognition', ['source', 'evidence'], 'recognition evidence', 'Not an authorized web operation', focused('fetch-access unreviewed siblings'));
family('deepseekChatImport', 'deepseek-chat-import mixed client')('limits', [], 'Host import settings', hostRefusal, deployment);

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
llm('listProviders', [], 'authenticated display catalog', 'Provider ID and name only', display);
llm('listConfigurableProviders', [], 'authenticated Models picker', 'Display metadata and settings key segments only', display);
llm('discoverModels', ['settingsNs', 'request'], 'draft provider network access', hostRefusal, deployment, null, 'remoteDiscoverModels');
family('web', 'ui-settings-web-search')('listProviders', [], 'authenticated display catalog', 'Search and fetch IDs with optional title', display);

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
    if (namespace === 'pluginRecommendations') {
      outside(`${namespace}/${method}`, 'absent', consumer, 'Host profile changes', hostRefusal, pluginTest);
    } else if (namespace === 'pluginRegistryProbe' && method === 'fastest') {
      outside('pluginRegistryProbe/fastest', 'absent', consumer, 'Host registry selection', hostRefusal, pluginTest);
    } else {
      family(namespace, consumer)(method, pluginWires[method], 'Host profile inventory, management and card actions', hostRefusal, pluginTest);
    }
  }
}

// No pluginMarket Host row in base/web-app. The browser contribution alone
// does not register it or put setIndexes(urls) behind the pluginManager gate.
const schedule = family('schedule', 'ui-schedule disabled by enterprise patch');
for (const [method, wires, implementation] of [['catalog', []], ['history', ['request'], 'remoteHistory'],
  ['create', ['request'], 'remoteCreate'], ['edit', ['request'], 'remoteEdit'], ['run', ['request']],
  ['deleteInactive', []], ['deliveryLimits', []], ['list', ['request'], 'remoteList'], ['view', ['request']]]) {
  schedule(method, wires, 'Host scheduler and delivery configuration', hostRefusal, deployment, null, implementation);
}
for (const name of ['getState', 'getProfile', 'getBalance', 'hasRunningAccountTasks', 'startSignIn', 'cancelSignIn',
  'signOut', 'getNotifications', 'getNotificationContent', 'reportNotificationEvent']) {
  outside(`account/${name}`, 'absent', 'Account sign-in withdrawn', 'Host Platform account', hostRefusal, deployment);
}
for (const id of ['connectorAccounts/start', 'connectorAccounts/cancel', 'mcpManager/probe', 'mcpManager/restart']) {
  outside(id, 'absent', 'MCP fleet and connector accounts withdrawn', 'Host connectors', hostRefusal, deployment);
}
const office = family('officeKit', 'ui-sidebar-documentpreview/src/client/office/index.ts:85,108');
office('generation', [], 'Host rendering generation', hostRefusal, deployment, null, 'getGeneration');
office('render', [files, 'path', 'priority'], 'unbound Host file conversion', hostRefusal, deployment);
