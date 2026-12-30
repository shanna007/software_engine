import {formatDisplayValue} from '../i18n';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import {type ReactElement, useMemo, useState} from 'react';
import type {GraphEdge, GraphNode} from '../../../src/shared/types';
import {
  formatEdgeLabel,
  formatExecutorKind,
  formatNodeKind,
  formatNodeStatus,
  tr,
  type UiLang,
} from '../i18n';

interface PhaseBoxData extends Record<string, unknown> {
  readonly node: GraphNode;
  readonly doneCount: number;
  readonly totalCount: number;
  readonly lang: UiLang;
  readonly onToggleCollapse?: (nodeId: string, collapsed: boolean) => void;
}

interface TwinNodeData extends Record<string, unknown> {
  readonly node: GraphNode;
  readonly selected: boolean;
  readonly impacted: boolean;
  readonly agentColor: string;
  readonly dimmed: boolean;
  readonly lang: UiLang;
  readonly mode: 'design' | 'run';
}

function PhaseBoxRenderer({data}: NodeProps<Node<PhaseBoxData>>): ReactElement {
  const {node, doneCount, totalCount, lang, onToggleCollapse} = data;
  return (
    <div className="phase-box">
      <div className="phase-header">
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={node.title}
        >
          {node.title}
        </span>
        <div
          style={{display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0}}
        >
          <span className="tag">
            {doneCount}/{totalCount}
          </span>
          {onToggleCollapse && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={e => {
                e.stopPropagation();
                onToggleCollapse(node.id, !node.collapsed);
              }}
            >
              {node.collapsed
                ? tr(lang, '展开', 'Expand')
                : tr(lang, '折叠', 'Collapse')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function getDesignBadge(
  lang: UiLang,
  node: GraphNode,
): {readonly className: string; readonly label: string} {
  switch (node.kind) {
    case 'checkpoint':
      return {
        className: 'tag tag-teal',
        label: formatNodeKind(lang, 'checkpoint'),
      };
    case 'restore':
      return {className: 'tag tag-red', label: formatNodeKind(lang, 'restore')};
    case 'human_gate':
      return {
        className: 'tag tag-amber',
        label: formatNodeKind(lang, 'human_gate'),
      };
    case 'decision':
      return {
        className: 'tag tag-indigo',
        label: formatNodeKind(lang, 'decision'),
      };
    default:
      return {
        className: 'tag tag-indigo',
        label: formatExecutorKind(lang, node.executorKind),
      };
  }
}

function getRunStatusTagClass(node: GraphNode): string {
  switch (node.status) {
    case 'succeeded':
    case 'waived':
      return 'tag tag-green';
    case 'failed':
      return 'tag tag-red';
    case 'waiting_human':
      return 'tag tag-amber';
    case 'running':
      return 'tag tag-indigo';
    default:
      return node.kind === 'checkpoint' ? 'tag tag-teal' : 'tag';
  }
}

function TwinNodeRenderer({data}: NodeProps<Node<TwinNodeData>>): ReactElement {
  const {node, selected, impacted, lang, mode, agentColor, dimmed} = data;
  const cls = [
    'graph-node-card',
    `kind-${node.kind}`,
    selected ? 'selected' : '',
    mode === 'run' ? `status-${node.status}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const designBadge = getDesignBadge(lang, node);

  return (
    <div
      className={cls}
      style={{borderLeft: `4px solid ${agentColor}`, opacity: dimmed ? 0.25 : 1,
        ...(impacted ? {boxShadow: '0 0 0 2px #f59e0b', borderColor: '#d97706'} : {})}}
    >
      <Handle type="target" position={Position.Top} id="top" />
      <Handle type="target" position={Position.Left} id="left" />
      <Handle type="target" position={Position.Right} id="right" />
      <Handle type="target" position={Position.Bottom} id="bottom" />
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            minWidth: 0,
          }}
        >
          <span
            className="mono"
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: node.kind === 'checkpoint' ? '#0f766e' : '#475569',
            }}
          >
            {node.code}
          </span>
          {mode === 'run' && node.kind === 'checkpoint' && (
            <span
              className="tag tag-teal"
              style={{fontSize: 9.5, padding: '0 5px'}}
            >
              {formatNodeKind(lang, 'checkpoint')}
            </span>
          )}
        </div>
        {mode === 'run' ? (
          <span className={getRunStatusTagClass(node)} style={{fontSize: 10}}>
            {formatNodeStatus(lang, node.status)}
          </span>
        ) : (
          <span className={designBadge.className} style={{fontSize: 10}}>
            {designBadge.label}
          </span>
        )}
      </div>
      <div
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: '#0f172a',
          lineHeight: 1.25,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={node.title}
      >
        {node.title}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
          fontSize: 10,
          color: '#64748b',
        }}
      >
        <span
          className="mono"
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {formatDisplayValue(lang, node.assignedRole)} · {node.capabilityId}
        </span>
        {node.requirementRefs.length > 0 && (
          <span style={{flexShrink: 0}}>
            {node.requirementRefs.slice(0, 2).join(',')}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} id="bottom" />
      <Handle type="source" position={Position.Right} id="right" />
      <Handle type="source" position={Position.Left} id="left" />
      <Handle type="source" position={Position.Top} id="top" />
    </div>
  );
}

function assignment(node: GraphNode): string {
  return `${node.assignedRole} · ${node.capabilityId}${node.assignedModel ? ` · ${node.assignedModel}` : ''}`;
}
function agentColor(node: GraphNode): string {
  if (node.executorKind !== 'agent') return node.executorKind === 'human' ? '#b45309' : '#64748b';
  const colors = ['#4f46e5', '#0f766e', '#be185d', '#b45309', '#0369a1', '#7e22ce'];
  const key = assignment(node);
  return colors[Array.from(key).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % colors.length]!;
}

const NODE_TYPES = {
  phaseBox: PhaseBoxRenderer,
  twinNode: TwinNodeRenderer,
};

// ---------------------------------------------------------------------------
// 双生执行图连线：正交路由（绕开节点卡片，走行列通道）+ 层级（连线在节点下方、阶段底板之上）
// ---------------------------------------------------------------------------
interface Pt {
  readonly x: number;
  readonly y: number;
}
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
type Side = 'left' | 'right' | 'top' | 'bottom';
interface RoutedEdgeData extends Record<string, unknown> {
  readonly points: readonly Pt[];
}

function channelValues(boxes: readonly Rect[], horizontal: boolean): number[] {
  const bounds = boxes
    .flatMap(b => (horizontal ? [b.y, b.y + b.h] : [b.x, b.x + b.w]))
    .sort((a, b) => a - b);
  if (bounds.length === 0) return [];
  const unique: number[] = [];
  for (const v of bounds) {
    if (unique.length === 0 || v - unique[unique.length - 1]! > 0.5) unique.push(v);
  }
  const out: number[] = [unique[0]! - 24];
  for (let i = 0; i < unique.length - 1; i += 1) {
    const gap = unique[i + 1]! - unique[i]!;
    if (gap >= 8) out.push(unique[i]! + gap / 2);
  }
  out.push(unique[unique.length - 1]! + 24);
  return out;
}

function segmentClear(a: Pt, b: Pt, obstacles: readonly Rect[], pad = 4): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return obstacles.every(
    r => !(maxX > r.x - pad && minX < r.x + r.w + pad && maxY > r.y - pad && minY < r.y + r.h + pad),
  );
}

function pointsClear(points: readonly Pt[], obstacles: readonly Rect[]): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    if (!segmentClear(points[i]!, points[i + 1]!, obstacles)) return false;
  }
  return true;
}

function polylineLength(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    total += Math.abs(points[i + 1]!.x - points[i]!.x) + Math.abs(points[i + 1]!.y - points[i]!.y);
  }
  return total;
}

function simplifyPoints(points: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push(p);
  }
  for (let i = 1; i < out.length - 1; ) {
    const a = out[i - 1]!;
    const b = out[i]!;
    const c = out[i + 1]!;
    const collinear =
      (Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01) ||
      (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01);
    if (collinear) out.splice(i, 1);
    else i += 1;
  }
  return out;
}

function nearestChannels(values: readonly number[], target: number, limit: number): number[] {
  return values
    .map(v => ({v, d: Math.abs(v - target)}))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map(x => x.v);
}

function routeTwinEdge(input: {
  readonly source: Rect;
  readonly target: Rect;
  readonly sourceSide: Side;
  readonly targetSide: Side;
  readonly obstacles: readonly Rect[];
  readonly xChannels: readonly number[];
  readonly yChannels: readonly number[];
}): Pt[] {
  const {source: s, target: t, sourceSide, targetSide, obstacles, xChannels, yChannels} = input;
  const sCx = s.x + s.w / 2;
  const sCy = s.y + s.h / 2;
  const tCx = t.x + t.w / 2;
  const tCy = t.y + t.h / 2;
  const start: Pt =
    sourceSide === 'right' ? {x: s.x + s.w, y: sCy}
      : sourceSide === 'left' ? {x: s.x, y: sCy}
        : sourceSide === 'bottom' ? {x: sCx, y: s.y + s.h}
          : {x: sCx, y: s.y};
  const end: Pt =
    targetSide === 'left' ? {x: t.x, y: tCy}
      : targetSide === 'right' ? {x: t.x + t.w, y: tCy}
        : targetSide === 'top' ? {x: tCx, y: t.y}
          : {x: tCx, y: t.y + t.h};
  const candidates: Pt[][] = [];
  const horizontalMode = sourceSide === 'left' || sourceSide === 'right';
  const baseLen = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
  if (horizontalMode) {
    if (Math.abs(start.y - end.y) < 0.01) candidates.push([start, end]);
    const midX = (start.x + end.x) / 2;
    candidates.push([start, {x: midX, y: start.y}, {x: midX, y: end.y}, end]);
    const xs1 = nearestChannels(xChannels, start.x, 4);
    const xs2 = nearestChannels(xChannels, end.x, 4);
    const ys = nearestChannels(yChannels, (start.y + end.y) / 2, 4);
    for (const cx1 of xs1) {
      for (const cx2 of xs2) {
        for (const cy of ys) {
          candidates.push([
            start,
            {x: cx1, y: start.y},
            {x: cx1, y: cy},
            {x: cx2, y: cy},
            {x: cx2, y: end.y},
            end,
          ]);
        }
      }
    }
  } else {
    if (Math.abs(start.x - end.x) < 0.01) candidates.push([start, end]);
    const midY = (start.y + end.y) / 2;
    candidates.push([start, {x: start.x, y: midY}, {x: end.x, y: midY}, end]);
    const ys1 = nearestChannels(yChannels, start.y, 4);
    const ys2 = nearestChannels(yChannels, end.y, 4);
    const xs = nearestChannels(xChannels, (start.x + end.x) / 2, 4);
    for (const cy1 of ys1) {
      for (const cy2 of ys2) {
        for (const cx of xs) {
          candidates.push([
            start,
            {x: start.x, y: cy1},
            {x: cx, y: cy1},
            {x: cx, y: cy2},
            {x: end.x, y: cy2},
            end,
          ]);
        }
      }
    }
  }
  let best: Pt[] | null = null;
  let bestScore = Infinity;
  for (const raw of candidates) {
    const pts = simplifyPoints(raw);
    if (pts.length < 2) continue;
    if (!pointsClear(pts, obstacles)) continue;
    const len = polylineLength(pts);
    if (len > baseLen * 3.2 + 180) continue;
    const score = len + (pts.length - 2) * 14;
    if (score < bestScore) {
      bestScore = score;
      best = pts;
    }
  }
  if (best) return best;
  const fallback = horizontalMode
    ? [start, {x: (start.x + end.x) / 2, y: start.y}, {x: (start.x + end.x) / 2, y: end.y}, end]
    : [start, {x: start.x, y: (start.y + end.y) / 2}, {x: end.x, y: (start.y + end.y) / 2}, end];
  return simplifyPoints(fallback);
}

function roundedEdgePath(points: readonly Pt[]): string {
  const pts = simplifyPoints(points);
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0]!.x} ${pts[0]!.y}`;
  const radius = 8;
  let d = `M ${pts[0]!.x} ${pts[0]!.y}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const dx1 = cur.x - prev.x;
    const dy1 = cur.y - prev.y;
    const dx2 = next.x - cur.x;
    const dy2 = next.y - cur.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const rr = Math.min(radius, len1 / 2, len2 / 2);
    if (rr <= 0.01) {
      d += ` L ${cur.x} ${cur.y}`;
      continue;
    }
    const p1 = {x: cur.x - (dx1 / len1) * rr, y: cur.y - (dy1 / len1) * rr};
    const p2 = {x: cur.x + (dx2 / len2) * rr, y: cur.y + (dy2 / len2) * rr};
    d += ` L ${p1.x} ${p1.y} Q ${cur.x} ${cur.y} ${p2.x} ${p2.y}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d} L ${last.x} ${last.y}`;
}

function labelAnchor(points: readonly Pt[]): Pt | null {
  if (points.length < 2) return null;
  let best: {a: Pt; b: Pt; weight: number} | null = null;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const horizontal = Math.abs(a.y - b.y) < 0.01;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (len < 24) continue;
    const weight = horizontal ? len * 2 : len;
    if (!best || weight > best.weight) best = {a, b, weight};
  }
  if (!best) return points[0]!;
  return {x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2};
}

function RoutedEdgeRenderer(props: EdgeProps): ReactElement {
  const data = props.data as RoutedEdgeData | undefined;
  const points = data?.points ?? [];
  const d = roundedEdgePath(points);
  const label = typeof props.label === 'string' ? props.label : '';
  const anchor = label && points.length > 1 ? labelAnchor(points) : null;
  const labelWidth = label
    ? [...label].reduce((sum, ch) => sum + (/[\u2e80-\u9fff\uff00-\uffef]/u.test(ch) ? 10 : 5.8), 0) + 10
    : 0;
  return (
    <>
      <path
        id={props.id}
        d={d}
        className="react-flow__edge-path"
        style={props.style}
        markerEnd={props.markerEnd}
        fill="none"
      />
      {anchor && (
        <g transform={`translate(${anchor.x} ${anchor.y})`} style={{pointerEvents: 'none'}}>
          <rect x={-labelWidth / 2} y={-8} width={labelWidth} height={16} rx={4} fill="#ffffff" fillOpacity={0.94} />
          <text textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={600} fill="#334155">
            {label}
          </text>
        </g>
      )}
    </>
  );
}

const EDGE_TYPES = {routed: RoutedEdgeRenderer};

export interface TwinGraphCanvasProps {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly selectedNodeId: string | null;
  readonly impactedCodes?: readonly string[];
  readonly mode: 'design' | 'run';
  readonly lang: UiLang;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onToggleCollapse?: (nodeId: string, collapsed: boolean) => void;
}

export function TwinGraphCanvas(props: TwinGraphCanvasProps): ReactElement {
  const {
    nodes,
    edges,
    selectedNodeId,
    impactedCodes = [],
    mode,
    lang,
    onSelectNode,
    onToggleCollapse,
  } = props;

  const [showAssignments, setShowAssignments] = useState(false);
  const [focusedAgent, setFocusedAgent] = useState<string | null>(null);
  const [flow, setFlow] = useState<ReactFlowInstance | null>(null);
  const agents = [...new Map(nodes.filter(n => n.kind === 'task').map(n => [assignment(n), n])).entries()];
  const selectTask = (node: GraphNode) => {
    onSelectNode(node.id);
    const parent = nodes.find(n => n.id === node.containerNodeId);
    if (parent?.collapsed && onToggleCollapse) onToggleCollapse(parent.id, false);
    void flow?.fitView({nodes: [{id: parent?.collapsed ? parent.id : node.id}], padding: 0.5, maxZoom: 1, duration: 200});
  };
  const {rfNodes, rfEdges} = useMemo(() => {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const collapsedIds = new Set(
      nodes
        .filter(n => n.kind === 'phase_container' && n.collapsed)
        .map(n => n.id),
    );
    const impactSet = new Set(impactedCodes);

    const outNodes: Node[] = [];
    for (const n of nodes) {
      if (n.containerNodeId && collapsedIds.has(n.containerNodeId)) {
        continue;
      }
      if (n.kind === 'phase_container') {
        const kids = nodes.filter(c => c.containerNodeId === n.id);
        const doneCount = kids.filter(
          c => c.status === 'succeeded' || c.status === 'waived',
        ).length;
        const w = n.collapsed ? 240 : n.width;
        const h = n.collapsed ? 56 : n.height;
        outNodes.push({
          id: n.id,
          type: 'phaseBox',
          position: {x: n.positionX, y: n.positionY},
          width: w,
          height: h,
          style: {width: w, height: h, zIndex: 0},
          draggable: false,
          data: {
            node: n,
            doneCount,
            totalCount: kids.length,
            lang,
            onToggleCollapse,
          } satisfies PhaseBoxData,
        });
        continue;
      }

      const parent = n.containerNodeId ? byId.get(n.containerNodeId) : null;
      const relX = parent ? n.positionX - parent.positionX : n.positionX;
      const relY = parent ? n.positionY - parent.positionY : n.positionY;

      outNodes.push({
        id: n.id,
        type: 'twinNode',
        parentId: parent ? parent.id : undefined,
        extent: parent ? 'parent' : undefined,
        position: {x: relX, y: relY},
        width: n.width,
        height: n.height,
        style: {width: n.width, height: n.height, zIndex: 2},
        draggable: false,
        data: {
          node: n,
          selected: n.id === selectedNodeId,
          impacted: impactSet.has(n.code),
          agentColor: agentColor(n),
          dimmed: focusedAgent !== null && assignment(n) !== focusedAgent,
          lang,
          mode,
        } satisfies TwinNodeData,
      });
    }

    const visibleIds = new Set(outNodes.map(n => n.id));
    const visibleEdges = edges.filter(
      e => visibleIds.has(e.sourceNodeId) && visibleIds.has(e.targetNodeId),
    );
    const syncEdgesByTarget = new Map<string, number>();
    for (const e of visibleEdges) {
      if (e.label.trim().toLowerCase() === 'sync') {
        syncEdgesByTarget.set(
          e.targetNodeId,
          (syncEdgesByTarget.get(e.targetNodeId) ?? 0) + 1,
        );
      }
    }
    const syncSeenByTarget = new Map<string, number>();
    // 路由通道与障碍：所有可见任务卡片（阶段容器是背景，不作为障碍）
    const visibleGraphNodes = nodes.filter(
      n => visibleIds.has(n.id) && n.kind !== 'phase_container',
    );
    const obstacleRects: Rect[] = visibleGraphNodes.map(n => ({
      x: n.positionX,
      y: n.positionY,
      w: n.width,
      h: n.height,
    }));
    const xChannels = channelValues(obstacleRects, false);
    const yChannels = channelValues(obstacleRects, true);

    const outEdges: Edge[] = visibleEdges.map(e => {
      const src = byId.get(e.sourceNodeId);
      const tgt = byId.get(e.targetNodeId);
      const isFail = e.kind === 'fail';
      const isLoop = e.kind === 'loop';
      const isPass = e.kind === 'pass';
      const isCheckpointEdge =
        !isFail &&
        !isLoop &&
        !isPass &&
        (src?.kind === 'checkpoint' || tgt?.kind === 'checkpoint');

      const stroke = isFail
        ? '#ef4444'
        : isLoop
          ? '#f59e0b'
          : isPass
            ? '#16a34a'
            : isCheckpointEdge
              ? '#0d9488'
              : '#6366f1';

      let sourceHandle = 'bottom';
      let targetHandle = 'top';
      if (isLoop) {
        sourceHandle = 'left';
        targetHandle = 'left';
      } else if (src && tgt) {
        const dx = tgt.positionX - src.positionX;
        const dy = tgt.positionY - src.positionY;
        if (dx !== 0 && Math.abs(dx) >= Math.abs(dy)) {
          if (dx > 0) {
            sourceHandle = 'right';
            targetHandle = 'left';
          } else {
            sourceHandle = 'left';
            targetHandle = 'right';
          }
        } else if (dy >= 0) {
          sourceHandle = 'bottom';
          targetHandle = 'top';
        } else {
          sourceHandle = 'top';
          targetHandle = 'bottom';
        }
      }

      const rawTrimmed = e.label.trim();
      const isSync = rawTrimmed.toLowerCase() === 'sync';
      let edgeLabel: string | undefined = rawTrimmed
        ? formatEdgeLabel(lang, rawTrimmed)
        : undefined;
      if (isSync) {
        const totalSync = syncEdgesByTarget.get(e.targetNodeId) ?? 1;
        const seen = syncSeenByTarget.get(e.targetNodeId) ?? 0;
        syncSeenByTarget.set(e.targetNodeId, seen + 1);
        if (totalSync > 1 && seen !== Math.floor(totalSync / 2)) {
          edgeLabel = undefined;
        }
      }

      const routePoints =
        src && tgt
          ? routeTwinEdge({
              source: {x: src.positionX, y: src.positionY, w: src.width, h: src.height},
              target: {x: tgt.positionX, y: tgt.positionY, w: tgt.width, h: tgt.height},
              sourceSide: sourceHandle as Side,
              targetSide: targetHandle as Side,
              obstacles: obstacleRects.filter((_, index) => {
                const owner = visibleGraphNodes[index]!;
                return owner.id !== src.id && owner.id !== tgt.id;
              }),
              xChannels,
              yChannels,
            })
          : [];
      // 连线画在阶段底板上方（zIndex 1）、任务卡片下方（卡片 zIndex 2），
      // 并走行列通道绕开卡片，不再压住节点文字。
      return {
        id: e.id,
        source: e.sourceNodeId,
        target: e.targetNodeId,
        sourceHandle,
        targetHandle,
        type: 'routed',
        zIndex: 1,
        data: {points: routePoints} satisfies RoutedEdgeData,
        animated: mode === 'run' && src?.status === 'running',
        label: edgeLabel,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 14,
          height: 14,
        },
        style: {
          stroke,
          strokeWidth: isFail || isLoop ? 1.8 : 1.4,
          strokeDasharray: isLoop ? '4 4' : undefined,
        },
      };
    });

    return {rfNodes: outNodes, rfEdges: outEdges};
  }, [
    nodes,
    edges,
    selectedNodeId,
    impactedCodes,
    mode,
    lang,
    onToggleCollapse,
    focusedAgent,
  ]);

  return (
    <div style={{flex: 1, minHeight: 0, width: '100%', display: 'flex', flexDirection: 'column'}}>
      {mode === 'design' && <div style={{padding: '8px 12px', borderBottom: '1px solid var(--border-card)', maxHeight: '40%', overflow: 'auto'}}>
        <button className="btn btn-soft" aria-expanded={showAssignments} onClick={() => setShowAssignments(v => !v)}>
          {tr(lang, '任务—智能体分配矩阵', 'Task–agent assignment matrix')} · {nodes.filter(n => n.kind === 'task').length}</button>
        <div className="hama-actions" style={{marginTop: 8}} aria-label={tr(lang, '智能体分配图例', 'Agent assignment legend')}>
          <button className="btn btn-sm" aria-pressed={focusedAgent === null} onClick={() => setFocusedAgent(null)}>{tr(lang, '全部', 'All')}</button>
          {agents.map(([key, node]) => <button key={key} className="btn btn-sm" aria-pressed={focusedAgent === key}
            style={{borderLeft: `4px solid ${agentColor(node)}`, background: focusedAgent === key ? 'var(--accent-soft)' : undefined}}
            onClick={() => setFocusedAgent(focusedAgent === key ? null : key)}>{formatDisplayValue(lang, node.assignedRole)} · {node.capabilityId}{node.assignedModel ? ` · ${node.assignedModel}` : ''}</button>)}
        </div>
        {showAssignments && <table style={{width: '100%', fontSize: 12, textAlign: 'left'}}>
          <thead><tr><th>{tr(lang, '任务 / 节点', 'Task / Node')}</th><th>{tr(lang, '角色', 'Role')}</th>
            <th>{tr(lang, '执行器 / 能力', 'Executor / Capability')}</th><th>{tr(lang, '依赖', 'Dependencies')}</th></tr></thead>
          <tbody>{nodes.filter(n => n.kind !== 'phase_container' && (!focusedAgent || assignment(n) === focusedAgent)).map(n => <tr key={n.id} style={{background: selectedNodeId === n.id ? 'var(--accent-soft)' : undefined}}>
            <td><button className="btn btn-sm" onClick={() => selectTask(n)}>{n.code} · {n.title}</button></td>
            <td>{formatDisplayValue(lang, n.assignedRole)}</td><td>{formatExecutorKind(lang, n.executorKind)} · {n.capabilityId}</td>
            <td>{edges.filter(e => e.targetNodeId === n.id).map(e => `${nodes.find(src => src.id === e.sourceNodeId)?.code ?? e.sourceNodeId} (${formatDisplayValue(lang, e.kind)})`).join(', ') || '—'}</td>
          </tr>)}</tbody>
        </table>}
      </div>}
      <div style={{flex: 1, minHeight: 120}}><ReactFlow
        ariaLabelConfig={{
          'controls.zoomIn.ariaLabel': tr(lang, '放大', 'Zoom in'),
          'controls.zoomOut.ariaLabel': tr(lang, '缩小', 'Zoom out'),
          'controls.fitView.ariaLabel': tr(lang, '适应画布', 'Fit view'),
          'controls.interactive.ariaLabel': tr(lang, '切换交互', 'Toggle interactivity'),
          'controls.ariaLabel': tr(lang, '画布控制', 'Canvas controls'),
          'minimap.ariaLabel': tr(lang, '缩略图', 'Mini map'),
          'node.a11yDescription.default': tr(lang, '按回车或空格选择节点，按方向键移动，按 Delete 删除，按 Escape 取消。', 'Press enter or space to select a node. Use arrow keys to move, Delete to remove and Escape to cancel.'),
          'node.a11yDescription.keyboardDisabled': tr(lang, '按回车或空格选择节点，按 Delete 删除，按 Escape 取消。', 'Press enter or space to select a node. Use Delete to remove and Escape to cancel.'),
          'edge.a11yDescription.default': tr(lang, '按回车或空格选择连线，按 Delete 删除，按 Escape 取消。', 'Press enter or space to select an edge. Use Delete to remove and Escape to cancel.'),
        }}
        onInit={setFlow}
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        elevateEdgesOnSelect={false}
        fitView
        fitViewOptions={{padding: 0.16}}
        onNodeClick={(_evt, node) => onSelectNode(node.id)}
      >
        <Background gap={18} size={1} color="#e2e8f0" />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={n => {
            if (n.type === 'phaseBox') {
              return '#eef2ff';
            }
            const gNode = (n.data as TwinNodeData | undefined)?.node;
            if (gNode?.kind === 'checkpoint') {
              return '#0d9488';
            }
            if (gNode?.kind === 'restore') {
              return '#ef4444';
            }
            if (gNode?.kind === 'human_gate') {
              return '#f59e0b';
            }
            return gNode ? agentColor(gNode) : '#94a3b8';
          }}
        />
      </ReactFlow></div>
    </div>
  );
}
