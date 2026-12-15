import { useCallback, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useViewport,
  type NodeMouseHandler,
  type OnNodesChange,
  type XYPosition,
} from '@xyflow/react';
import type { Card } from '@kiln/protocol';
import type { CompileCacheEntry } from './compileCache';
import { semanticZoomTier, staleCardIds, toNodes, type CardNode, type CausalState } from './projection';
import { RoomActionsContext, SemanticZoomContext, type RoomActions } from './context';
import { BriefNode } from './nodes/BriefNode';
import { PrototypeNode } from './nodes/PrototypeNode';
import { TasksNode } from './nodes/TasksNode';
import type { RoomStoreSnapshot } from '../room/roomStore';

const nodeTypes = { brief: BriefNode, prototype: PrototypeNode, tasks: TasksNode };

const MINIMAP_COLOR: Record<Card['type'], string> = {
  brief: '#2f5d8a',
  prototype: '#b4522d',
  tasks: '#1f7a4d',
};

function CanvasInner({
  snapshot,
  actions,
  causal,
  onSelect,
  compileFor,
}: {
  snapshot: RoomStoreSnapshot;
  actions: RoomActions;
  causal: CausalState;
  onSelect: (cardId: string | null) => void;
  compileFor: ((card: Card) => (() => Promise<CompileCacheEntry>) | null) | null;
}) {
  const { zoom: flowZoom } = useViewport();
  const tierFromZoom = semanticZoomTier(flowZoom);
  // React Flow drives the drag gesture; these transient positions keep the card
  // under the cursor. The store owns the committed position after drag stop.
  const [dragPositions, setDragPositions] = useState<Record<string, XYPosition>>({});

  const serverNodes = useMemo(
    () =>
      toNodes(
        snapshot.data.cards,
        snapshot.data.comments,
        staleCardIds(snapshot.data.stale),
        snapshot.data.checkRuns,
        snapshot.data.sponsors,
        snapshot.data.agentLabels,
        causal,
        snapshot.data.state,
        compileFor,
      ),
    [
      snapshot.data.cards,
      snapshot.data.comments,
      snapshot.data.stale,
      snapshot.data.checkRuns,
      snapshot.data.sponsors,
      snapshot.data.agentLabels,
      causal,
      snapshot.data.state,
      compileFor,
    ],
  );

  const nodes = useMemo(
    () =>
      serverNodes.map((node) => {
        const drag = dragPositions[node.id];
        return drag === undefined ? node : { ...node, position: drag };
      }),
    [serverNodes, dragPositions],
  );

  const onNodesChange: OnNodesChange<CardNode> = useCallback((changes) => {
    const moves: Record<string, XYPosition> = {};
    for (const change of changes) {
      if (change.type === 'position' && change.position !== undefined) {
        moves[change.id] = change.position;
      }
    }
    if (Object.keys(moves).length > 0) {
      setDragPositions((current) => ({ ...current, ...moves }));
    }
  }, []);

  const onNodeClick: NodeMouseHandler<CardNode> = useCallback(
    (_event, node) => {
      onSelect(node.id);
    },
    [onSelect],
  );

  const onNodeDragStop = useCallback(
    (_event: unknown, node: CardNode) => {
      actions.moveCard(node.id, node.position.x, node.position.y);
      setDragPositions((current) => {
        if (!(node.id in current)) return current;
        const next = { ...current };
        delete next[node.id];
        return next;
      });
    },
    [actions],
  );

  const onPaneClick = useCallback(() => onSelect(null), [onSelect]);

  return (
    <SemanticZoomContext.Provider value={{ tier: tierFromZoom, zoom: flowZoom }}>
      <RoomActionsContext.Provider value={actions}>
        <ReactFlow<CardNode>
          nodes={nodes}
          edges={[]}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={onNodeClick}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={onPaneClick}
          fitView
          fitViewOptions={{ padding: 0.18, maxZoom: 1.1 }}
          minZoom={0.2}
          maxZoom={2}
          nodesDraggable
          nodesConnectable={false}
          elementsSelectable
          panOnScroll={false}
          zoomOnScroll
          zoomOnPinch
          selectionOnDrag
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          className="bg-paper"
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="#d9d2c3" />
          <MiniMap
            pannable
            zoomable
            nodeColor={(node) => {
              const card = (node.data as CardNode['data'] | undefined)?.card;
              return card === undefined ? '#b9b1a1' : MINIMAP_COLOR[card.type];
            }}
            nodeStrokeWidth={0}
            maskColor="rgb(239 234 224 / 0.75)"
            className="!bottom-4 !right-4"
          />
          <Controls showInteractive={false} className="!bottom-4 !left-4" />
        </ReactFlow>
      </RoomActionsContext.Provider>
    </SemanticZoomContext.Provider>
  );
}

export function CanvasShell(props: {
  snapshot: RoomStoreSnapshot;
  actions: RoomActions;
  causal: CausalState;
  onSelect: (cardId: string | null) => void;
  compileFor: ((card: Card) => (() => Promise<CompileCacheEntry>) | null) | null;
}) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
