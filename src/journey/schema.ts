/**
 * Journey zod schemas, inferred types, and constants.
 *
 * Defines JourneyNode (journeyStep | agent), JourneyEdge, and Journey.
 *
 * @module journey/schema
 */

import { z } from 'zod';

/** File extension for journey workflow files. */
export const JOURNEY_EXTENSION = '.journey';

/** Description for icon fields: codicon CSS class names, never emojis. */
export const ICON_DESC =
  'Codicon CSS class name, never an emoji. ' +
  'Examples: codicon-zap, codicon-hubot, codicon-package, codicon-database, codicon-key, ' +
  'codicon-lock, codicon-mail, codicon-globe, codicon-cloud, codicon-server, codicon-person, ' +
  'codicon-comment, codicon-bell, codicon-search, codicon-shield, codicon-terminal, codicon-tools, ' +
  'codicon-gear, codicon-file, codicon-verified, codicon-link, codicon-megaphone, codicon-calendar, ' +
  'codicon-send, codicon-credit-card, codicon-graph, codicon-pulse, codicon-git-compare, codicon-play';

const agentDataSchema = z
  .object({
    label: z.string().describe('Display label'),
    description: z.string().optional().describe('What the agent does'),
    icon: z
      .string()
      .optional()
      .describe(ICON_DESC + '. Default: codicon-hubot'),
    agentType: z.string().optional().describe('e.g. conversational, reactive, autonomous'),
  })
  .passthrough();

const agentMappingSchema = z
  .object({
    agentId: z.string().describe('ID of the mapped agent'),
    agentName: z.string().optional().describe('Display name of the agent'),
    category: z.string().optional().describe('Agent category (e.g. Strategy)'),
    provider: z.string().optional().describe('AI provider (e.g. Google, OpenAI)'),
    model: z.string().optional().describe('Model name (e.g. Gemini, GPT-4)'),
    cost: z.string().optional().describe('Cost description (e.g. $29 Per Month)'),
    rating: z.number().optional().describe('Agent rating (0-5)'),
    about: z.string().optional().describe('Agent description'),
  })
  .passthrough();

const toolMappingSchema = z
  .object({
    toolId: z.string().describe('ID of the mapped tool (e.g. mcp__server__tool)'),
    toolName: z.string().optional().describe('Display name of the tool'),
    serverName: z.string().optional().describe('MCP server name'),
    description: z.string().optional().describe('What the tool does'),
  })
  .passthrough();

const assignedUserSchema = z.object({
  name: z.string().describe('User display name'),
  email: z.string().optional().describe('User email'),
  role: z.string().optional().describe('Role (e.g. Owner, Contributor)'),
});

const historyEntrySchema = z.object({
  timestamp: z.string().describe('ISO 8601 timestamp'),
  event: z.string().describe('Description of what happened'),
});

const journeyStepDataSchema = z
  .object({
    phase: z.string().optional().describe('Workflow phase display name (e.g. Discovery, Planning)'),
    phaseNodeId: z
      .string()
      .optional()
      .describe(
        'Node ID of the parent subphase node. Set this on step nodes to link by ID instead of name, ' +
          'preventing collisions when two subphases share the same display name.'
      ),
    subPhase: z.string().optional().describe('Sub-phase within a phase (e.g. Baseline Analysis)'),
    stepNumber: z.string().optional().describe("Step number (e.g. '1', '2a')"),
    stepName: z.string().optional().describe('Display name'),
    stepDescription: z.string().optional().describe('What happens in this step'),
    stepType: z.string().optional().describe('Step categorization'),
    mapStep: z.string().optional().describe('Link to another step'),
    status: z
      .enum(['pending', 'approved', 'in_progress', 'completed', 'failed'])
      .optional()
      .describe('Approval / execution status'),
    inferredSkills: z.array(z.string()).optional().describe('Skills or capabilities used'),
    agentMetadata: z
      .object({
        agentName: z.string().optional(),
        agentType: z.string().optional(),
      })
      .passthrough()
      .optional()
      .describe('Agent that executes this step'),
    agentMapping: agentMappingSchema.optional().describe('Mapped agent configuration'),
    toolMapping: toolMappingSchema.optional().describe('Mapped tool configuration'),
    assignedUsers: z.array(assignedUserSchema).optional().describe('Users assigned to this step'),
    history: z.array(historyEntrySchema).optional().describe('Activity log entries'),
    contextRequirements: z
      .array(z.string())
      .optional()
      .describe('What this step needs from prior steps or the conversation'),
    contextOutput: z.string().optional().describe('What this step produces for downstream steps'),
  })
  .passthrough();

const toolDataSchema = z
  .object({
    label: z.string().describe('Display label (tool name)'),
    description: z.string().optional().describe('What the tool does'),
    icon: z
      .string()
      .optional()
      .describe(ICON_DESC + '. Default: codicon-tools'),
    toolName: z
      .string()
      .optional()
      .describe('Fully-qualified tool name (e.g. salesforce__salesforce_metadata)'),
    score: z.number().optional().describe('Match confidence score (0–1)'),
  })
  .passthrough();

/**
 * Discriminated union of journey node types.
 * Journeys use a three-type model: `journeyStep` (phases and steps), `agent`, and `tool`.
 */
export const journeyNodeSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string(),
    type: z.literal('agent'),
    data: agentDataSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('tool'),
    data: toolDataSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('journeyStep'),
    data: journeyStepDataSchema,
  }),
]);

/** Schema for a flow edge connecting two nodes. */
export const journeyEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  label: z.string().optional(),
  condition: z.string().optional(),
  contextMapping: z.string().optional().describe('What context flows from source to target'),
});

export const journeySchema = z.object({
  name: z.string(),
  workflowId: z.string().optional().describe('Backend workflow identifier for control actions'),
  planVersion: z.number().optional().describe('Current plan version'),
  nodes: z.array(journeyNodeSchema),
  edges: z.array(journeyEdgeSchema),
});

export type Journey = z.infer<typeof journeySchema>;
export type JourneyNode = z.infer<typeof journeyNodeSchema>;
export type JourneyEdge = z.infer<typeof journeyEdgeSchema>;
