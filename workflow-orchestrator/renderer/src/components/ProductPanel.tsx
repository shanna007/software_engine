import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';

export interface ProductPanelTaskSummary {
  nodeId: string;
  code: string;
  title: string;
  status: string;
  executorKind: string;
  gateCommand?: string;
}

export interface ProductPanelAcResult {
  id: string;
  criterion: string;
  status: 'passed' | 'failed' | 'unverified';
  nodeCode?: string;
  gateCommand?: string;
  evidence?: string;
}

export interface ProductPanelManifest {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  versionLabel?: string;
  tasks: ProductPanelTaskSummary[];
  acResults: ProductPanelAcResult[];
  readmePath: string | null;
  startCommand: string | null;
  /** 可在浏览器打开的产物入口（相对 files/）；null 表示快照时未找到浏览器入口。 */
  previewPath?: string | null;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
}

export interface ProductPanelTreeNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size: number;
  children?: ProductPanelTreeNode[];
}

export interface ProductPanelProps {
  runId: string;
  onClose?: () => void;
  fetchManifest: (runId: string) => Promise<ProductPanelManifest>;
  fetchTree: (runId: string) => Promise<{
    runId: string;
    workflowId: string;
    totalFiles: number;
    totalBytes: number;
    tree: ProductPanelTreeNode[];
  }>;
  fetchFile: (runId: string, path: string) => Promise<{
    path: string;
    size: number;
    content: string;
    encoding: 'utf8';
  }>;
  downloadZip: (runId: string) => Promise<void>;
  verifyAcceptance?: (runId: string) => Promise<ProductPanelManifest>;
  reworkAcceptance?: (runId: string) => Promise<unknown>;
  onAcceptanceUpdated?: () => void;
}

const styles = {
  panel: {
    minWidth: 0, maxWidth: '100%', padding: 20, display: 'grid', gap: 20,
    color: 'var(--text-primary)', background: 'var(--bg-surface)',
    border: '1px solid var(--border-card)', borderRadius: 10, overflowWrap: 'anywhere',
  },
  row: {display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10},
  muted: {color: 'var(--text-muted)', margin: 0},
  button: {background: 'var(--bg-surface)', color: 'var(--text-primary)'},
  box: {
    minWidth: 0, padding: 16, border: '1px solid var(--border-card)',
    borderRadius: 8, background: 'var(--bg-surface)',
  },
  code: {
    fontFamily: 'var(--font-mono)', fontSize: 12, whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere', margin: 0,
  },
  cell: {
    padding: '12px 10px', textAlign: 'left', verticalAlign: 'top',
    borderBottom: '1px solid var(--border-hairline)', overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
} satisfies Record<string, CSSProperties>;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorMessage(error: unknown, file = false): string {
  const detail = error as {status?: number; code?: string; message?: string} | null;
  const message = `${detail?.code ?? ''} ${detail?.message ?? ''}`;
  if (detail?.status === 404) {
    return file ? '未找到此文件，请选择其他文件或重新加载。' : '此运行尚无可查看的产物，请在运行成功并生成产物后重试。';
  }
  if (detail?.status === 413 || /too.large|size.limit|超.*限/i.test(message)) {
    return '文件超过在线预览大小限制，请下载 ZIP 后查看。';
  }
  if (detail?.status === 415 || /binary|not.text|non.text|unsupported.*(file|type)|二进制|非文本/i.test(message)) {
    return '此文件不是可预览的文本，请下载 ZIP 后查看。';
  }
  if (detail?.status === 401 || detail?.status === 403) {
    return '暂时无法访问产物，请检查登录状态与访问权限。';
  }
  return file ? '无法读取文件，请重试，或下载 ZIP 后查看。' : '产物加载失败，请检查连接后重试。';
}

/** Build an authenticated product-site URL using the same API origin as apiFetch. */
export function buildProductPreviewUrl(runId: string, options: {
  readonly apiBaseUrl?: string | null;
  readonly sessionToken?: string | null;
  readonly search?: string;
  readonly rendererOrigin?: string;
}): string {
  const params = new URLSearchParams(options.search ?? '');
  const base = options.apiBaseUrl?.trim() ||
    params.get('apiBaseUrl')?.trim() ||
    options.rendererOrigin ||
    'http://127.0.0.1:4190';
  const token = options.sessionToken || params.get('token') || '';
  return `${base.replace(/\/+$/, '')}/api/products/${encodeURIComponent(runId)}/preview?token=${encodeURIComponent(token)}`;
}

function productPreviewUrl(runId: string): string {
  const bridge = window.workflowOrchestrator;
  const boot = window.__ORCH_BOOT__;
  return buildProductPreviewUrl(runId, {
    apiBaseUrl: bridge?.apiBaseUrl || boot?.apiBaseUrl,
    sessionToken: bridge?.sessionToken || boot?.token,
    search: window.location.search,
    rendererOrigin: window.location.protocol.startsWith('http')
      ? window.location.origin
      : undefined,
  });
}
function Failure({message, retry}: {message: string; retry?: () => void}) {
  return <div role="alert" style={{...styles.box, display: 'grid', gap: 10}}>
    <p style={{margin: 0, color: 'var(--red)'}}>{message}</p>
    {retry && <button type="button" className="btn" style={{...styles.button, justifySelf: 'start'}} onClick={retry}>重新加载</button>}
  </div>;
}

function inlineMarkdown(text: string): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith('`') && part.endsWith('`')
      ? <code key={index} style={{fontFamily: 'var(--font-mono)', fontSize: '0.92em'}}>{part.slice(1, -1)}</code>
      : part.startsWith('**') && part.endsWith('**')
        ? <strong key={index}>{part.slice(2, -2)}</strong>
        : part,
  );
}

// React text nodes keep HTML and scripts inert; no raw HTML is interpreted.
function Markdown({content}: {content: string}) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  const startsBlock = (line: string) => /^( {0,3})(#{1,6}\s|`{3,}|~{3,}|[-*+]\s|\d+[.)]\s)/.test(line);
  while (index < lines.length) {
    const line = lines[index]!;
    const key = index;
    if (!line.trim()) {index++; continue;}
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const code: string[] = [];
      const marker = fence[1]!;
      index++;
      while (index < lines.length) {
        const close = lines[index]!.trim();
        if (close.length >= marker.length && [...close].every(char => char === marker[0])) break;
        code.push(lines[index++]!);
      }
      index++;
      blocks.push(<pre key={key} style={{...styles.code, padding: 14, borderRadius: 6, background: 'var(--bg-muted)'}}><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?$/);
    if (heading) {
      const Tag = `h${heading[1]!.length}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(<Tag key={key} style={{margin: '8px 0 0', fontSize: Math.max(14, 26 - heading[1]!.length * 2)}}>{inlineMarkdown(heading[2]!)}</Tag>);
      index++;
      continue;
    }
    const list = line.match(/^ {0,3}([-*+]|\d+[.)])\s+(.+)$/);
    if (list) {
      const ordered = /^\d/.test(list[1]!);
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = lines[index]!.match(/^ {0,3}([-*+]|\d+[.)])\s+(.+)$/);
        if (!item || /^\d/.test(item[1]!) !== ordered) break;
        items.push(<li key={index}>{inlineMarkdown(item[2]!)}</li>);
        index++;
      }
      blocks.push(ordered
        ? <ol key={key} start={parseInt(list[1]!, 10)} style={{margin: 0, paddingLeft: 24}}>{items}</ol>
        : <ul key={key} style={{margin: 0, paddingLeft: 24}}>{items}</ul>);
      continue;
    }
    const paragraph = [line];
    index++;
    while (index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!)) paragraph.push(lines[index++]!);
    blocks.push(<p key={key} style={{margin: 0, whiteSpace: 'pre-wrap'}}>{inlineMarkdown(paragraph.join('\n'))}</p>);
  }
  return <article style={{display: 'grid', gap: 14, lineHeight: 1.8, minWidth: 0}}>{blocks}</article>;
}

function FileContent({runId, path, fetchFile, markdown = false}: {
  runId: string; path: string; fetchFile: ProductPanelProps['fetchFile']; markdown?: boolean;
}) {
  const [file, setFile] = useState<Awaited<ReturnType<ProductPanelProps['fetchFile']>> | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFile(null); setError('');
    void (async () => {
      try {
        const result = await fetchFile(runId, path);
        if (active) setFile(result);
      } catch (e) {if (active) setError(errorMessage(e, true));}
    })();
    return () => {active = false;};
  }, [runId, path, fetchFile, attempt]);
  if (error) return <Failure message={error} retry={() => setAttempt(value => value + 1)} />;
  if (!file) return <p role="status" style={styles.muted}>正在读取文件…</p>;
  return <div style={{minWidth: 0, display: 'grid', gap: 14}}>
    <div style={{...styles.row, justifyContent: 'space-between'}}>
      <code style={styles.code}>{file.path}</code>
      <span style={styles.muted}>{formatBytes(file.size)}</span>
    </div>
    {!file.content ? <p style={styles.muted}>此文件为空。</p> : markdown
      ? <Markdown content={file.content} />
      : <div aria-label="文件内容" style={{maxHeight: 560, overflowY: 'auto', minWidth: 0, background: 'var(--bg-muted)', padding: '10px 0', borderRadius: 6}}>
        {file.content.replace(/\r\n?/g, '\n').split('\n').map((line, index) =>
          <div key={index} style={{display: 'grid', gridTemplateColumns: '5ch minmax(0, 1fr)', gap: 12, padding: '0 12px', lineHeight: 1.7, fontFamily: 'var(--font-mono)', fontSize: 12}}>
            <span aria-hidden="true" style={{color: 'var(--text-muted)', textAlign: 'right', userSelect: 'none'}}>{index + 1}</span>
            <code style={{...styles.code, minWidth: 0}}>{line || '\u00a0'}</code>
          </div>)}
      </div>}
  </div>;
}

function DirectoryTree({nodes, selected, onSelect}: {
  nodes: ProductPanelTreeNode[]; selected: string | null; onSelect: (path: string) => void;
}) {
  return <ul style={{listStyle: 'none', padding: 0, margin: 0, minWidth: 0}}>
    {nodes.map(node => <li key={node.path} style={{minWidth: 0, margin: '3px 0'}}>
      {node.kind === 'directory'
        ? <details>
          <summary style={{padding: '7px 4px', cursor: 'pointer', overflowWrap: 'anywhere'}}>{node.name}</summary>
          <div style={{paddingLeft: 12, borderLeft: '1px solid var(--border-hairline)'}}>
            {node.children?.length
              ? <DirectoryTree nodes={node.children} selected={selected} onSelect={onSelect} />
              : <p style={{...styles.muted, padding: 8}}>空目录</p>}
          </div>
        </details>
        : <button type="button" aria-pressed={selected === node.path} title={node.path} onClick={() => onSelect(node.path)}
          style={{width: '100%', display: 'flex', alignItems: 'baseline', gap: 8, justifyContent: 'space-between', padding: 8, borderRadius: 5, border: '1px solid transparent', font: 'inherit', cursor: 'pointer', textAlign: 'left', background: selected === node.path ? 'var(--accent-soft)' : 'transparent', color: selected === node.path ? 'var(--accent)' : 'var(--text-primary)'}}>
          <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{node.name}</span>
          <small style={{color: 'var(--text-muted)', whiteSpace: 'nowrap'}}>{formatBytes(node.size)}</small>
        </button>}
    </li>)}
  </ul>;
}

function FileBrowser({runId, fetchTree, fetchFile}: Pick<ProductPanelProps, 'runId' | 'fetchTree' | 'fetchFile'>) {
  const [tree, setTree] = useState<Awaited<ReturnType<ProductPanelProps['fetchTree']>> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setTree(null); setError(''); setSelected(null);
    void (async () => {
      try {
        const result = await fetchTree(runId);
        if (active) setTree(result);
      } catch (e) {if (active) setError(errorMessage(e));}
    })();
    return () => {active = false;};
  }, [runId, fetchTree, attempt]);
  if (error) return <Failure message={error} retry={() => setAttempt(value => value + 1)} />;
  if (!tree) return <p role="status" style={styles.muted}>正在加载文件树…</p>;
  if (!tree.tree.length) return <p style={styles.muted}>此产物没有可浏览的文件。</p>;
  return <div style={{display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 16, minWidth: 0}}>
    <nav aria-label="产物文件目录" style={{...styles.box, flex: '1 1 240px', minWidth: 0, maxHeight: 640, overflowY: 'auto'}}>
      <p style={{...styles.muted, marginBottom: 12}}>{tree.totalFiles} 个文件 · {formatBytes(tree.totalBytes)}</p>
      <DirectoryTree nodes={tree.tree} selected={selected} onSelect={setSelected} />
    </nav>
    <section aria-label="文件预览" style={{...styles.box, flex: '3 1 400px', minWidth: 0}}>
      {selected
        ? <FileContent key={selected} runId={runId} path={selected} fetchFile={fetchFile} />
        : <p style={styles.muted}>选择左侧文件查看内容；目录可点击展开。</p>}
    </section>
  </div>;
}

const taskStatus: Record<string, string> = {
  pending: '待执行', ready: '就绪', running: '执行中', succeeded: '已成功', completed: '已完成',
  passed: '已通过', failed: '已失败', blocked: '已阻塞', skipped: '已跳过',
  cancelled: '已取消', paused: '已暂停', waiting: '等待中', retrying: '重试中',
  waiting_human: '等待人工处理', rewound: '已回退', waived: '已豁免',
};
const executorLabels: Record<string, string> = {
  agent: '智能体', 'agent-coder': '编码智能体', tool: '工具', human: '人工', control: '控制节点',
};
const acLabels = {passed: '通过', failed: '失败', unverified: '未核验'} as const;
const acColors = {passed: 'var(--green)', failed: 'var(--red)', unverified: 'var(--text-muted)'} as const;

function AcceptanceResults({results, onVerify, onRework, verifying, reworking, reworkStarted}: {
  results: ProductPanelAcResult[]; onVerify?: () => void; onRework?: () => void;
  verifying: boolean; reworking: boolean; reworkStarted: boolean;
}) {
  const passed = results.filter(result => result.status === 'passed').length;
  const failed = results.filter(result => result.status === 'failed').length;
  return <div style={{display: 'grid', gap: 16, minWidth: 0}}>
    <div style={{...styles.row, justifyContent: 'space-between'}}>
      <div style={styles.row}>
      <span style={{...styles.box, padding: '6px 10px', fontWeight: 600}}>
        {results.length ? `通过率 ${Math.round(passed / results.length * 100)}%（${passed}/${results.length}）` : '暂无验收结果'}
      </span>
      <span style={styles.muted}>通过 {passed} · 失败 {failed} · 未核验 {results.length - passed - failed}</span>
      </div>
      <div style={styles.row}>
        {onVerify && <button type="button" className="btn btn-primary" style={styles.button} disabled={verifying || reworking}
          onClick={onVerify}>{verifying ? '正在逐条验收…' : results.length && (results.some(item => item.status !== 'unverified') || results.some(item => Boolean(item.evidence))) ? '重新验收' : '开始逐条验收'}</button>}
        {onRework && results.length > 0 && results.some(item => item.status !== 'passed') && results.some(item => Boolean(item.evidence)) &&
          <button type="button" className="btn" style={styles.button} disabled={reworking || verifying}
            onClick={onRework}>{reworking ? '正在安排返工…' : reworkStarted ? '已安排返工' : '根据未通过项返工'}</button>}
      </div>
    </div>
    {results.length > 0 && <p style={styles.muted}>交付门槛：所有 AC 必须逐条通过（100%）；缺少验收命令的项目会标记为未核验，不会被算作通过。</p>}
    {results.length === 0 && <p style={styles.muted}>当前需求没有定义逐条 AC，暂时无法执行验收。请返回需求基线补充可观察、可测试的验收标准。</p>}
    {results.length > 0 && <table style={{width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12}}>
      <caption style={{textAlign: 'left', paddingBottom: 10, color: 'var(--text-muted)'}}>逐条验收记录；未核验项计入总数。</caption>
      <colgroup><col style={{width: '10%'}} /><col style={{width: '24%'}} /><col style={{width: '10%'}} /><col style={{width: '12%'}} /><col style={{width: '20%'}} /><col style={{width: '24%'}} /></colgroup>
      <thead><tr>{['AC 编号', '验收标准', '状态', '关联节点', '验收命令', '证据摘要'].map(label =>
        <th key={label} scope="col" style={{...styles.cell, background: 'var(--bg-muted)'}}>{label}</th>)}</tr></thead>
      <tbody>{results.map((result, index) => <tr key={`${result.id}-${index}`}>
        <th scope="row" style={styles.cell}>{result.id}</th>
        <td style={styles.cell}>{result.criterion}</td>
        <td style={{...styles.cell, color: acColors[result.status], fontWeight: 600}}>{acLabels[result.status]}</td>
        <td style={styles.cell}>{result.nodeCode || '未关联'}</td>
        <td style={styles.cell}><code style={styles.code}>{result.gateCommand || '未提供'}</code></td>
        <td style={styles.cell}>{result.evidence || '暂无证据'}</td>
      </tr>)}</tbody>
    </table>}
  </div>;
}

function ProductPanelContent({runId, onClose, fetchManifest, fetchTree, fetchFile, downloadZip, verifyAcceptance, reworkAcceptance, onAcceptanceUpdated}: ProductPanelProps) {
  const [manifest, setManifest] = useState<ProductPanelManifest | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<'overview' | 'files' | 'acceptance'>('overview');
  const [downloading, setDownloading] = useState(false);
  const downloadPending = useRef(false);
  const [downloadError, setDownloadError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'busy' | 'copied' | 'failed'>('idle');
  const [verifying, setVerifying] = useState(false);
  const [reworking, setReworking] = useState(false);
  const [reworkStarted, setReworkStarted] = useState(false);
  const [acceptanceError, setAcceptanceError] = useState('');
  useEffect(() => {
    let active = true;
    setManifest(null); setError('');
    void (async () => {
      try {
        const result = await fetchManifest(runId);
        if (active) setManifest(result);
      } catch (e) {if (active) setError(errorMessage(e));}
    })();
    return () => {active = false;};
  }, [runId, fetchManifest, attempt]);
  const download = async () => {
    if (downloadPending.current) return;
    downloadPending.current = true;
    setDownloading(true); setDownloadError(''); setDownloaded(false);
    try {await downloadZip(runId); setDownloaded(true);}
    catch {setDownloadError('下载 ZIP 失败，请检查连接后重试。');}
    finally {downloadPending.current = false; setDownloading(false);}
  };
  const copyCommand = async () => {
    if (!manifest?.startCommand) return;
    setCopyState('busy');
    try {await navigator.clipboard.writeText(manifest.startCommand); setCopyState('copied');}
    catch {setCopyState('failed');}
  };
  const verifyAc = async () => {
    if (!verifyAcceptance || verifying) return;
    setVerifying(true); setAcceptanceError('');
    try {
      setManifest(await verifyAcceptance(runId));
      setReworkStarted(false);
      onAcceptanceUpdated?.();
    }
    catch (error) {setAcceptanceError(error instanceof Error ? error.message : String(error));}
    finally {setVerifying(false);}
  };
  const reworkAc = async () => {
    if (!reworkAcceptance || reworking) return;
    setReworking(true); setAcceptanceError('');
    try {await reworkAcceptance(runId); setReworkStarted(true);}
    catch (error) {setAcceptanceError(error instanceof Error ? error.message : String(error));}
    finally {setReworking(false);}
  };
  const generatedAt = manifest ? new Date(manifest.generatedAt) : null;
  const acceptancePassed = Boolean(manifest && manifest.acResults.length > 0 && manifest.acResults.every(item => item.status === 'passed'));
  return <section aria-label="运行产物" style={styles.panel}>
    <header style={{...styles.row, justifyContent: 'space-between', alignItems: 'flex-start'}}>
      <div style={{minWidth: 0, flex: '1 1 280px'}}>
        <h2 style={{margin: '0 0 8px', fontSize: 21}}>{manifest?.workflowTitle ?? '运行产物'}</h2>
        <p style={styles.muted}>运行 ID：<code style={styles.code}>{runId}</code></p>
      </div>
      <div style={styles.row}>
        {manifest && <button
          type="button"
          className="btn btn-primary"
          style={styles.button}
          disabled={!manifest.previewPath}
          title={!manifest.previewPath
            ? '此运行未生成浏览器可运行入口（快照时产物中没有 HTML 或 TS/JS 入口）。'
            : !acceptancePassed
              ? 'AC 尚未全部通过也可以下载 ZIP；验收状态会随当前版本一并保留。'
              : '在新标签页打开产物预览页，页面顶部展示逐条 AC 状态横幅。'}
          onClick={() => window.open(productPreviewUrl(runId), '_blank', 'noopener')}
        >打开预览</button>}
        {manifest && <button type="button" className="btn" style={styles.button} disabled={downloading} title="下载当前生成版本；AC 验收状态会保留在产品记录中，不作为 ZIP 下载门槛。" onClick={() => void download()}>{downloading ? '正在准备 ZIP…' : '下载 ZIP'}</button>}
        {onClose && <button type="button" className="btn" style={styles.button} onClick={onClose}>关闭</button>}
      </div>
    </header>
    {error ? <Failure message={error} retry={() => setAttempt(value => value + 1)} />
      : !manifest ? <p role="status" style={styles.muted}>正在加载产物信息…</p>
        : <>
          <div style={{...styles.row, color: 'var(--text-muted)', gap: '8px 24px'}}>
            <span>版本 {manifest.versionNumber}{manifest.versionLabel ? ` · ${manifest.versionLabel}` : ''}</span>
            <span>生成时间：{generatedAt && !Number.isNaN(generatedAt.getTime()) ? generatedAt.toLocaleString('zh-CN', {hour12: false}) : '未知'}</span>
            <span>{manifest.fileCount} 个文件 · {formatBytes(manifest.totalBytes)}</span>
            {manifest.workflowCode && <span>工作流：{manifest.workflowCode}</span>}
          </div>
          <section
            role="status"
            aria-live="polite"
            style={{...styles.box, display: 'grid', gap: 10, borderColor: 'var(--border-strong)', background: 'var(--bg-muted)'}}
          >
            <div style={{...styles.row, justifyContent: 'space-between'}}>
              <strong>逐条 AC 验收状态</strong>
              <span style={{fontWeight: 700, color: 'var(--text-primary)'}}>
                {manifest.acResults.length > 0
                  ? `已通过 ${manifest.acResults.filter(item => item.status === 'passed').length}/${manifest.acResults.length}`
                  : '尚无 AC'}
              </span>
            </div>
            {manifest.acResults.length > 0
              ? <p style={styles.muted}>
                  {acceptancePassed
                    ? `全部 ${manifest.acResults.length} 条 AC 已通过。`
                    : `失败 ${manifest.acResults.filter(item => item.status === 'failed').length} 条，未核验 ${manifest.acResults.filter(item => item.status === 'unverified').length} 条。`}
                  ZIP 下载不再受 AC 状态限制；下载的是当前已生成版本。未通过或未核验的 AC 仍会如实保留，请勿将其视为已验收产品。
                </p>
              : <p style={styles.muted}>
                  当前需求没有定义 AC。仍可下载当前生成版本，但该版本没有逐条验收记录。
                </p>}
            {manifest.acResults.length > 0 && <button
              type="button"
              className="btn btn-primary"
              style={{...styles.button, justifySelf: 'start'}}
              onClick={() => setTab('acceptance')}
            >查看逐条 AC 验收结果</button>}
          </section>

          <div style={{...styles.box, display: 'grid', gap: 10, background: 'var(--bg-muted)'}}>
            <div style={{...styles.row, justifyContent: 'space-between'}}>
              <strong>启动命令</strong>
              {manifest.startCommand && <button type="button" className="btn" style={styles.button} disabled={copyState === 'busy'} onClick={() => void copyCommand()}>
                {copyState === 'copied' ? '已复制' : copyState === 'busy' ? '正在复制…' : '复制命令'}
              </button>}
            </div>
            {manifest.startCommand ? <pre style={styles.code}>{manifest.startCommand}</pre> : <p style={styles.muted}>未提供启动命令，请参考 README 说明。</p>}
            {manifest.startCommand?.startsWith('npm run dev') && <p style={{...styles.muted, lineHeight: 1.7}}>
              <strong>运行提示：</strong>不要在文件管理器中直接双击根目录或 dist 目录下的 index.html。
              根目录入口需要 Vite 编译 TSX，dist 入口也需要通过 HTTP 服务加载构建资源；直接使用 file:// 打开可能显示空白。
              首次运行请在项目根目录执行 <code>npm install</code>，再执行 <code>npm run dev</code>，
              并通过终端输出的本地地址访问。
            </p>}
            {copyState === 'copied' && <span role="status" style={styles.muted}>命令已复制到剪贴板。</span>}
            {copyState === 'failed' && <span role="alert" style={styles.muted}>无法访问剪贴板，请手动选择并复制上方命令。</span>}
          </div>
          {downloadError && <Failure message={downloadError} />}
          {acceptanceError && <Failure message={acceptanceError} />}
          {reworkStarted && <p role="status" style={styles.muted}>已创建验收返工节点，工作流正在重新执行。完成后请再次点击“开始逐条验收”。</p>}
          {downloaded && <p role="status" style={styles.muted}>ZIP 已准备完成，请在下载列表中查看。</p>}
          <nav aria-label="产物内容分区" style={{...styles.row, borderBottom: '1px solid var(--border-card)', paddingBottom: 12}}>
            {([['overview', 'README 与总览'], ['files', '文件树浏览'], ['acceptance', '逐条 AC 验收结果']] as const).map(([value, label]) =>
              <button key={value} type="button" className="btn" aria-pressed={tab === value} onClick={() => setTab(value)}
                style={{...styles.button, background: tab === value ? 'var(--accent-soft)' : 'var(--bg-surface)', color: tab === value ? 'var(--accent)' : 'var(--text-secondary)', borderColor: tab === value ? 'var(--accent)' : 'var(--border-strong)'}}>{label}</button>)}
          </nav>
          <div hidden={tab !== 'overview'}>
            <div style={{display: 'grid', gap: 20, minWidth: 0}}>
              <section aria-label="README" style={styles.box}>
                {manifest.readmePath
                  ? <FileContent key={manifest.readmePath} runId={runId} path={manifest.readmePath} fetchFile={fetchFile} markdown />
                  : <p style={styles.muted}>产物未提供 README，可在「文件树浏览」中查看文件。</p>}
              </section>
              <section aria-label="任务执行清单">
                <h3 style={{margin: '0 0 12px', fontSize: 15}}>任务执行清单（{manifest.tasks.length}）</h3>
                {manifest.tasks.length === 0 ? <p style={styles.muted}>暂无任务执行记录。</p>
                  : <ul style={{listStyle: 'none', margin: 0, padding: 0}}>
                    {manifest.tasks.map(task => <li key={task.nodeId} style={{padding: '12px 0', borderTop: '1px solid var(--border-hairline)', display: 'grid', gap: 6}}>
                      <div style={{...styles.row, justifyContent: 'space-between'}}>
                        <strong>{task.code} · {task.title}</strong>
                        <span title={task.status} style={styles.muted}>{taskStatus[task.status] ?? '未知状态'}</span>
                      </div>
                      <span title={task.executorKind} style={styles.muted}>执行方式：{executorLabels[task.executorKind] ?? '其他执行器'}</span>
                      {task.gateCommand && <code style={styles.code}>验收命令：{task.gateCommand}</code>}
                    </li>)}
                  </ul>}
              </section>
            </div>
          </div>
          {tab === 'files' && <FileBrowser runId={runId} fetchTree={fetchTree} fetchFile={fetchFile} />}
          {tab === 'acceptance' && <AcceptanceResults results={manifest.acResults} onVerify={verifyAcceptance && manifest.acResults.length > 0 ? () => void verifyAc() : undefined}
            onRework={reworkAcceptance ? () => void reworkAc() : undefined} verifying={verifying} reworking={reworking} reworkStarted={reworkStarted} />}
        </>}
  </section>;
}

// A different run starts fresh, including in-flight file and download feedback.
export function ProductPanel(props: ProductPanelProps) {
  return <ProductPanelContent key={props.runId} {...props} />;
}
