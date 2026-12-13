const sequences = new Map([
  ['admin', ['login', 'logout']],
  ['outsider', ['login', 'logout']],
  ['outsider-peer', ['reload']],
  ['owner', ['login', 'logout']],
  ['reader', ['login', 'reload', 'reload', 'reload', 'logout']],
  ['new member', ['login', 'reload', 'logout', 'login', 'logout']],
])
const boot = ['document', 'session', 'dist', 'plugin']
const labels = { login: ['login', ...boot], reload: boot, logout: ['logout'] }

export function createDirectBrowser(role) {
  const sequence = sequences.get(role)
  if (!sequence) throw new Error('direct-browser-order')
  let index = 0
  let active
  const seen = new Set()
  function requireActive(stage) {
    if (!active || active !== stage) throw new Error('direct-browser-order')
  }
  return {
    begin(kind) {
      if (active || index === sequence.length || sequence[index] !== kind) throw new Error('direct-browser-order')
      active = Symbol()
      return active
    },
    record(stage, label, valid) {
      requireActive(stage)
      if (valid !== true || !labels[sequence[index]].includes(label)) throw new Error('direct-browser-response')
      seen.add(label)
    },
    end(stage) {
      requireActive(stage)
      const kind = sequence[index]
      for (const label of labels[kind]) {
        if (!seen.has(label)) throw new Error(`missing-direct-browser ${kind} ${label}`)
      }
      seen.clear()
      active = undefined
      index++
    },
    finish() {
      if (index !== sequence.length) throw new Error(`missing-direct-browser ${sequence[index]}`)
    },
  }
}
