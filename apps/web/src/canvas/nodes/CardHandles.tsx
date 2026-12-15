import { Handle, Position } from '@xyflow/react';
import { CARD_HANDLE_IDS } from '../projection';

/**
 * The anchors a causal edge attaches to. React Flow measures these elements to
 * place every edge; without them `getEdgePosition` has no handle bounds and the
 * edge is never drawn. `.react-flow__handle` is fully transparent and cards are
 * not connectable, so the handles exist for measurement only.
 */
export function CardHandles() {
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        id={CARD_HANDLE_IDS.target}
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Right}
        id={CARD_HANDLE_IDS.source}
        isConnectable={false}
      />
    </>
  );
}
