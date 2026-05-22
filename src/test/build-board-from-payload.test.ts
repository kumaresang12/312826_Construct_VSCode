/**
 * Unit tests for buildBoardFromPayload.
 *
 * Covers:
 *  - 2-level payload (no subPhase) → single sub-phase per phase wrapping all steps
 *  - 3-level payload (subPhase present) → multi-column board
 *  - v3/v4 field compatibility (agentCard.name, runtime.type, tool_name)
 *  - Empty and missing matches edge cases
 *
 * @module test/build-board-from-payload.test
 */

import * as assert from 'assert';
import type { Board } from '../journey/board-schema';
import { buildBoardFromPayload } from '../journey/build-board-from-payload';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function phaseById(board: Board, id: string) {
  return board.phases.find((p) => p.id === id);
}

function subPhaseById(board: Board, phaseId: string, subId: string) {
  return phaseById(board, phaseId)?.subPhases.find((s) => s.id === subId);
}

function activityById(board: Board, phaseId: string, subId: string, actId: string) {
  return subPhaseById(board, phaseId, subId)?.activities.find((a) => a.id === actId);
}

// ---------------------------------------------------------------------------
// 2-level payload — no subPhase
// ---------------------------------------------------------------------------

suite('buildBoardFromPayload — 2-level (no subPhase)', () => {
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
        primaryTool: { tool_name: 'dep-mapper' },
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

  const board = buildBoardFromPayload('wf-001', payload, 'My Board');

  test('board has correct metadata', () => {
    assert.strictEqual(board.version, 1);
    assert.strictEqual(board.workflowId, 'wf-001');
    assert.strictEqual(board.title, 'My Board');
    assert.ok(board.createdAt, 'createdAt should be set');
  });

  test('produces one phase per unique phase name', () => {
    assert.strictEqual(board.phases.length, 2);
    assert.strictEqual(phaseById(board, 'phase-1')?.name, 'Phase 1: Discovery');
    assert.strictEqual(phaseById(board, 'phase-2')?.name, 'Phase 2: Strategy');
  });

  test('each phase has one synthetic sub-phase', () => {
    assert.strictEqual(phaseById(board, 'phase-1')?.subPhases.length, 1);
    assert.strictEqual(phaseById(board, 'phase-2')?.subPhases.length, 1);
  });

  test('activities are correctly populated', () => {
    const sub1 = subPhaseById(board, 'phase-1', 'subphase-1-1');
    assert.strictEqual(sub1?.activities.length, 2);
    assert.strictEqual(sub1?.activities[0].name, 'Legacy Assessment');
    assert.strictEqual(sub1?.activities[0].stepNumber, 'Step: 1');
    assert.strictEqual(sub1?.activities[1].name, 'Dependency Mapping');
  });

  test('agent is resolved from flat agentName (v3)', () => {
    const act = activityById(board, 'phase-1', 'subphase-1-1', 'step-1');
    assert.strictEqual(act?.agent?.agentName, 'Value Analyst');
    assert.strictEqual(act?.agent?.agentType, 'autonomous');
  });

  test('tool name is resolved from tool_name (v4)', () => {
    const act = activityById(board, 'phase-1', 'subphase-1-1', 'step-2');
    assert.strictEqual(act?.toolName, 'dep-mapper');
    assert.strictEqual(act?.agent, undefined);
  });

  test('all activities default to yet_to_start status', () => {
    for (const phase of board.phases) {
      for (const sub of phase.subPhases) {
        for (const act of sub.activities) {
          assert.strictEqual(act.status, 'yet_to_start');
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 3-level payload — subPhase present
// ---------------------------------------------------------------------------

suite('buildBoardFromPayload — 3-level (with subPhase)', () => {
  const payload = {
    matches: [
      {
        phase: 'Phase 1: Discovery & Assessment',
        subPhase: 'Baseline Analysis',
        stepNumber: 'Step: 1',
        step_name: 'Legacy Application Assessment',
        step_description: 'Analyze the mainframe.',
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
        step_description: 'Map integration points.',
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
        step_description: 'Design cloud architecture.',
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

  const board = buildBoardFromPayload('wf-abc123', payload, 'Strategy Board');

  test('produces 2 phases', () => {
    assert.strictEqual(board.phases.length, 2);
    assert.strictEqual(phaseById(board, 'phase-1')?.name, 'Phase 1: Discovery & Assessment');
    assert.strictEqual(phaseById(board, 'phase-2')?.name, 'Phase 2: Strategy & Design');
  });

  test('phase-1 has 2 sub-phases (columns)', () => {
    const p1 = phaseById(board, 'phase-1');
    assert.strictEqual(p1?.subPhases.length, 2);
    assert.strictEqual(p1?.subPhases[0].name, 'Baseline Analysis');
    assert.strictEqual(p1?.subPhases[1].name, 'Risk Profiling');
  });

  test('phase-2 has 1 sub-phase', () => {
    const p2 = phaseById(board, 'phase-2');
    assert.strictEqual(p2?.subPhases.length, 1);
    assert.strictEqual(p2?.subPhases[0].name, 'Architecture Planning');
  });

  test('Baseline Analysis sub-phase has 2 activities', () => {
    const sub = subPhaseById(board, 'phase-1', 'subphase-1-1');
    assert.strictEqual(sub?.activities.length, 2);
    assert.strictEqual(sub?.activities[0].name, 'Legacy Application Assessment');
    assert.strictEqual(sub?.activities[1].name, 'Dependency Mapping');
  });

  test('Risk Profiling sub-phase has 1 activity', () => {
    const sub = subPhaseById(board, 'phase-1', 'subphase-1-2');
    assert.strictEqual(sub?.activities.length, 1);
    assert.strictEqual(sub?.activities[0].name, 'Risk Assessment');
  });

  test('reads agent name from agentCard.name (v4)', () => {
    const act = activityById(board, 'phase-1', 'subphase-1-1', 'step-1');
    assert.strictEqual(act?.agent?.agentName, 'Value Analyst');
  });

  test('reads agent type from runtime.type (v4)', () => {
    const act = activityById(board, 'phase-1', 'subphase-1-1', 'step-1');
    assert.strictEqual(act?.agent?.agentType, 'aws_bedrock');
  });

  test('total activity count matches total matches', () => {
    const total = board.phases.flatMap((p) => p.subPhases).flatMap((s) => s.activities).length;
    assert.strictEqual(total, 4);
  });
});

// ---------------------------------------------------------------------------
// Field compatibility
// ---------------------------------------------------------------------------

suite('buildBoardFromPayload — field compatibility', () => {
  test('falls back to flat agentName when agentCard is absent', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          stepNumber: 'Step: 1',
          step_name: 'My Step',
          primaryAgent: { agentId: 'a1', agentName: 'Fallback Agent' },
          primaryTool: null,
        },
      ],
    };
    const board = buildBoardFromPayload('wf-x', payload);
    const act = board.phases[0].subPhases[0].activities[0];
    assert.strictEqual(act.agent?.agentName, 'Fallback Agent');
  });

  test('reads toolName (v3) when tool_name absent', () => {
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
    const board = buildBoardFromPayload('wf-x', payload);
    assert.strictEqual(board.phases[0].subPhases[0].activities[0].toolName, 'my-tool-v3');
  });

  test('handles empty matches', () => {
    const board = buildBoardFromPayload('wf-empty', { matches: [] });
    assert.strictEqual(board.phases.length, 0);
  });

  test('handles missing matches key', () => {
    const board = buildBoardFromPayload('wf-none', {});
    assert.strictEqual(board.phases.length, 0);
  });

  test('uses workflowId as title when no title provided', () => {
    const board = buildBoardFromPayload('wf-abc', { matches: [] });
    assert.ok(board.title.includes('wf-abc'));
  });

  test('step_number (snake_case) is accepted', () => {
    const payload = {
      matches: [
        {
          phase: 'Phase 1',
          step_number: '1',
          step_name: 'Old Step',
          primaryAgent: null,
          primaryTool: null,
        },
      ],
    };
    const board = buildBoardFromPayload('wf-x', payload);
    assert.strictEqual(board.phases[0].subPhases[0].activities[0].stepNumber, '1');
  });
});
