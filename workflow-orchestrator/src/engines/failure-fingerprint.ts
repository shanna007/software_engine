import {createHash} from 'node:crypto';

function stableDiagnosticLines(output: string): string[] {
  const text = output
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\r/g, '');
  const diagnostics: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const ts = /^(.+?)\(\d+,\d+\):\s*error\s+(TS\d+):\s*(.*)$/i.exec(line);
    if (ts) {
      diagnostics.push(`ts|${ts[1]!.replace(/\\/g, '/').toLowerCase()}|${ts[2]!.toUpperCase()}|${ts[3]!.replace(/\s+/g, ' ').trim().toLowerCase()}`);
      continue;
    }
    const integrity = /^\[PROJECT_INTEGRITY\]\s*(\{.*\})$/i.exec(line);
    if (integrity) {
      try {
        const item = JSON.parse(integrity[1]!) as {category?: string; path?: string; relatedPath?: string};
        diagnostics.push(`integrity|${item.category ?? ''}|${item.path ?? ''}|${item.relatedPath ?? ''}`.toLowerCase());
        continue;
      } catch { /* retain the normalized source line below */ }
    }
  }
  if (diagnostics.length > 0) return [...new Set(diagnostics)].sort();

  return [...new Set(text.split('\n')
    .map(line => line.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(line => line && !/^at\s/.test(line) &&
      !/^\(node:\d+\)/.test(line) &&
      !/^duration(ms|sec)?\s*[:=]/.test(line)))].sort();
}

/** Stable identity for a failure, independent of timestamps and output ordering. */
export function createFailureFingerprint(output: string): string {
  const canonical = stableDiagnosticLines(output).join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * A retry is a no-op only when both the normalized failure and the complete
 * worktree diff are unchanged. Changed source/config files therefore earn a
 * fresh validation attempt even when the same diagnostic remains.
 */
export function isNoOpFailureRetry(
  previousFingerprint: string,
  currentFingerprint: string,
  previousPatch: string,
  currentPatch: string,
): boolean {
  return previousFingerprint === currentFingerprint && previousPatch === currentPatch;
}
