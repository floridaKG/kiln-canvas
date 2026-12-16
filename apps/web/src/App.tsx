import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { RoomId } from '@kiln/protocol';
import type { CheckRun } from '@kiln/protocol';
import { EMPTY_ROOM_STATE } from '@kiln/protocol';
import { openRoom, postJoinUrl, redeemInvite, type OpenedRoom } from './room/bootstrap';
import {
  agentLabelFor,
  createInvite,
  inviteLink,
  mintAgentToken,
  type InviteLink,
  type InviteRole,
  type MintedAgent,
} from './room/session';
import { scopesForPreset, type AgentPresetId } from './room/agentConnect';
import {
  listConnectedAgents,
  revokeConnectedAgent,
  withoutRevoked,
  type ConnectedAgentRow,
} from './room/agents';
import { CanvasShell } from './canvas/CanvasShell';
import { presenceLabel, revisionHasCompilableSource, type CausalState } from './canvas/projection';
import type { RoomActions } from './canvas/context';
import { LocalHubTransport } from './room/localHubTransport';
import { RoomStore } from './room/roomStore';
import { ServerRoomTransport } from './room/serverTransport';
import { RacePanel } from './canvas/RacePanel';
import { AttributionChip, SponsorPair } from './canvas/badges';
import { attributionOf, groupPresence } from './canvas/attribution';
import { BindingBar } from './canvas/BindingBar';
import { bindSelection, bindingStatus, type SelectionBinding } from './canvas/binding';
import { createRaceSurface } from './canvas/raceAdapter';
import { RevisionId } from '@kiln/protocol';
import type { RaceTrial } from './canvas/race';
import { RoomApi, RoomApiError } from './room/roomApi';
import { forkAndRace, synthesize } from './room/fork';
import { buildVariantTree } from './canvas/variantTree';
import { checkLabelsOf, type LoopFrontier } from './canvas/frontier';
import { ConnectAgentModal } from './ui/ConnectAgentModal';
import { InviteModal, type InviteOutcome } from './ui/InviteModal';
import { InviteButton } from './ui/InviteButton';
import { JoinGate } from './ui/JoinGate';
import { HistoryModal } from './ui/HistoryModal';
import { CompareModal } from './ui/CompareModal';
import { AttentionInbox } from './ui/AttentionInbox';
import { RippleDraftModal, type RippleDraft } from './ui/RippleDraftModal';
import {
  MergeStudioModal,
  type MergeBranchOption,
  type MergeStudioSelection,
} from './ui/MergeStudioModal';
import { TimeTravelModal } from './ui/TimeTravelModal';
import { ApprovalQueueModal } from './ui/ApprovalQueueModal';
import {
  composeParts,
  composeRunView,
  mergeRequestFor,
  type ComposeRunView,
  type ComposeSideInfo,
} from './canvas/mergeStudio';
import { clampReplaySeq } from './canvas/replay';
import type { AcceptApprovalsResponse, ApprovalQueue } from './canvas/approvals';
import { LoadingState } from './ui/states';
import {
  forwardRippleRequest,
  reverseRippleRequest,
  reverseRippleTargets,
  staleReasonsByObject,
  type AttentionAction,
  type AttentionRow,
} from './canvas/attention';
import { promotionGate, canContribute, isRoomOwner, staleConflictOf } from './canvas/promotion';
import {
  boardCompareBlocker,
  boardComparePair,
  decideWithRecompare,
  historyComparePair,
  revisionsOf,
  type ComparePair,
} from './canvas/compare';
import type { CardHistory, CompareQuery } from './room/roomApi';
import type {
  Branch,
  CompareResult,
  ComposeSectionsResponse,
  Proposal as ProposalValue,
  PrototypeSectionIndex,
  Revision,
  RoomSnapshot,
  StaleBaseConflict,
} from '@kiln/protocol';
import type { StaleSides } from './canvas/promotion';
import { useMountEffect } from './lib/useMountEffect';
import { CompileCache } from './canvas/compileCache';
import { cn } from './lib/cn';

/** Base origin of the room authority; empty means same-origin through the dev proxy. */
const ROOM_SERVER_ORIGIN: string = import.meta.env.VITE_ROOM_SERVER_ORIGIN ?? '';
/** `local` keeps the canvas usable with no server; `server` (default) uses the authority. */
const ROOM_MODE: 'server' | 'local' = import.meta.env.VITE_ROOM_MODE === 'local' ? 'local' : 'server';
/** The local hub is a single fixed room; the server mints its own ids. */
const LOCAL_ROOM_ID = RoomId.parse('room_kiln01');
const MCP_URL = `${ROOM_SERVER_ORIGIN === '' ? window.location.origin : ROOM_SERVER_ORIGIN}/mcp`;
/**
 * Initial fit insets: the 264px left rail and its 16px margin sit inside `left`, so
 * every card lands to the right of the rail with a gap, and `bottom` keeps cards
 * clear of the zoom controls and hint pill.
 */
const BOARD_FIT_PADDING = { top: 32, right: 40, bottom: 96, left: 296 } as const;

interface BootState {
  phase: 'connecting' | 'join' | 'ready' | 'failed';
  /** The room this browser may enter; null while joining or on failure. */
  room: OpenedRoom | null;
  /** The single-use invite this tab arrived with, when it has not joined yet. */
  invite: InviteLink | null;
  store: RoomStore | null;
  error: string | null;
}

/**
 * Opening the board is one server round trip: either re-enter as the identity this
 * browser already holds, or — when the URL carries an invite code — stop at the join
 * gate and ask who is arriving. The snapshot that arrives over the socket is the
 * whole board, so no client-side seed data can drift from the authority.
 */
function useRoomBoot(): BootState {
  const [state, setState] = useState<BootState>({
    phase: 'connecting',
    room: null,
    invite: null,
    store: null,
    error: null,
  });

  useMountEffect(() => {
    let cancelled = false;
    let opened: RoomStore | null = null;

    async function boot(): Promise<void> {
      try {
        if (ROOM_MODE === 'local') {
          const local = new LocalHubTransport();
          const localStore = new RoomStore(local, { roomId: LOCAL_ROOM_ID });
          localStore.connect();
          opened = localStore;
          if (!cancelled) setState({ phase: 'ready', room: null, invite: null, store: localStore, error: null });
          return;
        }
        const outcome = await openRoom({ origin: ROOM_SERVER_ORIGIN });
        if (cancelled) return;
        if (outcome.kind === 'join') {
          // No socket yet: this browser has no identity until it names itself.
          setState({ phase: 'join', room: null, invite: outcome.invite, store: null, error: null });
          return;
        }
        const room = outcome.room;
        const transport = new ServerRoomTransport({ roomId: room.roomId, token: room.token });
        // No agent token is minted here, so this tab knows no agent session labels.
        const store = new RoomStore(transport, { roomId: room.roomId });
        store.connect();
        opened = store;
        setState({ phase: 'ready', room, invite: null, store, error: null });
      } catch (error) {
        if (cancelled) return;
        setState({
          phase: 'failed',
          room: null,
          invite: null,
          store: null,
          error: error instanceof Error ? error.message : 'could not reach the room server',
        });
      }
    }

    void boot();
    return () => {
      cancelled = true;
      opened?.close();
    };
  });

  return state;
}

const STATUS_COPY: Record<string, string> = {
  idle: 'idle',
  connecting: 'connecting',
  open: 'live',
  reconnecting: 'reconnecting',
  closed: 'offline',
};

const EMPTY_SNAPSHOT = {
  data: {
    seq: 0,
    room: null,
    sponsors: [],
    cards: [],
    revisions: [],
    proposals: [],
    comments: [],
    edges: [],
    stale: [],
    decisions: [],
    presence: [],
    checkRuns: [],
    loops: [],
    variants: [],
    trials: [],
    state: EMPTY_ROOM_STATE,
    session: null,
    agentLabels: new Map<string, string>(),
    error: null,
  },
  status: 'connecting' as const,
};

export default function App() {
  const boot = useRoomBoot();
  const store = boot.store;
  const snapshot = useSyncExternalStore(
    store === null ? () => () => {} : store.subscribe,
    store === null ? () => EMPTY_SNAPSHOT : store.getSnapshot,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Set when the user selects, cleared when the selection changes: the bound
  // context for the next action is explicit state, never re-derived at send time.
  const [binding, setBinding] = useState<SelectionBinding | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  // The invite dialog owns the code it just minted, so the link it shows is the
  // one that was actually issued rather than a re-render of the same state.
  const [invitePanel, setInvitePanel] = useState<{
    open: boolean;
    busy: boolean;
    error: string | null;
    issued: InviteOutcome | null;
  }>({ open: false, busy: false, error: null, issued: null });
  const [race, setRace] = useState<{
    trials: RaceTrial[];
    labels: Map<string, string>;
    forkCardId: string | null;
    error: string | null;
    busy: boolean;
  }>({ trials: [], labels: new Map(), forkCardId: null, error: null, busy: false });
  const [pendingMerge, setPendingMerge] = useState<{ id: string; winnerLabel: string } | null>(null);
  // The agent this human connected, if any. Null on every page load: minting is the
  // Connect My Agent confirm click, never a side effect of opening the board.
  const [connectedAgent, setConnectedAgent] = useState<MintedAgent | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  // The owner's connected-agents panel: read from the authority when the dialog
  // opens, so it shows live rows rather than anything this tab remembers.
  const [agentRows, setAgentRows] = useState<ConnectedAgentRow[] | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [revokingAgent, setRevokingAgent] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  // The History panel's own state: the chain is read from the authority when it
  // opens, so it never claims a revision this tab did not actually receive.
  const [historyPanel, setHistoryPanel] = useState<{
    open: boolean;
    cardId: string | null;
    history: CardHistory | null;
    loading: boolean;
    error: string | null;
    staleNotice: string | null;
    busy: boolean;
  }>({ open: false, cardId: null, history: null, loading: false, error: null, staleNotice: null, busy: false });
  // The Compare panel's state. `query` is what re-reads the comparison after a 409,
  // so a refetch asks the same question rather than guessing at the pair again.
  const [comparePanel, setComparePanel] = useState<{
    open: boolean;
    query: CompareQuery | null;
    result: CompareResult | null;
    loading: boolean;
    error: string | null;
    stale: { conflict: StaleBaseConflict; sides: StaleSides } | null;
    busy: boolean;
  }>({ open: false, query: null, result: null, loading: false, error: null, stale: null, busy: false });
  // The causal surfaces: what the room says is stale, what it says needs this
  // sponsor, and the ripple draft a human is being shown before anyone accepts it.
  const [causal, setCausal] = useState<{
    rippleBusyCardId: string | null;
    rippleError: string | null;
    reverseBusyCommentId: string | null;
    reverseError: { commentId: string; message: string } | null;
  }>({ rippleBusyCardId: null, rippleError: null, reverseBusyCommentId: null, reverseError: null });
  const [rippleDraft, setRippleDraft] = useState<{
    drafts: RippleDraft[];
    repeated: boolean;
    busy: boolean;
    error: string | null;
  } | null>(null);
  // The Merge Studio: branches are read from the authority when it opens, and each
  // picked branch's kept revision is asked for its sections once.
  const [mergeStudio, setMergeStudio] = useState<{
    open: boolean;
    branches: Branch[] | null;
    sections: Readonly<Record<string, { index: PrototypeSectionIndex | null; loading: boolean; error: string | null }>>;
    loading: boolean;
    error: string | null;
    busy: boolean;
    candidate: ComposeSectionsResponse | null;
    run: ComposeRunView | null;
  }>({ open: false, branches: null, sections: {}, loading: false, error: null, busy: false, candidate: null, run: null });
  // The Time-Travel scrubber reads a replay snapshot per sequence; it never writes.
  const [timeTravel, setTimeTravel] = useState<{
    open: boolean;
    seq: number;
    snapshot: RoomSnapshot | null;
    loading: boolean;
    error: string | null;
  }>({ open: false, seq: 0, snapshot: null, loading: false, error: null });
  // The approval queue: the room orders the rows and answers every refusal itself.
  const [approvalPanel, setApprovalPanel] = useState<{
    open: boolean;
    queue: ApprovalQueue | null;
    loading: boolean;
    error: string | null;
    busy: boolean;
    outcome: AcceptApprovalsResponse | null;
  }>({ open: false, queue: null, loading: false, error: null, busy: false, outcome: null });

  const data = snapshot.data;
  const selectedCard = data.cards.find((card) => card.id === selectedId) ?? null;
  const live = snapshot.status === 'open';
  // A human and their own agent share one row and one colour; two sponsors' agents
  // can never look alike because each sits under its own sponsor.
  const presenceGroups = groupPresence(data.presence, data.sponsors, data.agentLabels);
  const cardProposals =
    selectedId === null ? [] : data.proposals.filter((proposal) => proposal.objectId === selectedId);
  const ownAttribution =
    data.session === null
      ? null
      : attributionOf(data.session.actor, data.sponsors, data.agentLabels);
  // The connected-agents list route is the room owner's. Ownership is room state,
  // not a token scope, so a member is known non-owner before any request is made.
  const canListAgents = isRoomOwner(data.session, data.room);
  // The header names the signed-in person once (the YOU badge on the left); the
  // presence chips on the right show the other people in the room.
  const otherPresenceGroups =
    ownAttribution === null
      ? presenceGroups
      : presenceGroups.filter((group) => group.sponsorId !== ownAttribution.sponsorId);
  // An observer is read-only: the server refuses every write, so the canvas must
  // not offer one. Derived from the session's own scopes, which the server set from
  // the membership role at join time.
  const contributing = canContribute(data.session);
  // The human the agent acts for: the socket's own sponsor once it is known,
  // otherwise the one this browser booted as. Never a fixed name.
  const agentSponsor = data.session?.sponsor ?? boot.room?.sponsor ?? null;

  /** Selecting a card binds it, and rebinding is what clears a stale context. */
  const selectCard = (cardId: string | null) => {
    setSelectedId(cardId);
    const card = data.cards.find((candidate) => candidate.id === cardId) ?? null;
    setBinding(bindSelection(card, data.revisions));
    // Presence context, not authorship: this says where the user is looking.
    store?.shareSelection(card?.x ?? 0, card?.y ?? 0);
  };

  const api = useMemo(
    () =>
      boot.room === null ? null : new RoomApi(ROOM_SERVER_ORIGIN, boot.room.roomId, boot.room.token),
    [boot.room],
  );

  /**
   * One compile per (card, revision) for the whole board, so a repaint never
   * recompiles. The revision arrives at call time, so the loader never captures the
   * snapshot from boot, when the board had no revisions yet.
   */
  const compileCache = useMemo(() => {
    if (api === null) return null;
    return new CompileCache(async (revision) => {
      const [outcome, runtimeSource] = await Promise.all([
        api.compile(revision.objectId, revision.revisionId),
        api.runtimeSource(),
      ]);
      return { outcome, runtimeSource };
    });
  }, [api]);

  /** The loader for one card: its head revision, compiled once. */
  const compileFor = useMemo(() => {
    if (compileCache === null) return null;
    return (card: { id: string }) => {
      const revisions = data.revisions.filter((revision) => revision.objectId === card.id);
      const head = revisions.reduce<(typeof revisions)[number] | null>(
        (best, revision) => (best === null || revision.seq > best.seq ? revision : best),
        null,
      );
      if (head === null || !revisionHasCompilableSource(head)) return null;
      const revision = head;
      return () => compileCache.get(revision);
    };
  }, [compileCache, data.revisions]);

  // The variant tree is projected from the snapshot the room already sends, so a
  // reload shows the same tree the live events did. The frontier and the loop's
  // pinned suite are read from the authority when the panel opens: the chart
  // plots the server's points, and the suite names each check result.
  const variantTree = useMemo(
    () =>
      selectedId === null
        ? null
        : buildVariantTree(
            {
              loops: data.loops,
              variants: data.variants,
              trials: data.trials,
              revisions: data.revisions,
            },
            selectedId,
          ),
    [selectedId, data.loops, data.variants, data.trials, data.revisions],
  );
  const [frontierPanel, setFrontierPanel] = useState<{
    loopId: string | null;
    frontier: LoopFrontier | null;
    labels: ReadonlyMap<string, string>;
    /** Runs read from the room's history, because the snapshot does not carry them. */
    runs: readonly CheckRun[];
    error: string | null;
  }>({ loopId: null, frontier: null, labels: new Map(), runs: [], error: null });

  /** Reads the frontier, its suite and the room's runs; only ever the server's numbers. */
  const loadFrontier = async (loopId: string) => {
    if (api === null) return;
    try {
      const [frontier, tree, runs] = await Promise.all([
        api.frontier(loopId),
        api.loopTree(loopId),
        api.checkRuns(),
      ]);
      setFrontierPanel({
        loopId,
        frontier,
        labels: checkLabelsOf(tree.suite),
        runs,
        error: null,
      });
    } catch (error) {
      setFrontierPanel((state) => ({
        ...state,
        loopId,
        frontier: null,
        error: error instanceof Error ? error.message : 'could not read the score frontier',
      }));
    }
  };

  /** The panel asks for the frontier of whatever loop this card has, once per loop. */
  const loopIdForCard = variantTree?.loop.id ?? null;
  useEffect(() => {
    if (loopIdForCard === null || frontierPanel.loopId === loopIdForCard) return;
    void loadFrontier(loopIdForCard);
    // `loadFrontier` closes over `api`, which is stable for a given room session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopIdForCard, frontierPanel.loopId]);

  const actions = useMemo<RoomActions>(
    () => ({
      pinComment: (cardId, x, y, body, selector) => store?.pinComment(cardId, x, y, body, selector),
      moveCard: (cardId, x, y) => store?.moveCard(cardId, x, y),
      focusCard: (cardId) => selectCard(cardId),
      rippleForward: (cardId) => void runForwardRipple(cardId),
      rippleBackFromComment: (commentId) => void runReverseRipple(commentId),
      // A prototype's control writes through the room, not the socket: the authority
      // answers and publishes the snapshot that every browser converges on. The
      // value applies when that snapshot lands, never before.
      writeState: async (cardId, name, value) => {
        if (api === null) throw new Error('this tab has no room session to write with');
        try {
          await api.writeState(cardId, { [name]: value });
        } catch (error) {
          throw new Error(
            error instanceof RoomApiError ? error.message : 'the room did not accept this change',
          );
        }
      },
      canWriteState: () => api !== null && contributing,
    }),
    // `selectCard` closes over the card list, so a selection binds the card the
    // user actually clicked; the ripple closures read the current stale records.
    [store, data.cards, data.revisions, data.stale, data.comments, api, contributing],
  );

  // One adapter owns how racing is spelled on the wire, so L08a changes one file.
  const surface = useMemo(
    () => (api === null || boot.room === null ? null : createRaceSurface(api, boot.room.roomId)),
    [api, boot.room],
  );

  /**
   * Redeems the invite this tab arrived with. The answer is this browser's own
   * identity, so the page navigates to the same board with the code stripped (a
   * spent code must not be re-posted on refresh) and boots again as that sponsor.
   */
  const submitJoin = async (displayName: string) => {
    if (boot.invite === null) return;
    setJoinBusy(true);
    setJoinError(null);
    try {
      await redeemInvite({
        origin: ROOM_SERVER_ORIGIN,
        code: boot.invite.code,
        displayName,
      });
      window.location.assign(postJoinUrl(window.location.href));
    } catch (error) {
      setJoinBusy(false);
      setJoinError(error instanceof Error ? error.message : 'could not join this room');
    }
  };

  /**
   * Mints the invite code and the link that carries it. The link names the room and
   * the code; it never contains a bearer, so whoever opens it is themselves.
   */
  const runInvite = async (role: InviteRole) => {
    if (boot.room === null) return;
    setInvitePanel((state) => ({ ...state, busy: true, error: null }));
    try {
      const issued = await createInvite({
        origin: ROOM_SERVER_ORIGIN,
        roomId: boot.room.roomId,
        token: boot.room.token,
        role,
        fetchImpl: (input, init) => window.fetch(input, init),
      });
      setInvitePanel({
        open: true,
        busy: false,
        error: null,
        issued: {
          link: inviteLink(window.location.href, boot.room.roomId, issued.code),
          role: issued.role,
          expiresAt: issued.expiresAt,
        },
      });
    } catch (error) {
      setInvitePanel((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'could not create the invite',
      }));
    }
  };

  /**
   * The Connect My Agent confirm click, and the only caller of the token route.
   * The label and the scope preset come from the dialog, so the token names the
   * agent the human described and carries exactly the scopes they picked — capped
   * by their own role, which the server re-checks.
   */
  const connectAgent = async (input: { label: string; presetId: AgentPresetId }) => {
    if (boot.room === null) return;
    if (data.session === null) {
      setAgentError('Waiting for the room to confirm your identity. Try again in a moment.');
      return;
    }
    setAgentBusy(true);
    setAgentError(null);
    try {
      const minted = await mintAgentToken({
        origin: ROOM_SERVER_ORIGIN,
        roomId: boot.room.roomId,
        token: boot.room.token,
        agentLabel: input.label.length === 0 ? agentLabelFor(boot.room.sponsor.displayName) : input.label,
        scopes: scopesForPreset(input.presetId, data.session.token.scopes),
        fetchImpl: (input_, init) => window.fetch(input_, init),
      });
      setConnectedAgent(minted);
      setAgentBusy(false);
      void loadAgents();
    } catch (error) {
      setAgentBusy(false);
      setAgentError(error instanceof Error ? error.message : 'could not connect an agent');
    }
  };

  /**
   * Reads the connected-agents panel. The route is the owner's, so a member sees
   * the refusal the authority gave rather than an empty list that would read as
   * "nobody is connected".
   */
  const loadAgents = async () => {
    if (boot.room === null) return;
    if (!canListAgents) {
      setAgentRows([]);
      setAgentsError(null);
      return;
    }
    try {
      const list = await listConnectedAgents({
        origin: ROOM_SERVER_ORIGIN,
        roomId: boot.room.roomId,
        token: boot.room.token,
        fetchImpl: (input, init) => window.fetch(input, init),
      });
      setAgentRows(list.agents);
      setAgentsError(null);
    } catch (error) {
      setAgentRows((rows) => rows ?? []);
      setAgentsError(error instanceof Error ? error.message : 'could not read connected agents');
    }
  };

  /**
   * Revoking is the owner's act; the row leaves the panel when the authority
   * confirms, and the agent's next call is refused because its tokens are gone.
   */
  const revokeAgent = async (agentSessionId: string) => {
    if (boot.room === null) return;
    setRevokingAgent(agentSessionId);
    setAgentsError(null);
    try {
      await revokeConnectedAgent({
        origin: ROOM_SERVER_ORIGIN,
        roomId: boot.room.roomId,
        token: boot.room.token,
        agentSessionId,
        fetchImpl: (input, init) => window.fetch(input, init),
      });
      setAgentRows((rows) => (rows === null ? rows : withoutRevoked(rows, agentSessionId)));
      if (connectedAgent !== null && connectedAgent.session.id === agentSessionId) {
        setConnectedAgent(null);
      }
      setRevokingAgent(null);
    } catch (error) {
      setRevokingAgent(null);
      setAgentsError(error instanceof Error ? error.message : 'could not revoke this agent');
    }
  };

  /** Opening the dialog reads the panel; it never mints a token. */
  const openAgentDialog = () => {
    setAgentOpen(true);
    setAgentError(null);
    setAgentsError(null);
    if (canListAgents) void loadAgents();
    else setAgentRows([]);
  };

  /**
   * Files a proposal as the connected agent, against the bound revision the human
   * saw. The agent's own token authors it, so the server records an agent author.
   * Nothing is connected on page load, so this is refused until Connect My Agent
   * has actually minted a token.
   */
  const proposeAsAgent = async (card: (typeof data.cards)[number]) => {
    if (boot.room === null || connectedAgent === null || binding === null || binding.revisionId === null) {
      setRace((state) => ({ ...state, error: 'Connect an agent before proposing as one.' }));
      return;
    }
    setRace((state) => ({ ...state, busy: true, error: null }));
    try {
      const agentApi = new RoomApi(ROOM_SERVER_ORIGIN, boot.room.roomId, connectedAgent.bearer);
      // A proposal payload is card *content*: placement and check-run bookkeeping
      // belong to the card row, and the schema rejects them.
      const { id, roomId, x, y, width, height, zIndex, ownerSponsorId, createdAt, updatedAt, ...content } =
        card as typeof card & { lastCheckRunId?: unknown };
      const { lastCheckRunId, ...payload } = content as typeof content & { lastCheckRunId?: unknown };
      void id; void roomId; void x; void y; void width; void height; void zIndex;
      void ownerSponsorId; void createdAt; void updatedAt; void lastCheckRunId;
      await agentApi.createProposal({
        objectId: card.id,
        baseRevisionId: RevisionId.parse(binding.revisionId),
        payload: payload as never,
      });
      setRace((state) => ({ ...state, busy: false }));
    } catch (error) {
      setRace((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'proposal failed',
      }));
    }
  };

  const headOf = (objectId: string) => {
    const revisions = data.revisions.filter((revision) => revision.objectId === objectId);
    return revisions.reduce<(typeof revisions)[number] | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
  };

  const runFork = async (card: (typeof data.cards)[number]) => {
    if (api === null) return;
    setRace((state) => ({ ...state, busy: true, error: null }));
    try {
      if (surface === null) return;
      const result = await forkAndRace({ api, surface, card });
      setRace((state) => ({
        trials: [...state.trials, ...result.trials],
        labels: new Map([
          ...state.labels,
          ...result.branches.map((branch) => [branch.branchId, branch.label] as const),
        ]),
        forkCardId: result.forkCardId,
        error: null,
        busy: false,
      }));
    } catch (error) {
      setRace((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'fork failed',
      }));
    }
  };

  const runSynthesize = async (card: (typeof data.cards)[number], winner: RaceTrial) => {
    if (api === null) return;
    const targetRevision = headOf(card.id);
    if (targetRevision === null) {
      setRace((state) => ({ ...state, error: 'this card has no revision to merge into yet' }));
      return;
    }
    const forkCard = data.cards.find((candidate) => candidate.id === race.forkCardId);
    if (forkCard === undefined) {
      setRace((state) => ({ ...state, error: 'the forked card is not in the snapshot yet' }));
      return;
    }
    setRace((state) => ({ ...state, busy: true, error: null }));
    try {
      if (surface === null) return;
      const result = await synthesize({
        api,
        surface,
        forkCard,
        winner,
        targetCard: card,
        targetRevision,
      });
      if (result.candidateRevisionId === null || result.candidate === null) {
        const failed = result.run.results.filter((entry) => entry.status === 'failed').length;
        setPendingMerge(null);
        setRace((state) => ({
          ...state,
          busy: false,
          error: `synthesis ran its checks red (${failed} failed of ${result.run.results.length}); nothing is ready to accept`,
        }));
        return;
      }
      setPendingMerge({ id: result.mergeId, winnerLabel: winner.variant.label });
      setRace((state) => ({ ...state, busy: false }));
    } catch (error) {
      setPendingMerge(null);
      setRace((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'merge failed',
      }));
    }
  };

  /**
   * Promotes the candidate the server composed for this merge. The request carries
   * no content: the winning revision is already stored server-side and the merge
   * names it, so the client only names the merge it is accepting.
   */
  const runAccept = async () => {
    if (api === null || pendingMerge === null) return;
    setRace((state) => ({ ...state, busy: true, error: null }));
    try {
      await api.acceptMerge(pendingMerge.id);
      setPendingMerge(null);
      setRace((state) => ({ ...state, busy: false }));
    } catch (error) {
      setRace((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'accept failed',
      }));
    }
  };

  const agentToken =
    connectedAgent === null ? null : { token: connectedAgent.token, bearer: connectedAgent.bearer };

  /** Reads the chain from the authority; the panel renders only what came back. */
  const loadHistory = async (cardId: string) => {
    if (api === null) return;
    setHistoryPanel((state) => ({ ...state, loading: true, error: null, staleNotice: null }));
    try {
      const history = await api.cardHistory(cardId);
      setHistoryPanel((state) => ({ ...state, history, loading: false }));
    } catch (error) {
      setHistoryPanel((state) => ({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : 'could not read the card history',
      }));
    }
  };

  const openHistory = (cardId: string) => {
    setHistoryPanel({
      open: true,
      cardId,
      history: null,
      loading: true,
      error: null,
      staleNotice: null,
      busy: false,
    });
    void loadHistory(cardId);
  };

  /**
   * Restore is append-only and human-only. A 409 means the head moved while the
   * human was choosing, so the panel reloads the chain and says so instead of
   * retrying the same stale base.
   */
  const runRestore = async (revision: (typeof data.revisions)[number]) => {
    const cardId = historyPanel.cardId;
    const history = historyPanel.history;
    if (api === null || cardId === null || history === null || history.headRevisionId === null) return;
    setHistoryPanel((state) => ({ ...state, busy: true, error: null, staleNotice: null }));
    try {
      await api.restoreRevision(cardId, {
        revisionId: revision.revisionId,
        baseRevisionId: history.headRevisionId,
      });
      const reloaded = await api.cardHistory(cardId);
      setHistoryPanel((state) => ({ ...state, busy: false, history: reloaded }));
    } catch (error) {
      const conflict = staleConflictOf(error);
      if (conflict === null) {
        setHistoryPanel((state) => ({
          ...state,
          busy: false,
          error: error instanceof Error ? error.message : 'restore failed',
        }));
        return;
      }
      // Refetch, then report: the human sees the head that superseded their choice.
      const reloaded = await api.cardHistory(cardId);
      setHistoryPanel((state) => ({
        ...state,
        busy: false,
        history: reloaded,
        staleNotice: conflict.message,
      }));
    }
  };

  const historyCard =
    historyPanel.cardId === null
      ? null
      : (data.cards.find((card) => card.id === historyPanel.cardId) ?? null);

  /** Reads one comparison from the authority; the modal renders only what came back. */
  const loadCompare = async (query: CompareQuery) => {
    if (api === null) return;
    setComparePanel((state) => ({ ...state, open: true, query, loading: true, error: null, stale: null }));
    try {
      const result = await api.compare(query);
      setComparePanel((state) => ({ ...state, result, loading: false }));
    } catch (error) {
      setComparePanel((state) => ({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : 'could not read the comparison',
      }));
    }
  };

  /** Compare from the board: the card's newest revision against the one before it. */
  const openBoardCompare = (cardId: string) => {
    const pair: ComparePair | null = boardComparePair(revisionsOf(data.revisions, cardId));
    if (pair === null) return;
    void loadCompare({
      objectId: cardId,
      leftRevisionId: pair.left.revisionId,
      rightRevisionId: pair.right.revisionId,
    });
  };

  /** Compare from an open proposal: the proposal against the revision it was drafted on. */
  const openProposalCompare = (proposalId: string) => {
    void loadCompare({ proposalId });
  };

  /** Compare from History: the chosen row on the left, the server-named head on the right. */
  const openHistoryCompare = (revision: (typeof data.revisions)[number]) => {
    if (historyPanel.history === null) return;
    const pair = historyComparePair(historyPanel.history, revision);
    if (pair === null) return;
    void loadCompare({
      objectId: pair.right.objectId,
      leftRevisionId: pair.left.revisionId,
      rightRevisionId: pair.right.revisionId,
    });
  };

  /**
   * Accept/Decline, recorded by the authority. A 409 is not retried: the modal shows
   * which revision superseded the one reviewed and re-reads the comparison, so the
   * human decides against what is actually current.
   */
  const runDecide = async (kind: 'approve' | 'decline', rationale: string) => {
    const current = comparePanel.result;
    const query = comparePanel.query;
    if (api === null || current === null || query === null) return;
    setComparePanel((state) => ({ ...state, busy: true, error: null, stale: null }));
    try {
      const outcome = await decideWithRecompare({
        result: current,
        kind,
        rationale,
        record: async (request) => {
          await api.recordDecision(request);
        },
        reload: () => api.compare(query),
      });
      if (outcome.kind === 'decided') {
        setComparePanel((state) => ({ ...state, busy: false, result: outcome.result }));
        return;
      }
      setComparePanel((state) => ({
        ...state,
        busy: false,
        result: outcome.result,
        stale: { conflict: outcome.conflict, sides: outcome.sides },
      }));
    } catch (error) {
      setComparePanel((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'the decision was refused',
      }));
    }
  };

  const selectedRevisions =
    selectedId === null ? [] : revisionsOf(data.revisions, selectedId);
  const compareBlocker = boardCompareBlocker(selectedRevisions);

  /** Revision id -> `rev N`, so a pin or an entry names the base it was pinned to. */
  const revisionLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const revision of data.revisions) labels.set(revision.revisionId, `rev ${revision.seq}`);
    return labels;
  }, [data.revisions]);

  /** Why each stale card is stale, derived from the edges the room sent. */
  const staleReasons = useMemo(
    () => staleReasonsByObject(data.stale, data.edges, data.cards, data.revisions),
    [data.stale, data.edges, data.cards, data.revisions],
  );

  /** Which upstream cards each prototype's pins will teach. */
  const reverseTargets = useMemo(() => {
    const targets = new Map<string, readonly string[]>();
    for (const card of data.cards) {
      if (card.type !== 'prototype') continue;
      const upstream = reverseRippleTargets(data.edges, card.id, data.cards);
      if (upstream.length > 0) targets.set(card.id, upstream.map((upstreamCard) => upstreamCard.title));
    }
    return targets;
  }, [data.cards, data.edges]);

  const causalState = useMemo<CausalState>(
    () => ({
      staleReasons,
      rippleBusyCardId: causal.rippleBusyCardId,
      rippleError: causal.rippleError,
      canRipple: contributing,
      reverseBusyCommentId: causal.reverseBusyCommentId,
      reverseError: causal.reverseError,
      reverseTargets: reverseTargets,
      revisionLabels,
    }),
    [staleReasons, causal, contributing, reverseTargets, revisionLabels],
  );

  /**
   * One click on a stale card. The request names the upstream card and the
   * revision that moved — never the dependent or its content — and the answer's
   * proposals are shown before anyone accepts one.
   */
  const runForwardRipple = async (cardId: string) => {
    if (api === null) return;
    const record = data.stale.find((candidate) => candidate.objectId === cardId);
    if (record === undefined) {
      setCausal((state) => ({ ...state, rippleError: 'this card is not stale any more' }));
      return;
    }
    setCausal((state) => ({ ...state, rippleBusyCardId: cardId, rippleError: null }));
    try {
      const result = await api.forwardRipple(forwardRippleRequest(record));
      setCausal((state) => ({ ...state, rippleBusyCardId: null, rippleError: null }));
      setRippleDraft({
        drafts: rippleDraftsOf(result.proposals),
        repeated: result.createdProposalIds.length === 0,
        busy: false,
        error: null,
      });
    } catch (error) {
      setCausal((state) => ({
        ...state,
        rippleBusyCardId: null,
        rippleError: error instanceof Error ? error.message : 'the ripple was refused',
      }));
    }
  };

  /** A pin comment promoted back to the brief and tasks that drove the prototype. */
  const runReverseRipple = async (commentId: string) => {
    if (api === null) return;
    const comment = data.comments.find((candidate) => candidate.id === commentId);
    if (comment === undefined) return;
    setCausal((state) => ({ ...state, reverseBusyCommentId: commentId, reverseError: null }));
    try {
      const result = await api.reverseRipple(reverseRippleRequest(comment));
      setCausal((state) => ({ ...state, reverseBusyCommentId: null, reverseError: null }));
      setRippleDraft({
        drafts: rippleDraftsOf(result.proposals),
        repeated: result.createdProposalIds.length === 0,
        busy: false,
        error: null,
      });
    } catch (error) {
      setCausal((state) => ({
        ...state,
        reverseBusyCommentId: null,
        reverseError: {
          commentId,
          message: error instanceof Error ? error.message : 'the ripple was refused',
        },
      }));
    }
  };

  /** A proposal row plus the card and base it names, as the draft modal shows it. */
  function rippleDraftsOf(proposals: readonly ProposalValue[]): RippleDraft[] {
    return proposals.map((proposal) => {
      const card = data.cards.find((candidate) => candidate.id === proposal.objectId);
      const base = data.revisions.find((revision) => revision.revisionId === proposal.baseRevisionId);
      const source =
        proposal.origin.kind === 'direct' ? null : proposal.origin.sourceObjectId;
      const sourceCard =
        source === null ? undefined : data.cards.find((candidate) => candidate.id === source);
      return {
        proposal,
        objectTitle: card?.title ?? proposal.objectId,
        objectType: card?.type ?? 'card',
        baseSeq: base?.seq ?? null,
        sourceLabel:
          sourceCard === undefined
            ? 'the room'
            : `${sourceCard.type} "${sourceCard.title}"`,
      };
    });
  }

  /**
   * What a row's button does. Every branch is a route the room serves: a stale
   * entry ripples forward, a review or proposal opens the comparison it names, and
   * a superseded or unconfirmed entry opens the card instead of acting on a base
   * nobody can vouch for.
   */
  const actOnAttention = (row: AttentionRow, action: AttentionAction) => {
    switch (action.kind) {
      case 'ripple-forward':
        void runForwardRipple(row.objectId);
        return;
      case 'compare-proposal':
        openProposalCompare(action.proposalId);
        return;
      case 'compare-pinned':
        // The review is pinned to a revision; comparing it with the head is what
        // the reviewer needs to see. It is the same typed diff the Compare view uses.
        if (row.headRevisionId !== null && row.headRevisionId !== row.revisionId) {
          void loadCompare({
            objectId: row.objectId,
            leftRevisionId: RevisionId.parse(row.revisionId),
            rightRevisionId: RevisionId.parse(row.headRevisionId),
          });
        } else {
          selectCard(row.objectId);
        }
        return;
      case 'focus':
        selectCard(row.objectId);
        return;
    }
  };

  const loadMergeBranches = async () => {
    if (api === null) return;
    setMergeStudio((state) => ({ ...state, loading: true, error: null }));
    try {
      const branches = await api.branches();
      setMergeStudio((state) => ({ ...state, branches, loading: false }));
    } catch (error) {
      setMergeStudio((state) => ({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : 'could not read the room branches',
      }));
    }
  };

  const openMergeStudio = () => {
    setMergeStudio({
      open: true,
      branches: null,
      sections: {},
      loading: true,
      error: null,
      busy: false,
      candidate: null,
      run: null,
    });
    void loadMergeBranches();
  };

  /** Reads one picked branch's kept revision sections, once per branch id. */
  const loadMergeSections = async (branchId: string) => {
    if (api === null) return;
    const branch = mergeStudio.branches?.find((candidate) => candidate.id === branchId);
    if (branch === undefined) return;
    setMergeStudio((state) => ({
      ...state,
      sections: { ...state.sections, [branchId]: { index: null, loading: true, error: null } },
    }));
    try {
      const index = await api.sections(branch.objectId, branch.headRevisionId);
      setMergeStudio((state) => ({
        ...state,
        sections: { ...state.sections, [branchId]: { index, loading: false, error: null } },
      }));
    } catch (error) {
      setMergeStudio((state) => ({
        ...state,
        sections: {
          ...state.sections,
          [branchId]: {
            index: null,
            loading: false,
            error: error instanceof Error ? error.message : 'could not read this revision\'s sections',
          },
        },
      }));
    }
  };

  /** Creates the merge row the room requires, then composes and measures the candidate. */
  const runCompose = async (input: {
    source: ComposeSideInfo;
    target: ComposeSideInfo;
    selection: MergeStudioSelection;
  }) => {
    if (api === null) return;
    setMergeStudio((state) => ({ ...state, busy: true, error: null }));
    try {
      const merge = await api.createMerge(mergeRequestFor({ source: input.source, target: input.target }));
      const response = await api.composeSections(merge.id, {
        parts: composeParts({ source: input.source, target: input.target, selection: input.selection }),
      });
      setMergeStudio((state) => ({
        ...state,
        busy: false,
        candidate: response,
        run: composeRunView(response.run),
      }));
    } catch (error) {
      setMergeStudio((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'the compose was refused',
      }));
    }
  };

  const mergeBranchOptions: MergeBranchOption[] = (mergeStudio.branches ?? [])
    .map((branch) => {
      const card = data.cards.find((candidate) => candidate.id === branch.objectId);
      const revision =
        data.revisions.find((candidate) => candidate.revisionId === branch.headRevisionId) ?? null;
      const sectionState = mergeStudio.sections[branch.id];
      return {
        branch,
        cardTitle: card?.title ?? branch.objectId,
        revision,
        sections: sectionState?.index ?? null,
        sectionsLoading: sectionState?.loading ?? false,
        sectionsError: sectionState?.error ?? null,
        prototype: card === undefined || card.type === 'prototype',
      };
    })
    .filter((option) => option.prototype)
    .map(({ prototype: _prototype, ...option }) => option);

  /** Reads the room as of one sequence; only ever a GET, so scrubbing writes nothing. */
  const loadReplay = async (seq: number) => {
    if (api === null) return;
    setTimeTravel((state) => ({ ...state, seq, loading: true, error: null }));
    try {
      const snapshot = await api.replay(seq);
      setTimeTravel((state) =>
        state.seq === seq ? { ...state, snapshot, loading: false } : state,
      );
    } catch (error) {
      setTimeTravel((state) =>
        state.seq === seq
          ? {
              ...state,
              snapshot: null,
              loading: false,
              error: error instanceof Error ? error.message : 'could not read the room at that revision',
            }
          : state,
      );
    }
  };

  /** One stable compiler for replayed revisions: compiling is a read, never a write. */
  const replayCompiler = useMemo(
    () => (compileCache === null ? undefined : (revision: Revision) => compileCache.get(revision)),
    [compileCache],
  );

  const openTimeTravel = () => {
    const start = clampReplaySeq(data.seq, data.seq);
    setTimeTravel({ open: true, seq: start, snapshot: null, loading: true, error: null });
    void loadReplay(start);
  };

  const scrubReplay = (seq: number) => {
    void loadReplay(clampReplaySeq(seq, data.seq));
  };

  const loadApprovals = async () => {
    if (api === null) return;
    setApprovalPanel((state) => ({ ...state, loading: true, error: null }));
    try {
      const queue = await api.approvals();
      setApprovalPanel((state) => ({ ...state, queue, loading: false }));
    } catch (error) {
      setApprovalPanel((state) => ({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : 'could not read the approval queue',
      }));
    }
  };

  const openApprovals = () => {
    setApprovalPanel({
      open: true,
      queue: null,
      loading: true,
      error: null,
      busy: false,
      outcome: null,
    });
    void loadApprovals();
  };

  /**
   * Accepts the passing subset the modal named. The room answers what landed and why
   * the rest stayed; the queue is re-read so the accepted rows leave the backlog.
   */
  const runAcceptApprovals = async (proposalIds: readonly string[]) => {
    if (api === null) return;
    setApprovalPanel((state) => ({ ...state, busy: true, error: null }));
    try {
      const outcome = await api.acceptApprovals(proposalIds);
      setApprovalPanel((state) => ({ ...state, outcome }));
      try {
        const queue = await api.approvals();
        setApprovalPanel((state) => ({ ...state, busy: false, queue }));
      } catch (reloadError) {
        setApprovalPanel((state) => ({
          ...state,
          busy: false,
          error:
            reloadError instanceof Error
              ? reloadError.message
              : 'the accept landed but the queue could not be re-read',
        }));
      }
    } catch (error) {
      setApprovalPanel((state) => ({
        ...state,
        busy: false,
        error: error instanceof Error ? error.message : 'the accept was refused',
      }));
    }
  };

  // An invite link opens here and nowhere else: this browser holds no identity yet,
  // so there is no board to show and nothing to mint until it names itself.
  if (boot.phase === 'join' && boot.invite !== null) {
    return <JoinGate busy={joinBusy} error={joinError} onSubmit={(name) => void submitJoin(name)} />;
  }

  return (
    <div className="flex h-full flex-col bg-paper text-ink">
      <header className="flex flex-none items-center gap-4 border-b border-rule bg-[#fbf8f1] px-5 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="grid size-7 place-items-center rounded-md bg-ink font-display text-[15px] font-semibold text-paper">
            K
          </span>
          <div className="leading-tight">
            <h1 className="font-display text-[15px] font-semibold">
              {data.room?.name ?? (boot.phase === 'failed' ? 'No room' : 'Opening room…')}
            </h1>
            <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">
              spatial studio · {data.cards.length} card{data.cards.length === 1 ? '' : 's'}
            </p>
          </div>
        </div>

        <div className="mx-1 h-6 w-px bg-rule" />

        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold',
              live ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
            )}
            title={ROOM_MODE === 'local' ? 'Local hub — no room server' : `Room server ${ROOM_SERVER_ORIGIN || window.location.origin}`}
          >
            <span className={cn('size-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn animate-pulse')} />
            {boot.phase === 'failed' ? 'server unreachable' : (STATUS_COPY[snapshot.status] ?? snapshot.status)}
          </span>
          <span className="hidden text-[11px] text-ink-faint sm:inline">
            {presenceLabel(Math.max(0, data.presence.length - 1))}
          </span>
          {ownAttribution === null ? null : (
            <span
              className="hidden items-center gap-1 rounded-full border border-rule bg-white px-2 py-0.5 md:inline-flex"
              title="You are acting as this identity"
            >
              <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-ink-faint">you</span>
              <AttributionChip attribution={ownAttribution} />
            </span>
          )}
          {data.session !== null && !contributing ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-paper-deep px-2.5 py-1 text-[11px] font-semibold text-ink-soft"
              title="Your invite granted read-only access, so every write is refused"
              data-read-only="true"
            >
              read-only
            </span>
          ) : null}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {otherPresenceGroups.slice(0, 3).map((group) => (
            <span
              key={group.sponsorId}
              className="flex items-center gap-1.5 rounded-lg border border-rule bg-white px-1.5 py-1"
            >
              <SponsorPair group={group} />
            </span>
          ))}
          <InviteButton
            session={data.session}
            roomReady={boot.room !== null}
            onOpen={() =>
              setInvitePanel({ open: true, busy: false, error: null, issued: null })
            }
          />
          <button
            type="button"
            onClick={openApprovals}
            disabled={api === null}
            data-open-approvals="true"
            title="Proposals waiting for your decision, ordered by check status"
            className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint disabled:opacity-40"
          >
            Approvals
          </button>
          <button
            type="button"
            onClick={openMergeStudio}
            disabled={api === null}
            data-open-merge-studio="true"
            title="Compose a candidate from chosen sections of two branches"
            className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint disabled:opacity-40"
          >
            Merge studio
          </button>
          <button
            type="button"
            onClick={openTimeTravel}
            disabled={api === null}
            data-open-time-travel="true"
            title="Replay the room at an earlier revision, read-only"
            className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint disabled:opacity-40"
          >
            Time travel
          </button>
          <button
            type="button"
            onClick={openAgentDialog}
            disabled={boot.room === null || agentBusy || !contributing}
            title={
              !contributing
                ? 'An observer cannot connect an agent: the room is read-only for you'
                : connectedAgent === null
                  ? 'Mint a scoped token for your own agent'
                  : 'This agent is connected; open to copy its token'
            }
            data-agent-connected={connectedAgent === null ? 'false' : 'true'}
            className="rounded-lg border border-ink bg-ink px-3 py-1.5 text-[11.5px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
          >
            {agentBusy ? 'Connecting…' : connectedAgent === null ? 'Connect my agent' : 'Agent connected'}
          </button>
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <CanvasShell
          snapshot={snapshot}
          actions={actions}
          causal={causalState}
          selectedId={selectedId}
          onSelect={selectCard}
          compileFor={compileFor}
          fitViewPadding={BOARD_FIT_PADDING}
        />

        {/* One left rail stacks the inspector above the inbox. Each child scrolls
            inside its own box, so the inbox can never cover the RacePanel accept
            button and the rail stops above the React Flow controls. */}
        <div
          className="pointer-events-none absolute bottom-28 left-4 top-4 z-10 flex w-[264px] flex-col gap-3"
          data-left-rail="true"
        >
        <aside
          className={cn(
            'pointer-events-auto overflow-y-auto overscroll-contain rounded-xl border border-rule bg-[#fffdf8]/95 p-3.5 shadow-[0_10px_30px_rgb(27_35_48_/_0.08)] backdrop-blur',
            // An empty inspector sizes to its hint; a selected card's inspector takes
            // the rail's remaining height and scrolls inside it, above the inbox.
            selectedCard === null ? 'flex-none' : 'min-h-0 flex-1',
          )}
          data-selection-sidebar="true"
        >
          <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-faint">Selection</p>
          {selectedCard === null ? (
            <div className="mt-1.5 space-y-2">
              <p className="text-[12px] leading-relaxed text-ink-soft">
                Click a card to inspect it. Drag the board to pan; scroll to zoom.
              </p>
              <div className="pointer-events-auto">
                <BindingBar
                  binding={binding}
                  revisions={data.revisions}
                  action="Proposing"
                  onRebind={() => {}}
                  onClear={() => setBinding(null)}
                  disabled
                />
              </div>
            </div>
          ) : (
            <div className="mt-1.5">
              <p className="font-display text-[15px] font-semibold leading-tight">{selectedCard.title}</p>
              <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink-faint">
                {selectedCard.type} · {Math.round(selectedCard.x)},{Math.round(selectedCard.y)}
              </p>
              <p className="mt-2 text-[11.5px] leading-relaxed text-ink-soft">
                {selectedCard.type === 'prototype'
                  ? `${selectedCard.checkBar.length} live checks · ${data.comments.filter((comment) => comment.anchor.objectId === selectedCard.id).length} pins`
                  : selectedCard.type === 'brief'
                    ? `${selectedCard.goals.length} goals · ${selectedCard.openQuestions.length} open questions`
                    : `${selectedCard.rows.length} tasks · ${selectedCard.rows.filter((row) => row.status === 'done').length} done`}
              </p>
              <div className="pointer-events-auto mt-2 space-y-1.5">
                <BindingBar
                  binding={binding}
                  revisions={data.revisions}
                  action="Proposing"
                  onRebind={() => setBinding(bindSelection(selectedCard, data.revisions))}
                  onClear={() => setBinding(null)}
                  disabled={race.busy}
                />
                <button
                  type="button"
                  onClick={() => void proposeAsAgent(selectedCard)}
                  disabled={race.busy || bindingStatus(binding, data.revisions).state !== 'bound' || !contributing}
                  title={
                    !contributing
                      ? 'An observer cannot propose: the room is read-only for you'
                      : bindingStatus(binding, data.revisions).state === 'bound'
                        ? "File a proposal as this room's agent, against the bound revision"
                        : 'Bind a revision before proposing'
                  }
                  className="w-full rounded-md border border-ink bg-ink px-2.5 py-1 text-[10.5px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
                >
                  {race.busy ? 'Proposing…' : 'Propose as agent'}
                </button>
                <button
                  type="button"
                  onClick={() => openBoardCompare(selectedCard.id)}
                  disabled={compareBlocker !== null}
                  title={compareBlocker ?? 'Compare this card\'s newest revision against the one before it'}
                  className="w-full rounded-md border border-rule bg-white px-2.5 py-1 text-[10.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint hover:bg-paper active:bg-paper-deep disabled:opacity-40"
                >
                  Compare {compareBlocker === null ? `(${selectedRevisions.length})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => openHistory(selectedCard.id)}
                  title="Every revision of this card, with a restore that appends a new head"
                  className="w-full rounded-md border border-rule bg-white px-2.5 py-1 text-[10.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint hover:bg-paper active:bg-paper-deep"
                >
                  History ({selectedRevisions.length})
                </button>
              </div>
              {selectedCard.type === 'prototype' ? (
                <div className="pointer-events-auto -mx-3.5 -mb-3.5 mt-2 overflow-hidden rounded-b-xl">
                  <RacePanel
                    card={selectedCard}
                    trials={race.trials}
                    tree={variantTree}
                    branchLabels={race.labels}
                    busy={race.busy}
                    error={race.error}
                    frontier={frontierPanel.frontier}
                    frontierError={frontierPanel.error}
                    checkLabels={frontierPanel.labels}
                    runs={frontierPanel.runs.length > 0 ? frontierPanel.runs : data.checkRuns}
                    loadShot={
                      api === null
                        ? null
                        : (objectId, revisionId, viewport) =>
                            api.screenshot(objectId, revisionId, viewport)
                    }
                    onFork={() => void runFork(selectedCard)}
                    onSynthesize={(winner) => void runSynthesize(selectedCard, winner)}
                    onAccept={() => void runAccept()}
                    pendingMerge={pendingMerge}
                    targetRevision={headOf(selectedCard.id)}
                  />
                </div>
              ) : null}
              {cardProposals.length > 0 ? (
                <div className="pointer-events-auto mt-2 border-t border-rule-soft pt-1.5">
                  <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">
                    Proposals ({cardProposals.length})
                  </p>
                  <ul className="mt-1 space-y-1">
                    {cardProposals.map((proposal) => {
                      // An agent's proposal keeps its agent marker: the sponsor is
                      // credited, but the action is never presented as the human's.
                      const attribution = attributionOf(proposal.author, data.sponsors, data.agentLabels);
                      return (
                        <li
                          key={proposal.id}
                          className="rounded border border-rule-soft bg-white px-1.5 py-1"
                          data-proposal={proposal.id}
                        >
                          <AttributionChip attribution={attribution} />
                          <span className="mt-0.5 block font-mono text-[9px] text-ink-faint">
                            base {data.revisions.find((r) => r.revisionId === proposal.baseRevisionId)?.seq ?? '?'} ·{' '}
                            {proposal.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => openProposalCompare(proposal.id)}
                            title="Compare this proposal against the revision it was drafted on"
                            className="mt-1 w-full rounded border border-rule bg-white px-1.5 py-0.5 text-[10px] font-semibold text-ink-soft hover:border-ink-faint"
                          >
                            Compare proposal
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
          {boot.error !== null ? (
            <p className="mt-2 rounded-md bg-danger-soft px-2 py-1.5 text-[10.5px] leading-relaxed text-danger">
              {boot.error} — start the room server or set VITE_ROOM_MODE=local.
            </p>
          ) : null}
          {data.error !== null ? (
            <p className="mt-2 rounded-md bg-danger-soft px-2 py-1 text-[10.5px] text-danger">{data.error.message}</p>
          ) : null}
          {boot.phase === 'connecting' ? (
            <LoadingState className="mt-2" label="Opening the room" rows={2} />
          ) : null}
        </aside>

          {api !== null && data.session !== null ? (
            <div
              className="pointer-events-auto max-h-[34vh] flex-none overflow-y-auto overscroll-contain rounded-xl"
              data-attention-slot="true"
            >
              <AttentionInbox
                // Keyed on the revision count: a revision landing is what can turn a
                // live pin into a superseded one, so the inbox re-reads then.
                key={data.revisions.length}
                load={() => api.attention()}
                sponsorId={String(data.session.actor.sponsorId)}
                cards={data.cards}
                revisions={data.revisions}
                edges={data.edges}
                sponsors={data.sponsors}
                agentLabels={data.agentLabels}
                onAct={actOnAttention}
              />
            </div>
          ) : null}
        </div>

        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-rule bg-[#fffdf8]/95 px-3.5 py-1.5 text-[10.5px] text-ink-faint shadow-sm backdrop-blur">
          drag to pan · scroll to zoom · click a card to inspect · <kbd>⌘</kbd>+scroll to zoom fast
        </div>
      </main>

      {agentOpen && agentSponsor !== null ? (
        <ConnectAgentModal
          sponsor={agentSponsor}
          humanScopes={data.session?.token.scopes ?? []}
          token={agentToken}
          mcpUrl={MCP_URL}
          busy={agentBusy}
          error={agentError}
          agents={agentRows}
          agentsError={agentsError}
          canListAgents={canListAgents}
          revoking={revokingAgent}
          onConnect={(input) => void connectAgent(input)}
          onRevoke={(agentSessionId) => void revokeAgent(agentSessionId)}
          onReloadAgents={() => void loadAgents()}
          onClose={() => setAgentOpen(false)}
        />
      ) : null}

      {invitePanel.open ? (
        <InviteModal
          roomName={data.room?.name ?? boot.room?.room.name ?? 'this room'}
          busy={invitePanel.busy}
          error={invitePanel.error}
          invite={invitePanel.issued}
          onInvite={(role) => void runInvite(role)}
          onClose={() => setInvitePanel({ open: false, busy: false, error: null, issued: null })}
        />
      ) : null}

      {historyPanel.open && historyCard !== null ? (
        <HistoryModal
          card={historyCard}
          history={historyPanel.history}
          loading={historyPanel.loading}
          error={historyPanel.error}
          gate={promotionGate(data.session, 'restore')}
          busy={historyPanel.busy}
          staleNotice={historyPanel.staleNotice}
          onClose={() => setHistoryPanel((state) => ({ ...state, open: false }))}
          onRestore={(revision) => void runRestore(revision)}
          onCompare={(revision) => openHistoryCompare(revision)}
          onReload={() => {
            if (historyPanel.cardId !== null) void loadHistory(historyPanel.cardId);
          }}
        />
      ) : null}

      {comparePanel.open ? (
        <CompareModal
          result={comparePanel.result}
          loading={comparePanel.loading}
          error={comparePanel.error}
          gate={promotionGate(data.session, 'approve')}
          sponsors={data.sponsors}
          agentLabels={data.agentLabels}
          busy={comparePanel.busy}
          stale={comparePanel.stale}
          onClose={() =>
            setComparePanel({
              open: false,
              query: null,
              result: null,
              loading: false,
              error: null,
              stale: null,
              busy: false,
            })
          }
          onDecide={(kind, rationale) => void runDecide(kind, rationale)}
          onReload={() => {
            if (comparePanel.query !== null) void loadCompare(comparePanel.query);
          }}
        />
      ) : null}

      {mergeStudio.open ? (
        <MergeStudioModal
          branches={mergeBranchOptions}
          loading={mergeStudio.loading}
          error={mergeStudio.error}
          busy={mergeStudio.busy}
          candidate={mergeStudio.candidate}
          run={mergeStudio.run}
          onLoadSections={(branchId) => void loadMergeSections(branchId)}
          onCompose={(input) => void runCompose(input)}
          onClose={() => setMergeStudio((state) => ({ ...state, open: false }))}
          onReload={() => void loadMergeBranches()}
        />
      ) : null}

      {timeTravel.open ? (
        <TimeTravelModal
          headSeq={data.seq}
          seq={timeTravel.seq}
          snapshot={timeTravel.snapshot}
          loading={timeTravel.loading}
          error={timeTravel.error}
          compileRevision={replayCompiler}
          onScrub={scrubReplay}
          onClose={() =>
            setTimeTravel({ open: false, seq: 0, snapshot: null, loading: false, error: null })
          }
        />
      ) : null}

      {approvalPanel.open ? (
        <ApprovalQueueModal
          queue={approvalPanel.queue}
          loading={approvalPanel.loading}
          error={approvalPanel.error}
          gate={promotionGate(data.session, 'approve')}
          busy={approvalPanel.busy}
          outcome={approvalPanel.outcome}
          sponsors={data.sponsors}
          agentLabels={data.agentLabels}
          onReload={() => void loadApprovals()}
          onAccept={(ids) => void runAcceptApprovals(ids)}
          onClose={() =>
            setApprovalPanel({
              open: false,
              queue: null,
              loading: false,
              error: null,
              busy: false,
              outcome: null,
            })
          }
        />
      ) : null}

      {rippleDraft === null ? null : (
        <RippleDraftModal
          drafts={rippleDraft.drafts}
          repeated={rippleDraft.repeated}
          sponsors={data.sponsors}
          agentLabels={data.agentLabels}
          busy={rippleDraft.busy}
          error={rippleDraft.error}
          onClose={() => setRippleDraft(null)}
          onReview={(draft) => {
            setRippleDraft(null);
            openProposalCompare(draft.proposal.id);
          }}
        />
      )}
    </div>
  );
}
