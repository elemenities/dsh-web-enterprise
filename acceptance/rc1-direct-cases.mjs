// Reviewed separately from the runtime snapshot. An open policy question never skips a check.
export const directCases = [
  {
    id: 'login', kind: 'exact', path: '/login', auth: 'anonymous', responder: 'handler',
    evidence: 'mountAuthHttp — escaped POST form with scripting disabled, empty 405 and GET/HEAD redirect', blockers: [],
  },
  {
    id: 'desktop-apps', kind: 'exact', path: '/open-in-app/apps', auth: 'required', responder: 'handler',
    evidence: 'open-in-app/src/index.ts:170 — desktop list refusals', blockers: [],
  },
  {
    id: 'desktop-open', kind: 'exact', path: '/open-in-app/open', auth: 'required', responder: 'handler',
    evidence: 'open-in-app/src/index.ts:226 — targetless desktop open refusals', blockers: [],
  },
  {
    id: 'auth', kind: 'prefix', path: '/api/auth', auth: 'anonymous', responder: 'handler',
    evidence: 'mountAuthHttp — private no-store on session lifecycle, errors and second authority check', blockers: [],
  },
  {
    id: 'api', kind: 'prefix', path: '/api', auth: 'required', responder: 'handler',
    evidence: 'connection-enterprise.js:1145 — carrier admission and missing method', blockers: [],
  },
  {
    id: 'desktop-icon', kind: 'prefix', path: '/open-in-app/icon', auth: 'required', responder: 'handler',
    evidence: 'open-in-app/src/index.ts:187 — desktop icon refusals', blockers: [],
  },
  {
    id: 'plugins', kind: 'prefix', path: '/plugins', auth: 'anonymous', responder: 'resource',
    evidence: 'checkSignedIn and checkInvalidated — authenticated combo and map, private scripts, logout and stale refusals', blockers: [],
  },
  {
    id: 'frontend', kind: 'fallback', path: null, auth: 'dynamic', responder: 'resource',
    evidence: 'checkGuest, checkScript and carrier lifecycle — authenticated shell and dist, private GET/HEAD/304 and withdrawal',
    blockers: [],
  },
  {
    id: 'mux', kind: 'upgrade', path: '/api/remote.mux', auth: 'required', responder: 'handler',
    evidence: 'api/gateway/src/index.ts:262; connection-enterprise.js:922 — mux refusal, ready and revocation', blockers: [],
  },
  {
    id: 'account-callback', kind: 'conditional', path: '/oauth/callback', auth: null, responder: 'middleware',
    evidence: 'Account owner and sign-in adapter withdrawn: provider snapshot, unary absence, rejected initiation and checkRetiredCallbacks on boot and restart', blockers: [],
  },
  {
    id: 'mcp-callback', kind: 'conditional', path: '/mcp/oauth/callback/', auth: null, responder: 'middleware',
    evidence: 'MCP fleet and connector accounts withdrawn: provider snapshot, unary absence, rejected initiation and checkRetiredCallbacks including the 64-hex suffix', blockers: [],
  },
];

const kinds = new Map([
  ['login', 'exact'], ['desktop-apps', 'exact'], ['desktop-open', 'exact'],
  ['auth', 'prefix'], ['api', 'prefix'], ['desktop-icon', 'prefix'], ['plugins', 'prefix'],
  ['frontend', 'fallback'], ['mux', 'upgrade'], ['account-callback', 'conditional'], ['mcp-callback', 'conditional'],
]);
const topics = new Map([
  ['login-method', ['login']], ['sensitive-cache', ['auth', 'frontend']], ['anonymous-content', ['plugins', 'frontend']],
  ['callback-scope', ['account-callback', 'mcp-callback']],
]);
const fields = ['id', 'kind', 'path', 'auth', 'responder', 'evidence', 'blockers'];

function validRoute({ id, kind, path, auth, responder }) {
  if (kind === 'conditional') {
    return auth === null && responder === 'middleware'
      && path === (id === 'account-callback' ? '/oauth/callback' : '/mcp/oauth/callback/');
  }
  if (kind === 'fallback') return path === null && auth === 'dynamic' && responder === 'resource';
  if (typeof path !== 'string' || !/^(?:\/[A-Za-z0-9._~-]+)+$/.test(path) || /\/\.{1,2}(?:\/|$)/.test(path)) return false;
  return responder === (id === 'plugins' ? 'resource' : 'handler')
    && auth === (id === 'login' || id === 'auth' || id === 'plugins' ? 'anonymous' : 'required');
}

function invalid() {
  throw new Error('invalid-direct-register');
}

function data(record, key) {
  const field = Object.getOwnPropertyDescriptor(record, key);
  if (!field || !Object.hasOwn(field, 'value')) invalid();
  return field.value;
}

export function validateDirectCases(rows) {
  if (!Array.isArray(rows) || rows.length !== kinds.size) invalid();
  const ids = new Set();
  const expected = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = data(rows, i);
    if (!row || typeof row !== 'object' || Reflect.ownKeys(row).length !== fields.length) invalid();
    for (const field of fields) data(row, field);
    const { id, kind, path, evidence, blockers } = row;
    if (!kinds.has(id) || kinds.get(id) !== kind || ids.has(id) || !validRoute(row)
      || typeof evidence !== 'string' || !evidence.trim() || !Array.isArray(blockers)) invalid();
    for (let n = 0; n < blockers.length; n++) {
      const topic = data(blockers, n);
      if (!topics.get(topic)?.includes(id) || blockers.indexOf(topic) !== n) invalid();
    }
    ids.add(id);
    if (kind === 'conditional') continue;
    const key = `${kind}:${path ?? ''}`;
    if (expected.has(key)) invalid();
    expected.set(key, row);
  }
  return expected;
}

export function directVerdict(rows) {
  validateDirectCases(rows);
  const lines = [];
  for (const { id, blockers } of [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    for (const topic of [...blockers].sort()) lines.push(`HOLD ${topic} ${id}`);
  }
  return lines.length ? { code: 2, lines } : { code: 0, lines: ['No recorded direct policy blockers'] };
}
