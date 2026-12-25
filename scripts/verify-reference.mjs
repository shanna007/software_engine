import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve, relative} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(resolve(root, 'docs/reference-manifest.json'), 'utf8'));
const localFixes = manifest.localFixes ?? {};
for (const [file, fix] of Object.entries(localFixes)) {
  assert.ok(file in manifest.files, `${file}: local fix must name an existing reference file`);
  assert.ok(fix.reason && (/^[a-f0-9]{64}$/.test(fix.sha256 ?? '') || /^[a-f0-9]{40}$/.test(fix.gitBlobSha ?? '')), `${file}: local fix needs a reason and exact SHA-256 or Git blob SHA`);
}
const additions = manifest.localAdditions ?? {};
for (const [file, entry] of Object.entries(additions)) {
  assert.ok(!(file in manifest.files) && manifest.subsystems.some(dir => file.startsWith(`${dir}/`)), `${file}: invalid addition`);
  assert.ok(entry.reason && (/^[a-f0-9]{64}$/.test(entry.sha256 ?? '') || /^[a-f0-9]{40}$/.test(entry.gitBlobSha ?? '')), `${file}: addition needs a reason and exact SHA-256 or Git blob SHA`);
}
// Reviewed branch-local changes are accepted only when their exact content hash
// and rationale are registered in reference-manifest.json (localFixes/localAdditions).
const failures = [];
for (const [file, expected] of Object.entries({...manifest.files, ...Object.fromEntries(Object.entries(additions).map(([file, entry]) => [file, entry.sha256 ?? entry.gitBlobSha]))})) {
  try {
    const content = readFileSync(resolve(root, file));
    const fix = localFixes[file];
    const addition = additions[file];
    const gitBlobSha = fix?.gitBlobSha ?? addition?.gitBlobSha;
    const actual = gitBlobSha
      ? createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content])).digest('hex')
      : createHash('sha256').update(content).digest('hex');
    const expectedHash = gitBlobSha ?? fix?.sha256 ?? expected;
    if (actual !== expectedHash) {
      failures.push(`${file}: content differs from ${fix || addition ? 'documented local change' : manifest.commit}`);
    }
  } catch (error) { failures.push(`${file}: ${error.code ?? error.message}`); }
}
const ignored = new Set(['node_modules', 'dist', '.orchestrator', 'release', 'tmp', '.git']);
function walk(directory) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (ignored.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.(ts|tsx|mjs|css|html)$/.test(entry.name)) {
      const file = relative(root, path).replaceAll('\\', '/');
      if (!(file in manifest.files) && !(file in additions)) failures.push(`${file}: extra source file not present in reference`);
    }
  }
}
for (const directory of manifest.subsystems) walk(resolve(root, directory));
assert.deepEqual(failures, [], failures.join('\n'));
console.log(`PASS: ${Object.keys(manifest.files).length} reference files checked against ${manifest.commit}, with ${Object.keys(localFixes).length} documented local fixes; ${Object.keys(additions).length} explicitly hashed additions; no unregistered subsystem source files.`);
