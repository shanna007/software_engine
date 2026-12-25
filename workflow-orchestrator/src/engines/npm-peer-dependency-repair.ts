import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export interface NpmPeerRepairResult {
  readonly detected: boolean;
  readonly repaired: boolean;
  readonly packageName?: string;
  readonly previousRange?: string;
  readonly requiredRange?: string;
  readonly peerOwner?: string;
  readonly reason: string;
}

interface PeerConflict {
  readonly packageName: string;
  readonly requiredRange: string;
  readonly peerOwner: string;
  readonly peerOwnerVersion: string;
  readonly optional: boolean;
}

const PEER_CONFLICT_PATTERN =
  /(?:^|\s)peer(Optional)?\s+(@[^/\s]+\/[^@\s]+|[^@\s]+)@(?:"([^"]+)"|'([^']+)'|([^\s]+))\s+from\s+(@[^/\s]+\/[^@\s]+|[^@\s]+)@([^\s]+)/i;

function parsePeerConflict(output: string): PeerConflict | null {
  const matches = [...output.matchAll(new RegExp(PEER_CONFLICT_PATTERN.source, 'gim'))];
  const conflicts = new Map<string, PeerConflict>();
  for (const match of matches) {
    const optional = Boolean(match[1]);
    const packageName = match[2];
    const requiredRange = match[3] ?? match[4] ?? match[5];
    const peerOwner = match[6];
    const peerOwnerVersion = match[7];
    if (!packageName || !requiredRange || !peerOwner || !peerOwnerVersion) continue;
    const conflict = {packageName, requiredRange: requiredRange.trim(), peerOwner, peerOwnerVersion, optional};
    conflicts.set(packageName + '\u0000' + conflict.requiredRange + '\u0000' + peerOwner, conflict);
  }
  return conflicts.size === 1 ? [...conflicts.values()][0]! : null;
}

// Deliberately support only ordinary numeric semver comparator ranges. Tags,
// URLs, git/workspace protocols, unions and wildcard ranges need human/agent
// judgment and must never be copied from untrusted npm output into a manifest.
function isSafePeerRange(range: string): boolean {
  const tokens = range.trim().split(/\s+/);
  return tokens.length > 0 && tokens.every(token =>
    /^(?:\^|~|>=|>|<=|<|=)?v?\d+(?:\.\d+|\.x|\.X|\.\*){0,2}$/.test(token),
  );
}

/**
 * Repairs one unambiguous npm ERESOLVE peer conflict when the conflicting
 * package is already a direct project dependency. The peer range is copied
 * only after strict validation; npm install must still resolve and verify the
 * complete dependency tree before the deterministic gate can pass.
 */
export function repairNpmPeerDependencyConflict(
  worktreePath: string,
  output: string,
): NpmPeerRepairResult {
  if (!/npm\s+error\s+code\s+ERESOLVE|ERESOLVE\s+unable\s+to\s+resolve/i.test(output)) {
    return {detected: false, repaired: false, reason: '未检测到 npm ERESOLVE。'};
  }

  const conflict = parsePeerConflict(output);
  if (!conflict) {
    return {
      detected: true,
      repaired: false,
      reason: '检测到 ERESOLVE，但无法唯一识别冲突的 peer dependency；保留原始失败，不自动猜测版本。',
    };
  }
  if (!isSafePeerRange(conflict.requiredRange)) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: `peer 版本范围“${conflict.requiredRange}”不是受支持的简单 semver 范围，不能安全自动写入。`,
    };
  }

  if (conflict.optional) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: `检测到 peerOptional 冲突：${conflict.peerOwner}@${conflict.peerOwnerVersion} 声明可选 peer ${conflict.packageName}@${conflict.requiredRange}，与当前项目安装的 peer 版本不兼容。不能反向降级项目的 ${conflict.packageName}；应升级 ${conflict.peerOwner} 到明确支持当前 peer 主版本的版本，并重新生成 package-lock.json 后重试。`,
    };
  }

  const manifestPath = join(worktreePath, 'package.json');
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: `无法读取有效 package.json：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const sections = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
  const declarations = sections.flatMap(section => {
    const values = manifest[section];
    return values && typeof values === 'object' && !Array.isArray(values) &&
      Object.hasOwn(values, conflict.packageName)
      ? [{section, values: values as Record<string, unknown>}]
      : [];
  });
  if (declarations.length !== 1) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: declarations.length === 0
        ? `冲突包 ${conflict.packageName} 不是项目直接依赖；不自动修改传递依赖。`
        : `冲突包 ${conflict.packageName} 在多个依赖分组重复声明；不自动选择修改位置。`,
    };
  }

  const declaration = declarations[0]!;
  const previousRange = declaration.values[conflict.packageName];
  if (typeof previousRange !== 'string' ||
      !/^(?:\^|~|>=|>|<=|<|=)?v?\d+(?:\.\d+|\.x|\.X|\.\*){0,2}(?:\s+(?:\^|~|>=|>|<=|<|=)?v?\d+(?:\.\d+|\.x|\.X|\.\*){0,2})*$/.test(previousRange.trim())) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: `当前声明“${String(previousRange)}”不是普通 semver 范围；不覆盖别名、工作区或自定义来源。`,
    };
  }

  const previousMajor = /(?:^|[<>=~^v\s])v?(\d+)/.exec(previousRange.trim())?.[1];
  const requiredMajor = /(?:^|[<>=~^v\s])v?(\d+)/.exec(conflict.requiredRange.trim())?.[1];
  if (previousMajor && requiredMajor && previousMajor !== requiredMajor) return {
    detected: true, repaired: false, packageName: conflict.packageName, previousRange, requiredRange: conflict.requiredRange,
    peerOwner: conflict.peerOwner, reason: `peer 冲突要求跨主版本升级 ${conflict.packageName}（${previousMajor} → ${requiredMajor}）；自动修复禁止跨主版本升级，已停止重试。`,
  };
  if (previousRange.trim() === conflict.requiredRange) {
    return {
      detected: true,
      repaired: false,
      packageName: conflict.packageName,
      previousRange,
      requiredRange: conflict.requiredRange,
      peerOwner: conflict.peerOwner,
      reason: 'package.json 已声明相同 peer 范围；重复冲突需要进一步人工/Agent 诊断。',
    };
  }

  declaration.values[conflict.packageName] = conflict.requiredRange;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return {
    detected: true,
    repaired: true,
    packageName: conflict.packageName,
    previousRange,
    requiredRange: conflict.requiredRange,
    peerOwner: conflict.peerOwner,
    reason: `已将 ${declaration.section}.${conflict.packageName} 从 ${previousRange} 调整为 peer 要求 ${conflict.requiredRange}（来自 ${conflict.peerOwner}）；接下来必须重新执行 npm install 并通过完整门禁。`,
  };
}
