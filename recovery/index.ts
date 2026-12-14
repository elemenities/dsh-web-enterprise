// The public root is a discovery seat for ./client. Only the patch's Host
// subpaths own services; instantiating them here would double-register them.
export default { apply(): void {} };
