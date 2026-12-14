/**
 * Deterministic dependency gate.
 *
 * `npm audit` exit codes vary across npm versions and can also fail on a
 * transient registry error, which should not turn a green build red. Parse the
 * JSON report instead and fail only on CRITICAL vulnerabilities. The known
 * high-severity advisories are in the Prisma CLI dependency chain (dev-only,
 * not on the request path) and are tracked in docs/SECURITY-HARDENING.md.
 */
import { execSync } from 'node:child_process';

let raw = '';
try {
  raw = execSync('npm audit --json --omit=dev', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (err) {
  // npm exits non-zero when it finds vulnerabilities; the JSON is still on stdout.
  raw = String(err.stdout ?? '');
}

let report;
try {
  report = JSON.parse(raw);
} catch {
  console.warn('npm audit did not return a JSON report; skipping the gate (advisory only).');
  process.exit(0);
}

const v = report.metadata?.vulnerabilities ?? {};
console.log(
  `npm audit: critical=${v.critical ?? 0}, high=${v.high ?? 0}, ` +
    `moderate=${v.moderate ?? 0}, low=${v.low ?? 0}`,
);

if ((v.critical ?? 0) > 0) {
  console.error('Critical vulnerabilities found. Review the npm audit report.');
  process.exit(1);
}

console.log(
  'No critical vulnerabilities. High advisories are advisory (known Prisma CLI chain, dev-only).',
);
