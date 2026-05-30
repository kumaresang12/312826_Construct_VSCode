/**
 * Synthetic diamond node for fork/join layout.
 * Renders a small rotated square as a visual convergence point for parallel branches.
 *
 * @module webview/journey/JoinDiamondNode
 */

import { Handle, Position } from "@xyflow/react";
import type { NodeProps } from "@xyflow/react";

/** Synthetic small diamond node used as a visual join point for parallel branches. */
export function JoinDiamondNode(_props: NodeProps) {
  return (
    <div className="journey-join-diamond">
      <Handle type="target" position={Position.Top} id="top" />
      <Handle type="source" position={Position.Bottom} id="bottom" />
    </div>
  );
}
