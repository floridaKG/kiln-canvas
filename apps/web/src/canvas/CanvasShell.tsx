import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useViewport,
  type EdgeTypes,
  type FitViewOptions,
  type NodeMouseHandler,
  type OnNodesChange,
  type XYPosition,
} from '@xyflow/react';
import type { Card } from '@kiln/protocol';
import type { CompileCacheEntry } from './compileCache';
import {
  semanticZoomTier,
  staleCardIds,
  toEdges,
  toNodes,
  type CardNode,
  type CausalEdgeFlow,
  type CausalState,
} from './projection';
import { CausalEdgeView } from './CausalEdgeView';
import { RoomActionsContext, SemanticZoomContext, type RoomActions } from './context';
import { BriefNode } from './nodes/BriefNode';
import { PrototypeNode } from './nodes/PrototypeNode';
import { TasksNode } from './nodes/TasksNode';
import type { RoomStoreSnapshot } from '../room/roomStore';

const nodeTypes = { brief: BriefNode, prototype: PrototypeNode, tasks: TasksNode };
const edgeTypes: EdgeTypes = { causal: CausalEdgeView };

/** The arrowhead on every edge: small, filled, and in the edge's own colour. */
const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 14, height: 14 } as const;

const MINIMAP_COLOR: Record<Card['type'], string> = {
  brief: '#2f5d8a',
  prototype: '#b4522d',
  tasks: '#1f7a4d',
};

/** A replay board fills its own frame; the live board passes room for its left rail. */
const DEFAULT_FIT_PADDING: NonNullable<FitViewOptions['padding']> = {
  top: 16,
  right: 16,
  bottom: 16,
  left: 16,
};

function CanvasInner({
  snapshot,
  actions,
  causal,
  selectedId,
  onSelect,
  compileFor,
  readOnly = false,
  fitViewPadding = DEFAULT_FIT_PADDING,
  showMiniMap = true,
}: {
  snapshot: RoomStoreSnapshot;
  actions: RoomActions;
  causal: CausalState;
  /** The card the page considers selected, so a keyboard selection is not re-bound. */
  selectedId: string | null;
  onSelect: (cardId: string | null) => void;
  compileFor: ((card: Card) => (() => Promise<CompileCacheEntry>) | null) | null;
  /** A replay board: cards stay selectable but never move. */
  readOnly?: boolean;
  /** Pixel insets used when the board first frames its cards. */
  fitViewPadding?: NonNullable<FitViewOptions['padding']>;
  /** The replay dialog hides the overview map so the replayed board stays visible. */
  showMiniMap?: boolean;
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

  // Selection is owned by the page (`selectedId`), so the node flag is derived from
  // it. React Flow v12 is controlled for selection: it reports a click as a `select`
  // change and expects the new `nodes` to carry the flag, or its internal selection
  // stays empty and the inspector clears itself.
  const nodes = useMemo(
    () =>
      serverNodes.map((node) => {
        const drag = dragPositions[node.id];
        const selected = node.id === selectedId;
        const withDrag = drag === undefined ? node : { ...node, position: drag };
        return (withDrag.selected === true) === selected ? withDrag : { ...withDrag, selected };
      }),
    [serverNodes, dragPositions, selectedId],
  );

  // The room's typed edges, drawn as themselves. An edge to a card this tab has not
  // received is dropped rather than drawn into empty space, and the projection is
  // memoized on the arrays the store replaces on change.
  const edges = useMemo<CausalEdgeFlow[]>(
    () =>
      toEdges(snapshot.data.edges, snapshot.data.cards).map((edge) => ({
        ...edge,
        markerEnd: { ...EDGE_MARKER, color: edge.style?.stroke },
      })),
    [snapshot.data.edges, snapshot.data.cards],
  );

  // React Flow re-runs its selection listener whenever `onSelectionChange` changes
  // identity, and hands it the current internal selection. Reading the page state
  // through refs keeps the handler stable, so selecting a card cannot echo back as
  // an empty selection and clear itself.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const onNodesChange: OnNodesChange<CardNode> = useCallback(
    (changes) => {
      const moves: Record<string, XYPosition> = {};
      let selectedIds: string[] | null = null;
      for (const change of changes) {
        if (change.type === 'position' && change.position !== undefined) {
          if (!readOnly) moves[change.id] = change.position;
        } else if (change.type === 'select') {
          selectedIds ??= [];
          if (change.selected) selectedIds.push(change.id);
        }
      }
      if (Object.keys(moves).length > 0) {
        setDragPositions((current) => ({ ...current, ...moves }));
      }
      if (selectedIds === null) return;
      // A click or keyboard pick deselects every other card, so the changes carry
      // exactly one selected id; an empty set is the board being cleared. A marquee
      // over several cards leaves the single-card inspector alone.
      if (selectedIds.length === 1) {
        const only = selectedIds[0];
        if (only !== undefined && only !== selectedIdRef.current) onSelectRef.current(only);
      } else if (selectedIds.length === 0 && selectedIdRef.current !== null) {
        onSelectRef.current(null);
      }
    },
    [readOnly],
  );

  const onNodeClick: NodeMouseHandler<CardNode> = useCallback((_event, node) => {
    onSelectRef.current(node.id);
  }, []);

  /**
   * Keyboard selection arrives through React Flow's own store, not through
   * `onNodeClick`: Enter or Space on a focused node selects it internally, and the
   * page never hears about it, so the inspector keeps showing whatever the mouse
   * last picked. This is the one place that gap is closed, for keyboard and
   * marquee selection alike. It is guarded on the page's own selection so the
   * echo of a mouse click does not re-bind the card.
   */
  const onSelectionChange = useCallback(
    ({ nodes: selected }: { nodes: CardNode[] }) => {
      const only = selected.length === 1 ? selected[0] : undefined;
      const next = only?.id ?? null;
      if (next === selectedIdRef.current) return;
      if (next === null && selected.length > 1) return;
      onSelectRef.current(next);
    },
    [],
  );

  const onNodeDragStop = useCallback(
    (_event: unknown, node: CardNode) => {
      if (readOnly) return;
      actions.moveCard(node.id, node.position.x, node.position.y);
      setDragPositions((current) => {
        if (!(node.id in current)) return current;
        const next = { ...current };
        delete next[node.id];
        return next;
      });
    },
    [actions, readOnly],
  );

  const onPaneClick = useCallback(() => onSelectRef.current(null), []);

  return (
    <SemanticZoomContext.Provider value={{ tier: tierFromZoom, zoom: flowZoom }}>
      <RoomActionsContext.Provider value={actions}>
        <ReactFlow<CardNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={onNodeClick}
          onSelectionChange={onSelectionChange}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={onPaneClick}
          fitView
          fitViewOptions={{ padding: fitViewPadding, maxZoom: 1.1 }}
          minZoom={0.2}
          maxZoom={2}
          nodesDraggable={!readOnly}
          nodesConnectable={false}
          elementsSelectable
          panOnScroll={false}
          zoomOnScroll
          zoomOnPinch
          selectionOnDrag
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          // React Flow's default "delete" binding would remove a node locally while
          // the room keeps it; every edit here is a proposal, so nothing is deletable
          // by key. Arrow-key nudging stays, because it is announced and the drag
          // stop commits it like any other move.
          className="bg-paper"
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="#d9d2c3" />
          {showMiniMap ? (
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
          ) : null}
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
  /** The card the inspector is showing, so keyboard selection can be reconciled. */
  selectedId: string | null;
  onSelect: (cardId: string | null) => void;
  compileFor: ((card: Card) => (() => Promise<CompileCacheEntry>) | null) | null;
  /** A replay board: cards stay selectable but never move. */
  readOnly?: boolean;
  /** Pixel insets used when the board first frames its cards. */
  fitViewPadding?: NonNullable<FitViewOptions['padding']>;
  /** The replay dialog hides the overview map so the replayed board stays visible. */
  showMiniMap?: boolean;
}) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
