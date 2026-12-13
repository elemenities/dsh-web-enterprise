// Recorded policy decisions only; this is not a substitute for packed acceptance.
try {
  const { directCases, directVerdict } = await import('./rc1-direct-cases.mjs');
  const { code, lines } = directVerdict(directCases);
  console.log(lines.join('\n'));
  process.exitCode = code;
} catch {
  console.error('invalid-direct-register');
  process.exitCode = 1;
}
