/**
 * Journey action metadata shared between extension host and webview.
 *
 * Canonical definition — both sides import from here to stay in sync.
 *
 * @module shared/journey-actions
 */

/**
 * Structured metadata for a journey graph action.
 *
 * Passed from the Journey editor to the chat command when the user
 * interacts with a graph node. The chat displays a contextual card
 * and submits a prompt to the LLM.
 */
export type JourneyActionMeta =
  | {
      action: 'add';
      nodeType: string;
      label: string;
      sourceNodeId: string;
      description?: string;
      sourceNodeType?: string;
      sourceNodeLabel?: string;
    }
  | {
      action: 'remove';
      nodeId: string;
      nodeType?: string;
      label?: string;
    }
  | {
      action: 'update';
      nodeId: string;
      nodeType?: string;
      label?: string;
      data: Record<string, unknown>;
    }
  | {
      action: 'mapAgent';
      nodeId: string;
      label?: string;
      agentId: string;
      agentName?: string;
      provider?: string;
      model?: string;
    }
  | {
      action: 'removeAgentMapping';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'mapTool';
      nodeId: string;
      label?: string;
      toolId: string;
      toolName?: string;
      serverName?: string;
    }
  | {
      action: 'removeToolMapping';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'addUser';
      nodeId: string;
      label?: string;
      userName: string;
      role?: string;
    }
  | {
      action: 'removeUser';
      nodeId: string;
      label?: string;
      userName: string;
    }
  | {
      action: 'useAlternateAgent';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'clearStepAgent';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'executeWorkflow';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'stopWorkflow';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'pauseWorkflow';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'resumeWorkflow';
      nodeId: string;
      label?: string;
    }
  | {
      action: 'addPhase';
      label: string;
      description?: string;
      insertAfterPhaseName?: string | null;
    }
  | {
      action: 'removePhase';
      label: string;
    }
  | {
      action: 'modifyStep';
      nodeId: string;
      label?: string;
      phaseName?: string;
      subPhaseName?: string;
    }
  | {
      action: 'configure_adaptive_agent';
      nodeId?: string;
      label?: string;
      config: Record<string, unknown>;
      workflow_id?: string;
      step_number?: number;
      plan_version?: string;
    }
  | {
      action: 'build_adaptive_agent';
      agent_id: string;
    }
  | {
      action: 'deploy_adaptive_agent';
      agent_id: string;
    }
  | {
      action: 'test_adaptive_agent';
      agent_id: string;
    }
  | {
      action: 'refine_adaptive_agent_instruction';
    };
