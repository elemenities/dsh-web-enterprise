// Run after focused and packed acceptance. This only checks recorded holds.
try {
  const { validateCases, releaseVerdict } = await import('./rc1-unary.mjs');
  const { unaryCases, roleCases, browserMinimums } = await import('./rc1-unary-cases.mjs');
  validateCases(unaryCases, roleCases, browserMinimums);
  const { code, lines } = releaseVerdict(unaryCases);
  console.log(lines.join('\n'));
  process.exitCode = code;
} catch {
  // Invalid data and module initialization failures are not policy holds.
  console.error('invalid-register');
  process.exitCode = 1;
}
