/**
 * Journey domain types.
 *
 * Re-exports JourneyActionMeta from shared/ (canonical definition)
 * and defines the ACTION_TOOL_MAP for tool restriction during journey actions.
 *
 * @module journey/types
 */

import type { JourneyActionMeta } from '../../shared/journey-actions';
export type { JourneyActionMeta };

/**
 * Maps each journey action to the tool name(s) the LLM is allowed to call.
 * Used by the chat view to restrict tools when submitting a journey action prompt.
 */
export const ACTION_TOOL_MAP: Record<JourneyActionMeta['action'], readonly string[] | undefined> = {
  add: ['add_journey_node', 'add_journey_edge', 'read_journey'],
  remove: ['remove_journey_node', 'read_journey'],
  update: ['update_journey_node', 'read_journey'],
  mapAgent: ['map_journey_agent', 'read_journey'],
  removeAgentMapping: ['remove_journey_agent_mapping', 'read_journey'],
  mapTool: ['map_journey_tool', 'read_journey'],
  removeToolMapping: ['remove_journey_tool_mapping', 'read_journey'],
  addUser: ['add_journey_user', 'read_journey'],
  removeUser: ['remove_journey_user', 'read_journey'],
  useAlternateAgent: [],
  clearStepAgent: [],
  executeWorkflow: [],
  stopWorkflow: [],
  pauseWorkflow: [],
  resumeWorkflow: [],
  configure_adaptive_agent: [],
  build_adaptive_agent: [],
  deploy_adaptive_agent: [],
  test_adaptive_agent: [],
  refine_adaptive_agent_instruction: [],
  // Phase-level operations need the full tool catalog to write .journey/.board/plan files
  addPhase: undefined,
  removePhase: undefined,
  // Modify step needs full tool catalog to regenerate all three artifact files
  modifyStep: undefined,
};
