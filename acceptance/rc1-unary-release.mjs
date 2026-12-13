// Run after focused and packed acceptance. This only checks recorded holds.
try {
  const { unaryPolicy } = await import('./rc1-release-gate.mjs');
  const { code, lines } = await unaryPolicy();
  console.log(lines.join('\n'));
  process.exitCode = code;
} catch {
  // Invalid data and module initialization failures are not policy holds.
  console.error('invalid-register');
  process.exitCode = 1;
}
