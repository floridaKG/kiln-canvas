import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { EDGE_RELATIONS, EDGE_STROKE, type CausalEdgeFlow } from './projection';

/**
 * One typed causal edge, drawn as itself.
 *
 * The relation is the information: `drives` from a brief to a prototype is a
 * different claim from `verifies` from a prototype to its tasks, and a board that
 * drew both as the same anonymous line would hide the product's argument. So the
 * relation is written on the line, the line carries its own colour, and the arrow
 * points downstream — the direction the room evaluates staleness in.
 */
export function CausalEdgeView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
  markerEnd,
}: EdgeProps<CausalEdgeFlow>) {
  const relation = data?.relation ?? 'drives';
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  const meaning = EDGE_RELATIONS[relation];
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: EDGE_STROKE[relation],
          strokeWidth: selected ? 2.5 : 1.5,
          // A relation is a fact the room recorded, not a live wire: a dashed line
          // would read as "in flight" and the canvas never draws work in flight.
          strokeDasharray: undefined,
          opacity: selected ? 1 : 0.85,
        }}
      />
      <EdgeLabelRenderer>
        <span
          className="edge-label"
          data-edge-relation={relation}
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            color: EDGE_STROKE[relation],
            // The label sits over the paper and over card edges while panning; it
            // must not swallow a click meant for the board or a card beneath it.
            pointerEvents: 'none',
          }}
          title={meaning.description}
        >
          {meaning.label}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}
