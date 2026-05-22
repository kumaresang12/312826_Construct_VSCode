import { BaseEdge, type EdgeProps } from "@xyflow/react";

/**
 * Bracket edge — orthogonal Z-path from source to target through a
 * vertical trunk line. When multiple bracket edges share the same
 * source node, the overlapping trunk segments create a tree/bracket
 * visual pattern.
 *
 * @param props - React Flow edge props (id, source/target coords, label, style, markers)
 * @returns BaseEdge with custom path
 */
export function BracketEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  style,
  markerStart,
  markerEnd,
}: EdgeProps) {
  const trunkX = sourceX + (targetX - sourceX) * 0.4;
  const path = [
    `M ${sourceX},${sourceY}`,
    `H ${trunkX}`,
    `V ${targetY}`,
    `H ${targetX}`,
  ].join(" ");

  return (
    <BaseEdge
      id={id}
      path={path}
      style={style}
      markerStart={markerStart}
      markerEnd={markerEnd}
      label={label}
      labelX={trunkX}
      labelY={(sourceY + targetY) / 2}
    />
  );
}
