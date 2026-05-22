/**
 * Unit tests for buildJourneyFromPayload.
 *
 * Covers:
 *  - 2-level (legacy) payload: no subPhase → phase → step structure
 *  - 3-level (v4) payload: subPhase present → phase → subPhase → step structure
 *  - Mixed field names: stepNumber/step_number, stepName/step_name, agentCard/agentName
 *
 * @module test/from-execution-payload.test
 */

import * as assert from 'assert';
import { buildJourneyFromPayload } from '../journey/from-execution-payload';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nodeIds(journey: ReturnType<typeof buildJourneyFromPayload>): string[] {
  return journey.nodes.map((n) => n.id);
}

function nodeById(journey: ReturnType<typeof buildJourneyFromPayload>, id: string) {
  return journey.nodes.find((n) => n.id === id);
}

function edgePairs(journey: ReturnType<typeof buildJourneyFromPayload>): string[] {
  return journey.edges.map((e) => `${e.source}->${e.target}`);
}

// ---------------------------------------------------------------------------
// 2-level (legacy) payload — no subPhase field
// ---------------------------------------------------------------------------

suite('buildJourneyFromPayload — 2-level (no subPhase)', () => {
  const payload = {
    matches: [
      {
        phase: 'Phase 1: Discovery',
        stepNumber: 'Step: 1',
        step_name: 'Legacy Assessment',
        step_description: 'Assess the legacy system.',
        skills: ['strategic-analysis'],
        primaryAgent: {
          agentId: 'analyst-001',
          agentName: 'Value Analyst',
          agentType: 'autonomous',
        },
        primaryTool: null,
      },
      {
        phase: 'Phase 1: Discovery',
        stepNumber: 'Step: 2',
        step_name: 'Dependency Mapping',
        step_description: 'Map dependencies.',
        skills: ['requirements-analysis'],
        primaryAgent: null,
        primaryTool: { tool_name: 'dep-mapper', description: 'Maps deps' },
      },
      {
        phase: 'Phase 2: Strategy',
        stepNumber: 'Step: 3',
        step_name: 'Target Architecture',
        step_description: 'Design target arch.',
        skills: ['solution-architecture'],
        primaryAgent: {
          agentId: 'architect-001',
          agentName: 'Solution Architect',
          agentType: 'reactive',
        },
        primaryTool: null,
      },
    ],
  };

  const journey = buildJourneyFromPayload('wf-001', payload);

  test('produces phase nodes for each unique phase', () => {
    assert.ok(nodeById(journey, 'phase-1'), 'phase-1 should exist');
    assert.ok(nodeById(journey, 'phase-2'), 'phase-2 should exist');
    assert.strictEqual(nodeById(journey, 'phase-1')?.data.stepName, 'Phase 1: Discovery');
    assert.strictEqual(nodeById(journey, 'phase-2')?.data.stepName, 'Phase 2: Strategy');
  });

  test('produces no subPhase nodes', () => {
    const subPhaseNodes = journey.nodes.filter((n) => n.id.startsWith('subphase-'));
    assert.strictEqual(subPhaseNodes.length, 0);
  });

  test('produces one step node per match', () => {
    assert.ok(nodeById(journey, 'step-1'), 'step-1 should exist');
    assert.ok(nodeById(journey, 'step-2'), 'step-2 should exist');
    assert.ok(nodeById(journey, 'step-3'), 'step-3 should exist');
  });

  test('step nodes carry correct stepNumber and stepName', () => {
    const step1 = nodeById(journey, 'step-1');
    assert.strictEqual(step1?.data.stepNumber, 'Step: 1');
    assert.strictEqual(step1?.data.stepName, 'Legacy Assessment');
  });

  test('step with primaryAgent gets an agent node and edge', () => {
    assert.ok(nodeById(journey, 'agent-1'), 'agent-1 should exist');
    assert.ok(edgePairs(journey).includes('step-1->agent-1'), 'step-1 should link to agent-1');
    assert.strictEqual(nodeById(journey, 'agent-1')?.data.label, 'Value Analyst');
  });

  test('step without agent but with tool gets a tool node and edge', () => {
    assert.ok(nodeById(journey, 'tool-2'), 'tool-2 should exist');
    assert.ok(edgePairs(journey).includes('step-2->tool-2'), 'step-2 should link to tool-2');
    assert.strictEqual(nodeById(journey, 'tool-2')?.data.toolName, 'dep-mapper');
  });

  test('phase nodes chain together', () => {
    assert.ok(edgePairs(journey).includes('phase-1->phase-2'), 'phases should chain vertically');
  });

  test('uses workflowId in journey name when no title given', () => {
    assert.ok(journey.name.includes('wf-001'));
  });

  test('uses provided title when given', () => {
    const j = buildJourneyFromPayload('wf-001', payload, 'My Custom Plan');
    assert.strictEqual(j.name, 'My Custom Plan');
  });
});

// ---------------------------------------------------------------------------
// 3-level (v4) payload — subPhase present
// ---------------------------------------------------------------------------

suite('buildJourneyFromPayload — 3-level (with subPhase)', () => {
  const payload = {
    strategy: 'incremental-reuse',
    model: 'sonnet-4-5',
    workflow_id: 'wf-abc123',
    matches: [
      {
        phase: 'Phase 1: Discovery & Assessment',
        subPhase: 'Baseline Analysis',
        stepNumber: 'Step: 1',
        step_name: 'Legacy Application Assessment',
        step_description: 'Analyze the mainframe architecture.',
        skills: ['strategic-analysis'],
        primaryAgent: {
          agentId: 'analyst-003',
          agentCard: { name: 'Value Analyst' },
          runtime: { type: 'aws_bedrock' },
        },
        primaryTool: null,
      },
      {
        phase: 'Phase 1: Discovery & Assessment',
        subPhase: 'Baseline Analysis',
        stepNumber: 'Step: 2',
        step_name: 'Dependency Mapping',
        step_description: 'Map all integration points.',
        skills: ['requirements-analysis'],
        primaryAgent: {
          agentId: 'analyst-003',
          agentCard: { name: 'Value Analyst' },
          runtime: { type: 'aws_bedrock' },
        },
        primaryTool: null,
      },
      {
        phase: 'Phase 1: Discovery & Assessment',
        subPhase: 'Risk Profiling',
        stepNumber: 'Step: 3',
        step_name: 'Risk Assessment',
        step_description: 'Identify technical risks.',
        skills: ['risk-management'],
        primaryAgent: {
          agentId: 'analyst-003',
          agentCard: { name: 'Value Analyst' },
          runtime: { type: 'aws_bedrock' },
        },
        primaryTool: null,
      },
      {
        phase: 'Phase 2: Strategy & Design',
        subPhase: 'Architecture Planning',
        stepNumber: 'Step: 4',
        step_name: 'Target Architecture Design',
        step_description: 'Design the target cloud architecture.',
        skills: ['solution-architecture'],
        primaryAgent: {
          agentId: 'architect-001',
          agentCard: { name: 'Solution Architect' },
          runtime: { type: 'aws_bedrock' },
        },
        primaryTool: null,
      },
    ],
  };

  const journey = buildJourneyFromPayload('wf-abc123', payload);

  test('produces phase nodes for each unique phase', () => {
    assert.ok(nodeById(journey, 'phase-1'), 'phase-1 should exist');
    assert.ok(nodeById(journey, 'phase-2'), 'phase-2 should exist');
    assert.strictEqual(
      nodeById(journey, 'phase-1')?.data.stepName,
      'Phase 1: Discovery & Assessment'
    );
  });

  test('produces subPhase nodes for each unique subPhase per phase', () => {
    assert.ok(nodeById(journey, 'subphase-1-1'), 'subphase-1-1 (Baseline Analysis) should exist');
    assert.ok(nodeById(journey, 'subphase-1-2'), 'subphase-1-2 (Risk Profiling) should exist');
    assert.ok(
      nodeById(journey, 'subphase-2-1'),
      'subphase-2-1 (Architecture Planning) should exist'
    );
    assert.strictEqual(nodeById(journey, 'subphase-1-1')?.data.stepName, 'Baseline Analysis');
    assert.strictEqual(nodeById(journey, 'subphase-1-2')?.data.stepName, 'Risk Profiling');
    assert.strictEqual(nodeById(journey, 'subphase-2-1')?.data.stepName, 'Architecture Planning');
  });

  test('step nodes carry both phase and subPhase fields', () => {
    const step1 = nodeById(journey, 'step-1');
    assert.strictEqual(step1?.data.phase, 'Phase 1: Discovery & Assessment');
    assert.strictEqual(step1?.data.subPhase, 'Baseline Analysis');
    assert.strictEqual(step1?.data.stepName, 'Legacy Application Assessment');
    assert.strictEqual(step1?.data.stepNumber, 'Step: 1');
  });

  test('reads agent name from agentCard.name (v4 nested path)', () => {
    const agent1 = nodeById(journey, 'agent-1');
    assert.ok(agent1, 'agent-1 should exist');
    assert.strictEqual(agent1?.data.label, 'Value Analyst');
  });

  test('reads agent type from runtime.type (v4 nested path)', () => {
    const step1 = nodeById(journey, 'step-1');
    const mapping = (step1?.data as Record<string, unknown>)['agentMapping'] as
      | Record<string, unknown>
      | undefined;
    assert.strictEqual(mapping?.['category'], 'aws_bedrock');
  });

  test('subPhase nodes chain vertically across phases (phase → sub → sub → phase → sub)', () => {
    const pairs = edgePairs(journey);
    // phase-1 → subphase-1-1 → subphase-1-2 → phase-2 → subphase-2-1
    assert.ok(pairs.includes('phase-1->subphase-1-1'), 'phase-1 should lead to subphase-1-1');
    assert.ok(
      pairs.includes('subphase-1-1->subphase-1-2'),
      'subphase-1-1 should lead to subphase-1-2'
    );
    assert.ok(pairs.includes('subphase-1-2->phase-2'), 'subphase-1-2 should lead to phase-2');
    assert.ok(pairs.includes('phase-2->subphase-2-1'), 'phase-2 should lead to subphase-2-1');
  });

  test('subPhase fans right to its step nodes', () => {
    const pairs = edgePairs(journey);
    assert.ok(pairs.includes('subphase-1-1->step-1'), 'subphase-1-1 should fan to step-1');
    assert.ok(pairs.includes('subphase-1-1->step-2'), 'subphase-1-1 should fan to step-2');
    assert.ok(pairs.includes('subphase-1-2->step-3'), 'subphase-1-2 should fan to step-3');
  });

  test('produces correct total node count', () => {
    // 2 phase + 3 subphase + 4 step + 4 agent = 13
    assert.strictEqual(journey.nodes.length, 13);
  });
});

// ---------------------------------------------------------------------------
// Mixed field names — backward compatibility
// ---------------------------------------------------------------------------

suite('buildJourneyFromPayload — mixed field names (v3 + v4 compat)', () => {
  test('accepts step_number (snake_case) as well as stepNumber', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          step_number: '1', // old format
          step_name: 'Old Step',
          primaryAgent: null,
          primaryTool: null,
        },
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 2', // new format
          stepName: 'New Step',
          primaryAgent: null,
          primaryTool: null,
        },
      ],
    };
    const journey = buildJourneyFromPayload('wf-compat', payload);
    assert.strictEqual(nodeById(journey, 'step-1')?.data.stepNumber, '1');
    assert.strictEqual(nodeById(journey, 'step-1')?.data.stepName, 'Old Step');
    assert.strictEqual(nodeById(journey, 'step-2')?.data.stepNumber, 'Step: 2');
    assert.strictEqual(nodeById(journey, 'step-2')?.data.stepName, 'New Step');
  });

  test('prefers agentCard.name over flat agentName', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 1',
          step_name: 'My Step',
          primaryAgent: {
            agentId: 'a1',
            agentName: 'Old Name', // v3
            agentCard: { name: 'New Name' }, // v4 — should win
            runtime: { type: 'aws_bedrock' },
          },
          primaryTool: null,
        },
      ],
    };
    const journey = buildJourneyFromPayload('wf-compat2', payload);
    assert.strictEqual(nodeById(journey, 'agent-1')?.data.label, 'New Name');
  });

  test('falls back to flat agentName when agentCard is absent', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 1',
          step_name: 'My Step',
          primaryAgent: {
            agentId: 'a1',
            agentName: 'Fallback Agent', // v3 flat — should be used
          },
          primaryTool: null,
        },
      ],
    };
    const journey = buildJourneyFromPayload('wf-compat3', payload);
    assert.strictEqual(nodeById(journey, 'agent-1')?.data.label, 'Fallback Agent');
  });

  test('reads tool_name (v4) from primaryTool', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 1',
          step_name: 'Tool Step',
          primaryAgent: null,
          primaryTool: { tool_name: 'my-tool-v4' },
        },
      ],
    };
    const journey = buildJourneyFromPayload('wf-tool', payload);
    assert.strictEqual(nodeById(journey, 'tool-1')?.data.toolName, 'my-tool-v4');
  });

  test('falls back to toolName (v3) when tool_name is absent', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 1',
          step_name: 'Tool Step',
          primaryAgent: null,
          primaryTool: { toolName: 'my-tool-v3' },
        },
      ],
    };
    const journey = buildJourneyFromPayload('wf-tool2', payload);
    assert.strictEqual(nodeById(journey, 'tool-1')?.data.toolName, 'my-tool-v3');
  });

  test('handles empty matches array gracefully', () => {
    const payload = { matches: [] };
    const journey = buildJourneyFromPayload('wf-empty', payload);
    assert.strictEqual(journey.nodes.length, 0);
    assert.strictEqual(journey.edges.length, 0);
  });

  test('handles missing matches key gracefully', () => {
    const payload = {};
    const journey = buildJourneyFromPayload('wf-no-matches', payload);
    assert.strictEqual(journey.nodes.length, 0);
    assert.strictEqual(journey.edges.length, 0);
  });
});
