import {type CSSProperties, type ReactElement, useCallback, useEffect, useMemo, useState} from 'react';
import type {
  ApiPreset,
  ApiPresetListPayload,
  ApiPresetProtocol,
  ExtensionCategory,
  ExtensionListPayload,
  ExtensionRunPayload,
  ExtensionRunResult,
  ExtensionSeverity,
  McpServerEntry,
  SkillEntry,
  WorkspaceEntry,
} from '../../../src/shared/types';
import {orchApi} from '../api/client';
import {PlugIcon, SlidersIcon} from '../components/Icons';
import {tr, type UiLang} from '../i18n';

interface ExtensionsViewProps {
  readonly lang: UiLang;
  readonly skills: readonly SkillEntry[];
  readonly mcpServers: readonly McpServerEntry[];
  readonly workspaces: readonly WorkspaceEntry[];
  readonly onRefresh: () => Promise<void>;
}

const CATEGORY_LABEL: Record<ExtensionCategory, string> = {
  verification: '验证',
  quality: '质量',
  documentation: '文档',
  workflow: '流程',
  integration: '集成',
};
const CATEGORY_KEYS: readonly ExtensionCategory[] = [
  'verification',
  'quality',
  'documentation',
  'workflow',
  'integration',
];
const SEVERITY_ORDER: readonly ExtensionSeverity[] = ['blocker', 'major', 'minor', 'info'];
const SEVERITY_LABEL: Record<ExtensionSeverity, string> = {
  blocker: '阻断',
  major: '严重',
  minor: '轻微',
  info: '提示',
};
const SEVERITY_CLASS: Record<ExtensionSeverity, string> = {
  blocker: 'tag tag-red',
  major: 'tag tag-amber',
  minor: 'tag',
  info: 'tag tag-teal',
};
const PROTOCOLS: readonly ApiPresetProtocol[] = [
  'openai-compatible',
  'anthropic-messages',
  'gemini',
  'ollama',
];

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
  gap: 10,
};
const sectionTitleStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 14,
  fontWeight: 700,
  marginBottom: 10,
};
const chipStyle = (active: boolean): CSSProperties => ({
  padding: '4px 10px',
  borderRadius: 999,
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border-card)'}`,
  background: active ? 'var(--accent-soft)' : 'transparent',
  color: active ? 'var(--accent)' : 'var(--text-secondary)',
  fontSize: 11.5,
  cursor: 'pointer',
});

function StatTile({label, value, hint}: {readonly label: string; readonly value: string; readonly hint?: string}): ReactElement {
  return (
    <div style={{padding: '10px 14px', borderRadius: 12, background: 'rgba(255,255,255,0.08)', minWidth: 120}}>
      <div style={{fontSize: 11, opacity: 0.75}}>{label}</div>
      <div style={{fontSize: 22, fontWeight: 700, lineHeight: 1.3}}>{value}</div>
      {hint && <div style={{fontSize: 10.5, opacity: 0.65}}>{hint}</div>}
    </div>
  );
}

function FindingsBlock({result}: {readonly result: ExtensionRunResult}): ReactElement {
  return (
    <div style={{border: '1px solid var(--border-hairline)', borderRadius: 10, padding: '8px 10px', marginTop: 8}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600}}>
        <span style={{color: result.ok ? 'var(--green)' : 'var(--red)'}}>{result.ok ? '✓' : '✗'}</span>
        <span>{result.name}</span>
        <span className="mono" style={{fontSize: 11, color: 'var(--text-muted)'}}>{result.extensionId}</span>
        <span className="tag">{CATEGORY_LABEL[result.category]}</span>
        <span style={{marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)'}}>
          {result.findings.length} 条 · {result.durationMs}ms
        </span>
      </div>
      {!result.ok && (
        <div style={{marginTop: 6, fontSize: 12, color: 'var(--red)'}}>插件执行失败：{result.error}</div>
      )}
      {result.findings.length > 0 && (
        <div style={{marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5}}>
          {result.findings.map((finding, index) => (
            <div key={`${finding.rule}-${index}`} style={{fontSize: 12, lineHeight: 1.5}}>
              <span className={SEVERITY_CLASS[finding.severity]}>{SEVERITY_LABEL[finding.severity]}</span>{' '}
              <span className="mono" style={{fontSize: 11, color: 'var(--text-secondary)'}}>{finding.rule}</span>{' '}
              {finding.path && (
                <span className="mono" style={{fontSize: 11, color: 'var(--text-muted)'}}>
                  {finding.path}{finding.line ? `:${finding.line}` : ''}
                </span>
              )}
              <div style={{color: 'var(--text-primary)'}}>{finding.message}</div>
              {finding.hint && <div style={{fontSize: 11, color: 'var(--text-muted)'}}>提示：{finding.hint}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ExtensionsView(props: ExtensionsViewProps): ReactElement {
  const {lang, skills, mcpServers, workspaces, onRefresh} = props;
  const [extensions, setExtensions] = useState<ExtensionListPayload | null>(null);
  const [presets, setPresets] = useState<ApiPresetListPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [category, setCategory] = useState<'all' | ExtensionCategory>('all');
  const [presetQuery, setPresetQuery] = useState('');
  const [protocol, setProtocol] = useState<'all' | ApiPresetProtocol>('all');
  const [runDir, setRunDir] = useState<string>(workspaces[0]?.rootPath ?? '');
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<ExtensionRunPayload | null>(null);

  const load = useCallback(async () => {
    try {
      const [ext, pre] = await Promise.all([orchApi.getExtensions(), orchApi.getApiPresets()]);
      setExtensions(ext);
      setPresets(pre);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (id: string, enabled: boolean): Promise<void> => {
    setBusyId(id);
    setError(null);
    try {
      const res = await orchApi.toggleExtension(id, enabled);
      setExtensions({pluginsDir: res.pluginsDir, extensions: res.extensions, issues: res.issues, summary: res.summary});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const runAudit = async (): Promise<void> => {
    setRunning(true);
    setError(null);
    try {
      const res = await orchApi.runExtensions({dir: runDir.trim() || undefined});
      setRunResult(res);
      void onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const allExtensions = extensions?.extensions ?? [];
  const filteredExtensions = useMemo(
    () => (category === 'all' ? allExtensions : allExtensions.filter(ext => ext.category === category)),
    [allExtensions, category],
  );
  const allPresets = presets?.presets ?? [];
  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    return allPresets.filter(preset => {
      if (protocol !== 'all' && preset.protocol !== protocol) return false;
      if (!q) return true;
      const hay = [
        preset.id,
        preset.name,
        preset.protocol,
        preset.baseUrl,
        preset.region,
        preset.notes,
        ...preset.envKeys,
        ...preset.tags,
        ...preset.models.map(model => `${model.id} ${model.label}`),
      ]
        .join(' ')
        .toLowerCase();
      return q.split(/\s+/).every(token => hay.includes(token));
    });
  }, [allPresets, presetQuery, protocol]);

  const summarizePresets = (list: readonly ApiPreset[]): readonly ApiPreset[] => list.slice(0, 40);

  const runSummary = runResult?.summary;
  const verdict = !runSummary
    ? ''
    : runSummary.blockers > 0 || runSummary.failed > 0
      ? 'BLOCKED'
      : runSummary.majors > 0
        ? 'WARN'
        : 'PASS';

  return (
    <div className="page-scroll" style={{display: 'flex', flexDirection: 'column', gap: 14}}>
      <div
        style={{
          borderRadius: 16,
          padding: '18px 20px',
          background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #312e81 100%)',
          color: '#f8fafc',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 34,
              height: 34,
              borderRadius: 10,
              background: 'rgba(255,255,255,0.12)',
            }}
          >
            <PlugIcon size={18} />
          </span>
          <div>
            <div style={{fontSize: 18, fontWeight: 700}}>
              {tr(lang, '扩展中心', 'Extension Center')}
            </div>
            <div style={{fontSize: 12, opacity: 0.78}}>
              {tr(lang, '审计插件 · 模型供应商 API 预设 · 技能库与 MCP', 'Audit plugins · API presets · Skills & MCP')}
            </div>
          </div>
        </div>
        <div style={{display: 'flex', flexWrap: 'wrap', gap: 10}}>
          <StatTile label={tr(lang, '审计插件', 'Plugins')} value={String(extensions?.summary.total ?? '—')} hint={tr(lang, '已启用', 'enabled') + ' ' + String(extensions?.summary.enabled ?? '—')} />
          <StatTile label={tr(lang, '插件分类', 'Categories')} value={String(extensions ? Object.values(extensions.summary.categories).filter(v => v > 0).length : '—')} hint={tr(lang, '验证/质量/文档/流程/集成', 'verify/quality/docs/flow/integration')} />
          <StatTile label={tr(lang, 'API 预设', 'API presets')} value={String(presets?.summary.total ?? '—')} hint={tr(lang, '模型', 'models') + ' ' + String(presets?.summary.models ?? '—') + ' · ' + tr(lang, '本地', 'local') + ' ' + String(presets?.summary.local ?? '—')} />
          <StatTile label={tr(lang, '技能库', 'Skills')} value={String(skills.length)} hint={'MCP ' + String(mcpServers.length)} />
        </div>
      </div>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setError(null)}>×</button>
        </div>
      )}

      <div className="card">
        <div style={sectionTitleStyle}>
          <PlugIcon size={15} />
          <span>{tr(lang, '审计插件', 'Audit plugins')}</span>
          <span className="tag">{filteredExtensions.length} / {allExtensions.length}</span>
          <span style={{marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400}}>
            {tr(lang, '插件位于仓库根 plugins/<id>/（plugin.json + index.mjs），启用状态持久化到 SQLite', 'Plugins live in plugins/<id>/ with persisted enabled state')}
          </span>
        </div>
        <div style={{display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10}}>
          <button type="button" style={chipStyle(category === 'all')} onClick={() => setCategory('all')}>
            {tr(lang, '全部', 'All')} {allExtensions.length}
          </button>
          {CATEGORY_KEYS.map(key => (
            <button key={key} type="button" style={chipStyle(category === key)} onClick={() => setCategory(key)}>
              {CATEGORY_LABEL[key]} {extensions?.summary.categories[key] ?? 0}
            </button>
          ))}
        </div>
        <div style={gridStyle}>
          {filteredExtensions.map(ext => (
            <div
              key={ext.id}
              style={{
                border: '1px solid var(--border-card)',
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                background: ext.enabled ? 'var(--bg-surface)' : 'var(--bg-muted)',
                opacity: ext.enabled ? 1 : 0.72,
              }}
            >
              <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                <span className="tag tag-indigo">{CATEGORY_LABEL[ext.category]}</span>
                <span style={{fontWeight: 700, fontSize: 13}}>{ext.name}</span>
                <span className="mono" style={{fontSize: 10.5, color: 'var(--text-muted)', marginLeft: 'auto'}}>v{ext.version}</span>
              </div>
              <div className="mono" style={{fontSize: 11, color: 'var(--text-muted)'}}>{ext.path}</div>
              <div style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5, minHeight: 36}}>{ext.description}</div>
              <div style={{display: 'flex', flexWrap: 'wrap', gap: 4}}>
                {ext.tags.map(tag => (
                  <span key={tag} className="tag" style={{fontSize: 10.5}}>#{tag}</span>
                ))}
              </div>
              <div style={{display: 'flex', alignItems: 'center', gap: 8, marginTop: 'auto'}}>
                <span style={{fontSize: 11, color: 'var(--text-muted)'}}>{ext.rules?.length ?? 0} 条规则</span>
                <button
                  type="button"
                  className={`btn btn-sm ${ext.enabled ? 'btn-primary' : 'btn-soft'}`}
                  style={{marginLeft: 'auto'}}
                  disabled={busyId === ext.id}
                  onClick={() => void toggle(ext.id, !ext.enabled)}
                >
                  {ext.enabled ? tr(lang, '已启用', 'Enabled') : tr(lang, '已停用', 'Disabled')}
                </button>
              </div>
            </div>
          ))}
        </div>
        {(extensions?.issues.length ?? 0) > 0 && (
          <div style={{marginTop: 10, fontSize: 12, color: 'var(--red)'}}>
            插件清单问题：{(extensions?.issues ?? []).map(issue => `${issue.dir}（${issue.error}）`).join('；')}
          </div>
        )}
      </div>

      <div className="card">
        <div style={sectionTitleStyle}>
          <SlidersIcon size={15} />
          <span>{tr(lang, '运行审计', 'Run audit')}</span>
          {runResult && (
            <span className={`tag ${verdict === 'PASS' ? 'tag-green' : verdict === 'WARN' ? 'tag-amber' : 'tag-red'}`}>{verdict}</span>
          )}
        </div>
        <div style={{display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center'}}>
          <input
            value={runDir}
            onChange={event => setRunDir(event.target.value)}
            placeholder={tr(lang, '待审计目录（默认工作区根目录）', 'Target directory')}
            style={{flex: 1, minWidth: 280, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-card)', fontSize: 12.5, fontFamily: 'var(--font-mono)'}}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={running} onClick={() => void runAudit()}>
            {running ? tr(lang, '审计中…', 'Running…') : tr(lang, '运行已启用插件', 'Run enabled plugins')}
          </button>
        </div>
        {runResult && runSummary && (
          <div style={{marginTop: 10}}>
            <div style={{display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 12}}>
              <span className="tag">{runResult.dir}</span>
              <span className="tag tag-indigo">插件 {runSummary.extensions}</span>
              <span className="tag tag-green">成功 {runSummary.succeeded}</span>
              {runSummary.failed > 0 && <span className="tag tag-red">失败 {runSummary.failed}</span>}
              <span className="tag">发现 {runSummary.findings}</span>
              <span className="tag tag-red">阻断 {runSummary.blockers}</span>
              <span className="tag tag-amber">严重 {runSummary.majors}</span>
              <span className="tag">轻微 {runSummary.minors}</span>
              <span className="tag tag-teal">提示 {runSummary.infos}</span>
              <span style={{color: 'var(--text-muted)', fontSize: 11}}>{runSummary.durationMs}ms</span>
            </div>
            <div style={{marginTop: 8, maxHeight: 420, overflow: 'auto', paddingRight: 4}}>
              {runResult.results.map(result => (
                <FindingsBlock key={result.extensionId} result={result} />
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div style={sectionTitleStyle}>
          <SlidersIcon size={15} />
          <span>{tr(lang, '模型供应商 API 预设', 'Provider API presets')}</span>
          <span className="tag">{filteredPresets.length} / {allPresets.length}</span>
          {presets && (
            <span style={{marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400}}>
              {PROTOCOLS.map(p => `${p} ${presets.summary.protocols[p]}`).join(' · ')}
            </span>
          )}
        </div>
        <div style={{display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 10}}>
          <input
            value={presetQuery}
            onChange={event => setPresetQuery(event.target.value)}
            placeholder={tr(lang, '搜索供应商 / 模型 / 环境变量…', 'Search providers, models, env vars…')}
            style={{flex: 1, minWidth: 220, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border-card)', fontSize: 12.5}}
          />
          <button type="button" style={chipStyle(protocol === 'all')} onClick={() => setProtocol('all')}>全部协议</button>
          {PROTOCOLS.map(p => (
            <button key={p} type="button" style={chipStyle(protocol === p)} onClick={() => setProtocol(p)}>{p}</button>
          ))}
        </div>
        <div style={gridStyle}>
          {summarizePresets(filteredPresets).map(preset => (
            <div
              key={preset.id}
              style={{border: '1px solid var(--border-card)', borderRadius: 12, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 5}}
            >
              <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                <span style={{fontWeight: 700, fontSize: 13}}>{preset.name}</span>
                <span className="tag" style={{marginLeft: 'auto'}}>{preset.region}</span>
              </div>
              <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                <span className="tag tag-indigo mono" style={{fontSize: 10.5}}>{preset.id}</span>
                <span className="tag tag-teal mono" style={{fontSize: 10.5}}>{preset.protocol}</span>
              </div>
              <div className="mono" style={{fontSize: 11, color: 'var(--text-secondary)', wordBreak: 'break-all'}}>{preset.baseUrl}</div>
              <div style={{fontSize: 11.5, color: 'var(--text-secondary)'}}>
                默认模型：<span className="mono">{preset.defaultModel}</span>
              </div>
              <div style={{display: 'flex', flexWrap: 'wrap', gap: 4}}>
                {preset.models.slice(0, 3).map(model => (
                  <span key={model.id} className="tag" style={{fontSize: 10.5}}>{model.id}</span>
                ))}
                {preset.models.length > 3 && <span className="tag" style={{fontSize: 10.5}}>+{preset.models.length - 3}</span>}
              </div>
              <div className="mono" style={{fontSize: 10.5, color: 'var(--text-muted)', wordBreak: 'break-all'}}>
                {preset.envKeys.length > 0 ? preset.envKeys.join(', ') : '本地服务 · 无需云端密钥'}
              </div>
              <div style={{fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45}}>{preset.notes}</div>
            </div>
          ))}
        </div>
        {filteredPresets.length === 0 && (
          <div style={{fontSize: 12, color: 'var(--text-muted)', padding: '8px 2px'}}>没有匹配的 API 预设。</div>
        )}
      </div>

      <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14}}>
        <div className="card">
          <div style={sectionTitleStyle}>
            <span>{tr(lang, '技能库', 'Skills bank')}</span>
            <span className="tag">{skills.length}</span>
          </div>
          <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
            {skills.map(skill => (
              <div key={skill.id} style={{border: '1px solid var(--border-hairline)', borderRadius: 10, padding: '8px 10px'}}>
                <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                  <span className="tag tag-indigo">{skill.category}</span>
                  <span style={{fontWeight: 600, fontSize: 12.5}}>{skill.title}</span>
                  <span className="mono" style={{marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-muted)'}}>×{skill.timesUsed}</span>
                </div>
                <div style={{fontSize: 12, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.5}}>{skill.content}</div>
              </div>
            ))}
            {skills.length === 0 && <div style={{fontSize: 12, color: 'var(--text-muted)'}}>暂无技能条目。</div>}
          </div>
        </div>
        <div className="card">
          <div style={sectionTitleStyle}>
            <span>MCP 服务池</span>
            <span className="tag">{mcpServers.length}</span>
          </div>
          <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
            {mcpServers.map(server => (
              <div key={server.id} style={{border: '1px solid var(--border-hairline)', borderRadius: 10, padding: '8px 10px'}}>
                <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                  <span style={{fontWeight: 600, fontSize: 12.5}}>{server.name}</span>
                  <span className="tag">{server.transport}</span>
                  <span className={`tag ${server.status === 'ready' ? 'tag-green' : server.status === 'offline' ? 'tag-red' : 'tag-amber'}`} style={{marginLeft: 'auto'}}>{server.status}</span>
                </div>
                <div className="mono" style={{fontSize: 11, color: 'var(--text-muted)', marginTop: 4, wordBreak: 'break-all'}}>{server.endpointOrCommand}</div>
                <div style={{fontSize: 12, color: 'var(--text-secondary)', marginTop: 4}}>{server.description}</div>
              </div>
            ))}
            {mcpServers.length === 0 && <div style={{fontSize: 12, color: 'var(--text-muted)'}}>暂无 MCP 服务。</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

export function extensionSeverityRank(severity: ExtensionSeverity): number {
  return SEVERITY_ORDER.indexOf(severity);
}
