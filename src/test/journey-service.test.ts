import * as assert from "assert";
import type { Journey } from "../journey/schema";
import { JourneyDomainError, JourneyErrorCode } from "../journey/errors";
import { addEdge, validateJourney } from "../journey/service";

suite("Journey Service", () => {
  test("validateJourney rejects duplicate node ids", () => {
    const journey: Journey = {
      name: "dup-nodes",
      nodes: [
        { id: "a", type: "journeyStep", data: { stepName: "Phase A" } },
        { id: "a", type: "agent", data: { label: "Agent B" } },
      ],
      edges: [],
    };

    assert.throws(
      () => validateJourney(journey),
      (error: unknown) =>
        error instanceof JourneyDomainError &&
        error.code === JourneyErrorCode.DUPLICATE_NODE_ID,
    );
  });

  test("addEdge rejects duplicate edge ids", () => {
    const journey: Journey = {
      name: "dup-edges",
      nodes: [
        { id: "p1", type: "journeyStep", data: { stepName: "Phase 1" } },
        { id: "s1", type: "journeyStep", data: { stepName: "Step 1", phase: "Phase 1" } },
      ],
      edges: [
        { id: "e-p1-s1", source: "p1", target: "s1" },
      ],
    };

    assert.throws(
      () => addEdge(journey, { source: "p1", target: "s1" }),
      (error: unknown) =>
        error instanceof JourneyDomainError &&
        error.code === JourneyErrorCode.DUPLICATE_EDGE_ID,
    );
  });
});
