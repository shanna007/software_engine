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

      return {
        id: e.id,
        source: e.sourceNodeId,
        target: e.targetNodeId,
        sourceHandle,
        targetHandle,
        type: 'smoothstep',
        zIndex: 10,
        animated: mode === 'run' && src?.status === 'running',
        label: edgeLabel,
        labelStyle: {fontSize: 10, fontWeight: 600, fill: '#334155'},
        labelShowBg: Boolean(edgeLabel),
        labelBgStyle: {fill: '#ffffff', fillOpacity: 0.94},
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 4,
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
