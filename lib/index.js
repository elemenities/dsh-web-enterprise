// Root host face: a deliberate no-op plugin. The bundle's substance is
// cordis.patch.yml; the host halves mount through the ./host/* subpath rows,
// and this root row exists so the client roster scan finds exports["./client"].
export default { apply() {} }
