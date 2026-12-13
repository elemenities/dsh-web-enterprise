// Recorded policy decisions only; this is not a substitute for packed acceptance.
try {
  const { directPolicy } = await import('./rc1-release-gate.mjs');
  const { code, lines } = await directPolicy();
  console.log(lines.join('\n'));
  process.exitCode = code;
} catch {
  console.error('invalid-direct-register');
  process.exitCode = 1;
}
