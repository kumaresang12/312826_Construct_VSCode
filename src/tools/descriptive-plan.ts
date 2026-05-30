/**
 * Descriptive plan tools for CRUD operations on structured plans (markdown files).
 *
 * The LLM should prefer these over dumping long plans into the chat,
 * keeping the conversation focused while producing concrete artifacts.
 *
 * @module tools/descriptive-plan
 */

import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ToolError } from '@anthropic-ai/sdk/lib/tools/ToolError';
import * as vscode from 'vscode';
import { z } from 'zod';
import { wrapToolError } from './errors';
import {
  assertPathInWorkspace,
  DEFAULT_EXCLUDE_PATTERN,
  ensureParentDirectory,
} from './filesystem/path-utils';
import { writeTextDocumentAndSave } from './filesystem/write-text-document';
import { withMeta } from './meta';
import type { RequestApproval } from './types';

/** File extension required for plan files. */
const PLAN_EXTENSION = '.md';

/** Default subdirectory for plan files when no directory is specified. */
const PLANS_DIR = 'plans';

/**
 * Validates that a plan path is workspace-relative and points to markdown.
 *
 * @param path - Relative workspace path for the plan file
 * @throws {ToolError} If the path is outside the workspace or not a `.md` file
 */
function assertPlanPath(path: string): void {
  if (!path.endsWith(PLAN_EXTENSION)) {
    throw new ToolError(`Plan path must end with ${PLAN_EXTENSION}: ${path}`);
  }
  assertPathInWorkspace(path);
}

/**
 * Ensures plan paths live under the `plans/` directory.
 * When the caller supplies a bare filename (no `/`), it is prefixed with `plans/`.
 */
function normalizePlanPath(path: string): string {
  if (!path.includes('/')) {
    return `${PLANS_DIR}/${path}`;
  }
  return path;
}

interface PlanAgent {
  name: string;
  description?: string;
}

interface PlanStep {
  name: string;
  description?: string;
  agents?: PlanAgent[];
}

interface PlanSubPhase {
  name: string;
  description?: string;
  steps?: PlanStep[];
}

interface PlanPhase {
  name: string;
  description?: string;
  subPhases?: PlanSubPhase[];
  steps?: PlanStep[];
}

function renderSteps(steps: PlanStep[], headingLevel: '###' | '####'): string {
  let out = '';
  for (const step of steps) {
    out += `\n\n${headingLevel} ${step.name}`;
    if (step.description) {
      out += `\n\n${step.description}`;
    }
    if (step.agents && step.agents.length > 0) {
      out += '\n\n**Agents:**';
      for (const agent of step.agents) {
        out += agent.description
          ? `\n- **${agent.name}** -- ${agent.description}`
          : `\n- **${agent.name}**`;
      }
    }
  }
  return out;
}

function renderPhases(phases: PlanPhase[]): string {
  const sections: string[] = [];
  for (const phase of phases) {
    let section = `## ${phase.name}`;
    if (phase.description) {
      section += `\n\n${phase.description}`;
    }
    if (phase.subPhases && phase.subPhases.length > 0) {
      for (const sub of phase.subPhases) {
        section += `\n\n### ${sub.name}`;
        if (sub.description) {
          section += `\n\n${sub.description}`;
        }
        if (sub.steps && sub.steps.length > 0) {
          section += renderSteps(sub.steps, '####');
        }
      }
    } else if (phase.steps && phase.steps.length > 0) {
      section += renderSteps(phase.steps, '###');
    }
    sections.push(section);
  }
  return sections.join('\n\n');
}

/** Builds markdown for a plan file with heading, optional freeform content, and optional phases. @internal */
function buildPlanMarkdown(title: string, content?: string, phases?: PlanPhase[]): string {
  const parts = [`# ${title}`];
  if (content) {
    parts.push(content);
  }
  if (phases && phases.length > 0) {
    parts.push(renderPhases(phases));
  }
  return parts.join('\n\n');
}

/** Parses markdown into title (from first # heading) and raw body. @internal */
function parsePlanMarkdown(markdown: string): { title: string; body: string } {
  const headingMatch = markdown.match(/^# (.+)$/m);
  const title = headingMatch?.[1] ?? 'Untitled';

  if (!headingMatch) {
    return { title, body: markdown };
  }

  const headingIndex = markdown.indexOf(headingMatch[0]);
  const bodyStart = headingIndex + headingMatch[0].length;
  const body = markdown.slice(bodyStart).replace(/^\s*\n/, '');
  return { title, body };
}

/**
 * Creates all descriptive plan tools scoped to the workspace.
 *
 * @param workspaceFolder - Workspace root URI; input paths are relative to this
 * @param requestApproval - Optional callback to gate destructive ops behind user approval
 * @returns Array of betaZodTool instances for the chat runner
 */
export function createDescriptivePlanTools(
  workspaceFolder: vscode.Uri,
  requestApproval?: RequestApproval
) {
  const stepSchema = z.object({
    name: z
      .string()
      .describe("Display name for the step, e.g. 'Define requirements', 'Build prototype'"),
    description: z.string().optional().describe('Brief summary of what happens in this step'),
    agents: z
      .array(
        z.object({
          name: z
            .string()
            .describe("Display name for the agent, e.g. 'Code Review Agent', 'Data Analyst'"),
          description: z.string().optional().describe('Brief summary of what the agent does'),
        })
      )
      .optional()
      .describe('Agents involved in this step'),
  });

  const subPhaseSchema = z.object({
    name: z
      .string()
      .describe("Display name for the sub-phase, e.g. 'Baseline Analysis', 'Risk Profiling'"),
    description: z.string().optional().describe('Brief summary of what this sub-phase covers'),
    steps: z.array(stepSchema).optional().describe('Steps within this sub-phase'),
  });

  const phaseSchema = z.object({
    name: z
      .string()
      .describe("Display name for the phase, e.g. 'Phase 1: Discovery', 'Phase 2: Implementation'"),
    description: z.string().optional().describe('Brief summary of what this phase covers'),
    subPhases: z
      .array(subPhaseSchema)
      .optional()
      .describe(
        "Sub-phases within this phase (e.g. 'Baseline Analysis', 'Risk Profiling'). " +
          'Use when the backend provides subPhase groupings. Steps go inside sub-phases. ' +
          "Mutually exclusive with top-level 'steps' — use one or the other."
      ),
    steps: z
      .array(stepSchema)
      .optional()
      .describe('Steps directly within this phase (use when there are no sub-phases).'),
  });

  const createPlan = betaZodTool({
    name: 'create_descriptive_plan',
    description:
      'Save a concrete, detailed plan as a markdown file instead of presenting long plans in the chat. ' +
      'Use this whenever you need to lay out a multi-step plan, architecture decision, or strategy. ' +
      'Structure the plan using phases, steps, and agents to align with the journey model. ' +
      'After creating the plan, use open_file to show it to the user.',
    inputSchema: z.object({
      path: z.string().describe('Relative path for the plan file (must end with .md)'),
      title: z.string().describe('Plan title, used as the markdown heading'),
      content: z
        .string()
        .optional()
        .describe('Optional freeform markdown (rendered before structured phases)'),
      phases: z
        .array(phaseSchema)
        .optional()
        .describe('Structured plan broken into phases, steps, and agents'),
    }),
    run: async (input) => {
      const path = normalizePlanPath(input.path);
      assertPlanPath(path);

      if (!input.content && (!input.phases || input.phases.length === 0)) {
        throw new ToolError("Provide at least one of 'content' or 'phases'");
      }

      if (requestApproval) {
        await requestApproval(`Create plan "${input.title}" at ${path}?`);
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, path);
      try {
        await ensureParentDirectory(workspaceFolder, path);
        const markdown = buildPlanMarkdown(input.title, input.content, input.phases);
        await writeTextDocumentAndSave(uri, markdown);
        return `Created plan "${input.title}" at ${path}`;
      } catch (err) {
        throw wrapToolError('create plan at', path, err);
      }
    },
  });

  const updatePlan = betaZodTool({
    name: 'update_descriptive_plan',
    description:
      'Update an existing plan markdown file. Can update the title, content, phases, or any combination. ' +
      'When content or phases are provided, the entire body is rebuilt from the new values. ' +
      'The plan file must already exist (use create_descriptive_plan to create new plans).',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the plan file (must end with .md)'),
      title: z.string().optional().describe('New plan title (replaces the existing heading)'),
      content: z.string().optional().describe('New freeform markdown (replaces freeform section)'),
      phases: z
        .array(phaseSchema)
        .optional()
        .describe('New structured phases (replaces structured section)'),
    }),
    run: async (input) => {
      const path = normalizePlanPath(input.path);
      assertPlanPath(path);

      if (input.title === undefined && input.content === undefined && input.phases === undefined) {
        throw new ToolError("Provide at least one of 'title', 'content', or 'phases' to update");
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, path);
      try {
        const data = await vscode.workspace.fs.readFile(uri);
        const existing = Buffer.from(data).toString();
        const { title: currentTitle, body: currentBody } = parsePlanMarkdown(existing);

        const newTitle = input.title ?? currentTitle;
        const hasBodyUpdate = input.content !== undefined || input.phases !== undefined;
        const markdown = hasBodyUpdate
          ? buildPlanMarkdown(newTitle, input.content, input.phases)
          : buildPlanMarkdown(newTitle, currentBody);

        await writeTextDocumentAndSave(uri, markdown);
        return `Updated plan "${newTitle}" at ${path}`;
      } catch (err) {
        throw wrapToolError('update plan at', path, err);
      }
    },
  });

  const deletePlan = betaZodTool({
    name: 'delete_descriptive_plan',
    description: 'Delete a plan markdown file from the workspace.',
    inputSchema: z.object({
      path: z.string().describe('Relative path to the plan file to delete (must end with .md)'),
    }),
    run: async (input) => {
      const path = normalizePlanPath(input.path);
      assertPlanPath(path);

      if (requestApproval) {
        await requestApproval(`Delete plan at "${path}"?`);
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, path);
      try {
        await vscode.workspace.fs.delete(uri);
        return `Deleted plan at ${path}`;
      } catch (err) {
        throw wrapToolError('delete plan at', path, err);
      }
    },
  });

  const listPlans = betaZodTool({
    name: 'list_plans',
    description: 'List all plan (.md) files. Defaults to the plans/ directory.',
    inputSchema: z.object({
      directory: z
        .string()
        .optional()
        .describe(
          'Relative directory path to search for plans. ' + "Defaults to 'plans/' when omitted."
        ),
    }),
    run: async (input) => {
      const dir = input.directory?.replace(/\/+$/, '') ?? PLANS_DIR;
      assertPathInWorkspace(dir);

      const glob = `${dir}/**/*.md`;
      const pattern = new vscode.RelativePattern(workspaceFolder, glob);
      const uris = await vscode.workspace.findFiles(pattern, DEFAULT_EXCLUDE_PATTERN);

      if (uris.length === 0) {
        return `No plan files found in ${dir}`;
      }

      const paths = uris.map((uri) => vscode.workspace.asRelativePath(uri, false)).sort();

      return paths.join('\n');
    },
  });

  const PLAN_STAGES = ['THINKING', 'PLAN_READY'] as const;

  return [
    withMeta(createPlan, {
      stages: PLAN_STAGES,
      categories: ['architect'],
      gate: { satisfies: 'has_plan', markers: ['created plan'] },
      instruction:
        'Use this tool to save plans as markdown files instead of presenting long plans in chat. ' +
        'Structure plans using phases, steps, and agents to align with the journey model. ' +
        'After creating a plan in the THINKING stage, advance the workflow.',
    }),
    withMeta(updatePlan, {
      stages: PLAN_STAGES,
      categories: ['architect'],
      gate: { satisfies: 'has_plan', markers: ['updated plan'] },
    }),
    withMeta(deletePlan, { stages: PLAN_STAGES, categories: ['architect'] }),
    withMeta(listPlans, { stages: PLAN_STAGES, categories: ['architect'] }),
  ];
}
