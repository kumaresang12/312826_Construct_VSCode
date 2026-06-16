import {
  ConnectionLineType,
  Controls,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import * as l10n from '@vscode/l10n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { vscode } from '../shared/vscode';
import { AddNodeDrawer } from './AddNodeDrawer';
import { BracketEdge } from './BracketEdge';
import { ConfigurationPanel } from './ConfigurationPanel';
import { JoinDiamondNode } from './JoinDiamondNode';
import { getLayoutedElements } from './layout';
import { AgentNode, PhaseNode, StepNode, ToolNode } from './nodes';
import './styles.css';

interface JourneyFile {
  name: string;
  nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    label?: string;
    condition?: string;
  }>;
}

import { isAdaptiveAgent } from '../../shared/agent-utils';

const nodeTypes = {
  phaseNode: PhaseNode,
  stepNode: StepNode,
  agentLogical: AgentNode,
  toolNode: ToolNode,
  joinDiamond: JoinDiamondNode,
};

const edgeTypes = {
  bracketEdge: BracketEdge,
};

const defaultEdgeOptions = {
  type: 'default' as const,
  animated: false,
};

interface SelectedNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

/**
 * Remaps schema node types to ReactFlow node types.
 *
 * - `journeyStep` without a `phase` data field becomes `phaseNode` (top-level stage)
 * - `journeyStep` with a `phase` data field becomes `stepNode` (activity within a phase)
 * - `agent` becomes `agentLogical` (circular agent node)
 * - All other types are kept as-is
 */
function remapNodeType(schemaType: string, data: Record<string, unknown>): string {
  if (schemaType === 'journeyStep' || !schemaType) {
    return data.phase || data.phaseNodeId ? 'stepNode' : 'phaseNode';
  }
  if (schemaType === 'agent') {
    return 'agentLogical';
  }
  if (schemaType === 'tool') {
    return 'toolNode';
  }
  return schemaType;
}

export function App() {
  const [journey, setJourney] = useState<JourneyFile | null>(null);
  const [drawerSourceNodeId, setDrawerSourceNodeId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<SelectedNode | null>(null);
  // True when the journey app is mounted inside the board's combined webview.
  // Detected via data-embedded attribute set on #journey-root in the combined HTML —
  // NOT by checking if #board-root exists (it always does in the combined page).
  const [isEmbedded] = useState(() => {
    const el = document.getElementById('journey-root');
    return el?.dataset.embedded === 'true';
  });
  // Set to true when the extension host broadcasts sign-out; shows a lock screen.
  const [authRequired, setAuthRequired] = useState(false);

  const handleAddNode = useCallback((nodeId: string) => {
    setDrawerSourceNodeId(nodeId);
  }, []);

  const handleRemoveNode = useCallback((nodeId: string) => {
    vscode.postMessage({ type: 'removeNodeRequest', nodeId });
  }, []);

  /** Called when the user clicks ➕ on a PhaseNode — opens the Add Phase drawer. */
  const handleAddPhase = useCallback((nodeId: string) => {
    vscode.postMessage({ type: 'addPhaseRequest', insertAfterPhaseNodeId: nodeId });
  }, []);

  /** Called when the user clicks 🗑 on a PhaseNode — triggers phase removal. */
  const handleRemovePhase = useCallback((nodeId: string) => {
    vscode.postMessage({ type: 'removePhaseRequest', phaseNodeId: nodeId });
  }, []);

  const handleNodeClick = useCallback(
    (nodeId: string) => {
      console.log('[Journey] Node clicked:', nodeId);
      if (!journey) {
        console.log('[Journey] No journey data');
        return;
      }
      const node = journey.nodes.find((n) => n.id === nodeId);
      if (!node) {
        console.log('[Journey] Node not found:', nodeId);
        return;
      }

      console.log('[Journey] Node data:', node.data);
      console.log('[Journey] Node type:', node.type);
      console.log('[Journey] Is adaptive agent?', isAdaptiveAgent(node.data));

      // Check if this is an AGENT node (not a step) with adaptive agent mapping
      // Only agent nodes (type='agent') should open the admin panel, not steps
      const isAgentNode = node.type === 'agent';
      if (isAgentNode && isAdaptiveAgent(node.data)) {
        console.log('[Journey] Opening admin panel for adaptive agent');
        const message = {
          type: 'openAdminPanel',
          nodeId: node.id,
          // workflowId lives on the journey root, not the node — merge it in so
          // the admin panel can remap the deployed agent onto this step. (.journey
          // files don't carry planVersion, and the remap doesn't need it.)
          nodeData: {
            ...node.data,
            workflowId: (journey as { workflowId?: string }).workflowId ?? '',
          },
        };
        console.log('[Journey] Posting message:', message);
        console.log('[Journey] vscode object:', typeof vscode);
        vscode.postMessage(message);
        console.log('[Journey] Message posted successfully');
        return;
      }

      const hasOutgoingFlow = journey.edges.some((e) => e.source === nodeId);
      if (hasOutgoingFlow) {
        console.log('[Journey] Node has outgoing flow, ignoring click');
        return;
      }

      setSelectedNode({
        id: node.id,
        type: remapNodeType(node.type || 'journeyStep', node.data),
        data: node.data,
      });
    },
    [journey]
  );

  useEffect(() => {
    // When embedded inside the board webview (#board-root exists), the journey
    // app signals with 'journeyReady' so the board provider can distinguish it
    // from the board's own 'ready' message and send journey content back.
    const readyType = isEmbedded ? 'journeyReady' : 'ready';

    const handler = (event: MessageEvent) => {
      const msg = event.data as { type?: string; target?: 'board' | 'journey'; content?: string };
      // In embedded mode only accept targeted journey payloads.
      // In standalone mode accept un-targeted update payloads for compatibility.
      const isExpected = isEmbedded
        ? msg.type === 'journeyContent' && msg.target === 'journey'
        : msg.type === 'update' && (msg.target === undefined || msg.target === 'journey');

      if (isExpected) {
        try {
          const parsed = msg.content ? JSON.parse(msg.content) : null;
          setJourney(parsed);
        } catch {
          setJourney(null);
        }
      }
      // Sign-out broadcast from the extension host — show lock screen so project
      // data is no longer visible after the session ends.
      if (msg.type === 'authRequired') {
        setAuthRequired(true);
      }
      // Sign-in broadcast from the extension host — unlock the journey so project
      // data is visible again after successful authentication.
      if (msg.type === 'authSignedIn') {
        setAuthRequired(false);
      }
    };
    window.addEventListener('message', handler);
    vscode.postMessage({ type: readyType });
    return () => window.removeEventListener('message', handler);
  }, [isEmbedded]);

  useEffect(() => {
    if (!journey) {
      return;
    }
    setSelectedNode((prev) => {
      if (!prev) {
        return null;
      }
      const node = journey.nodes.find((n) => n.id === prev.id);
      if (!node) {
        return null;
      }
      return {
        id: node.id,
        type: remapNodeType(node.type || 'journeyStep', node.data),
        data: node.data,
      };
    });
  }, [journey]);

  // Ref to the ReactFlow instance so we can call fitView() when the panel
  // becomes visible again (board → journey toggle) without re-fetching data.
  const rfInstanceRef = useRef<{ fitView: (opts?: object) => void } | null>(null);

  const fitViewSafe = useCallback(() => {
    const FIT_OPTS = { padding: 0.15, maxZoom: 1.2 };
    // Fire across multiple frames so at least one lands after the browser has
    // repainted the visibility change and ReactFlow has measured the container.
    const attempt = () => rfInstanceRef.current?.fitView(FIT_OPTS);
    // Frame 1: immediate rAF
    requestAnimationFrame(() => {
      attempt();
      // Frame 2: one more rAF after the first paint
      requestAnimationFrame(() => {
        attempt();
        // Final fallback at 250ms for slow paints
        setTimeout(attempt, 250);
      });
    });
  }, []);

  useEffect(() => {
    window.addEventListener('construct:journeyShow', fitViewSafe);
    return () => window.removeEventListener('construct:journeyShow', fitViewSafe);
  }, [fitViewSafe]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    if (!journey) {
      setNodes([]);
      setEdges([]);
      return;
    }

    const rawNodes: Node[] = journey.nodes.map((n) => ({
      id: n.id,
      type: remapNodeType(n.type || 'journeyStep', n.data),
      data: {
        ...n.data,
        onAdd: handleAddNode,
        onRemove: handleRemoveNode,
        onAddPhase: handleAddPhase,
        onRemovePhase: handleRemovePhase,
        onNodeClick: handleNodeClick,
        _nodeId: n.id,
      },
      position: { x: 0, y: 0 },
    }));

    const rawEdges: Edge[] = journey.edges.map((e) => {
      const displayLabel = e.label ?? e.condition;
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        ...(displayLabel ? { label: displayLabel } : {}),
      };
    });

    const layouted = getLayoutedElements(rawNodes, rawEdges);
    setNodes(layouted.nodes);
    setEdges(layouted.edges);
    // Re-fit after node data arrives or changes (covers the case where data
    // comes in after onInit has already fired with an empty graph).
    fitViewSafe();
  }, [
    journey,
    handleAddNode,
    handleRemoveNode,
    handleAddPhase,
    handleRemovePhase,
    handleNodeClick,
    fitViewSafe,
  ]);

  const onInit = useCallback((instance: { fitView: (opts?: object) => void }) => {
    rfInstanceRef.current = instance;
    instance.fitView({ padding: 0.15, maxZoom: 1.2 });
  }, []);

  if (authRequired) {
    return (
      <div className="journey-signed-out">
        <span className="codicon codicon-lock journey-signed-out__icon" />
        <p className="journey-signed-out__title">{l10n.t('Session ended')}</p>
        <p className="journey-signed-out__body">
          {l10n.t('You have been signed out. Please sign in via the chat panel to continue.')}
        </p>
      </div>
    );
  }

  if (!journey) {
    return (
      <div className="journey-empty">
        <p>No journey data.</p>
      </div>
    );
  }

  return (
    <div className="journey-container">
      <div className="journey-construct-area">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={defaultEdgeOptions}
          connectionLineType={ConnectionLineType.Bezier}
          nodesConnectable={false}
          elementsSelectable={true}
          fitView
          fitViewOptions={{ padding: 0.15, maxZoom: 1.2 }}
          onInit={onInit}
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} />
        </ReactFlow>
        {drawerSourceNodeId && (
          <AddNodeDrawer
            sourceNodeId={drawerSourceNodeId}
            onClose={() => setDrawerSourceNodeId(null)}
          />
        )}
      </div>
      {selectedNode && (
        <ConfigurationPanel
          nodeId={selectedNode.id}
          nodeType={selectedNode.type}
          nodeData={selectedNode.data}
          onClose={() => setSelectedNode(null)}
        />
      )}
    </div>
  );
}
