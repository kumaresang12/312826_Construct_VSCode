/**
 * Pure, read-only ReactFlow journey graph component.
 *
 * Accepts a `JourneyData` prop and renders the graph using the same
 * node types, edge types, and layout engine as the journey editor.
 * No vscode messaging — fully self-contained.
 *
 * Used by:
 *  - webview/journey/App.tsx (journey editor wraps this)
 *  - webview/chat/App.tsx (inline preview inside ExecutionPayloadCard)
 */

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
import { useCallback, useEffect } from 'react';
import { BracketEdge } from './BracketEdge';
import { JoinDiamondNode } from './JoinDiamondNode';
import { getLayoutedElements } from './layout';
import { AgentNode, PhaseNode, StepNode, ToolNode } from './nodes';

export interface JourneyData {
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

const NODE_TYPES = {
  phaseNode: PhaseNode,
  stepNode: StepNode,
  agentLogical: AgentNode,
  toolNode: ToolNode,
  joinDiamond: JoinDiamondNode,
};

const EDGE_TYPES = {
  bracketEdge: BracketEdge,
};

const DEFAULT_EDGE_OPTIONS = {
  type: 'default' as const,
  animated: false,
};

/** Maps schema node types to ReactFlow node types (mirrors journey/App.tsx). */
function remapNodeType(schemaType: string, data: Record<string, unknown>): string {
  if (schemaType === 'journeyStep' || !schemaType) {
    return (data.phase || data.phaseNodeId) ? 'stepNode' : 'phaseNode';
  }
  if (schemaType === 'agent') {
    return 'agentLogical';
  }
  if (schemaType === 'tool') {
    return 'toolNode';
  }
  return schemaType;
}

interface JourneyGraphProps {
  journey: JourneyData;
  /** Height of the graph container in px (default: 400). */
  height?: number;
}

export function JourneyGraph({ journey, height = 400 }: JourneyGraphProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const rawNodes: Node[] = journey.nodes.map((n) => ({
      id: n.id,
      type: remapNodeType(n.type || 'journeyStep', n.data),
      data: { ...n.data, _nodeId: n.id },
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
  }, [journey, setNodes, setEdges]);

  const onInit = useCallback((instance: { fitView: () => void }) => {
    instance.fitView();
  }, []);

  return (
    <div style={{ width: '100%', height }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
        connectionLineType={ConnectionLineType.Bezier}
        nodesConnectable={false}
        elementsSelectable={false}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1.2 }}
        onInit={onInit}
        proOptions={{ hideAttribution: true }}
      >
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
