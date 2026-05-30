/**
 * Schema and types for the `.board` artifact.
 *
 * A `.board` file is a JSON document that represents the same execution
 * payload as a structured kanban-style board:
 *
 *   Phase (collapsible row)
 *     └── SubPhase (column card)
 *           └── Activity (step card, expandable)
 *
 * It is generated alongside `.journey` and `plan.md` whenever the backend
 * fires an `execution_payload_ready` event.
 *
 * @module journey/board-schema
 */

import { z } from 'zod';

/** File extension for board files. */
export const BOARD_EXTENSION = '.board';

const boardAgentSchema = z.object({
  agentId: z.string().optional(),
  agentName: z.string().optional().describe('Display name of the agent'),
  agentType: z.string().optional().describe('e.g. aws_bedrock, openai'),
});

const alternateAgentSchema = z.object({
  agentId: z.string(),
  agentName: z.string().optional(),
  provider: z.string().optional(),
  skills: z.array(z.string()).optional(),
  score: z.number().optional(),
  justification: z.string().optional(),
});

const boardActivitySchema = z.object({
  id: z.string().describe('Unique activity id, e.g. step-1'),
  stepNumber: z.string().optional().describe('Step number string, e.g. "Step: 1"'),
  name: z.string().describe('Activity display name'),
  description: z.string().optional().describe('What this activity does'),
  status: z.enum(['yet_to_start', 'in_progress', 'completed', 'failed']).default('yet_to_start'),
  skills: z.array(z.string()).optional(),
  agent: boardAgentSchema.optional().describe('Assigned agent'),
  toolName: z.string().optional().describe('Assigned tool name, if any'),
  alternateAgents: z.array(alternateAgentSchema).optional().describe('Secondary matched agents'),
});

const boardSubPhaseSchema = z.object({
  id: z.string().describe('Unique sub-phase id, e.g. subphase-1-1'),
  name: z.string().describe('Sub-phase display name, e.g. "Baseline Analysis"'),
  description: z.string().optional(),
  status: z.enum(['yet_to_start', 'in_progress', 'completed', 'failed']).default('yet_to_start'),
  activities: z.array(boardActivitySchema),
});

const boardPhaseSchema = z.object({
  id: z.string().describe('Unique phase id, e.g. phase-1'),
  name: z.string().describe('Phase display name, e.g. "Phase 1: Discover & Envision"'),
  description: z.string().optional(),
  status: z.enum(['yet_to_start', 'in_progress', 'completed', 'failed']).default('yet_to_start'),
  subPhases: z.array(boardSubPhaseSchema),
});

export const boardSchema = z.object({
  /** Schema version — increment when the shape changes. */
  version: z.literal(1),
  workflowId: z.string(),
  planVersion: z.number().optional(),
  title: z.string().describe('Human-readable board title derived from the journey slug'),
  description: z.string().optional(),
  createdAt: z.string().describe('ISO 8601 timestamp'),
  phases: z.array(boardPhaseSchema),
});

export type Board = z.infer<typeof boardSchema>;
export type BoardPhase = z.infer<typeof boardPhaseSchema>;
export type BoardSubPhase = z.infer<typeof boardSubPhaseSchema>;
export type BoardActivity = z.infer<typeof boardActivitySchema>;
export type BoardAgent = z.infer<typeof boardAgentSchema>;
export type AlternateAgent = z.infer<typeof alternateAgentSchema>;
