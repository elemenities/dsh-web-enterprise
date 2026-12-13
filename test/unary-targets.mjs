// Expectations from the rc.1 wire contracts, independent of the shipped rule map.
const agent = agentId => ({ agentId });
const session = sessionId => ({ sessionId });
const named = sessionId => ({ request: { sessionId } });
const move = sessionId => ({ request: { sessionId, workspaceId: sessionId === 'mine' ? 'personal' : 'w' } });

export const targets = [
  ...['commands/list', 'goals/get', 'agentPresets/composed'].map(id => [id, agent, true]),
  ['sessionAccessRemote/sessionAccess', session, true],
  ...['skills/list', 'messageFeedback/list'].map(id => [id, named, true]),
  ['commands/execute', id => ({ ...agent(id), line: '/unused', submittedAttachments: [] })],
  ['agentPresets/select', id => ({ ...agent(id), agentPreset: 'minimal' })],
  ['agentTeams/setEnabled', id => ({ ...agent(id), enabled: false })],
  ['goals/create', id => ({ ...agent(id), request: { objective: 'unused' } })],
  ['goals/edit', id => ({ ...agent(id), ref: {}, request: { maxGoalRounds: 1 } })],
  ...['pause', 'resume', 'complete', 'clear'].map(verb => [`goals/${verb}`, id => ({ ...agent(id), ref: {} })]),
  ...['messageFeedback/put', 'messageFeedback/delete', 'sessionFeedback/record', 'permissionPresets/set',
    'workspace/archiveSession', 'workspace/unarchiveSession', 'workspace/pinSession', 'workspace/unpinSession'].map(id => [id, named]),
  ['workspace/insertSessionBefore', move],
];

export function invalidTargets(build) {
  const valid = build('shared');
  const nested = !!valid.request && !valid.agentId;
  const conflict = valid.agentId ? { ...valid, request: { agentId: 'mine' } } : { ...valid, agentId: 'mine' };
  return [{}, [], ...[null, '', '  ', 7, ['shared'], {}].map(build), conflict,
    valid.agentId ? named('shared') : agent('shared'), { args: valid }, { result: { value: valid } },
    { request: { request: { sessionId: 'shared' } } }, ...(nested ? [session('shared')] : [])];
}
