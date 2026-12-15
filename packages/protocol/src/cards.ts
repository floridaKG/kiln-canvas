import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { ItemId, ObjectId, RoomId, RunId, SponsorId } from './ids.js';
import { FiniteNumber, IsoDateTime, boundedString } from './primitives.js';
import { LiveCheckBar } from './checks.js';

export const CardType = z.enum(['brief', 'prototype', 'tasks']);
export type CardType = z.infer<typeof CardType>;

/** One requirement line; `done` is the checkbox state humans toggle. */
export const ChecklistItem = z.strictObject({
  id: ItemId,
  label: boundedString(200),
  done: z.boolean(),
});
export type ChecklistItem = z.infer<typeof ChecklistItem>;

export const TaskStatus = z.enum(['todo', 'in_progress', 'blocked', 'done']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** An ordered task row. The owner is either a human sponsor or an agent session. */
export const TaskRow = z.strictObject({
  id: ItemId,
  title: boundedString(200),
  owner: ActorIdentity.nullable(),
  status: TaskStatus,
  acceptanceCriteria: z.array(ChecklistItem),
  /**
   * The card owner's per-row decision that claiming it and moving its status need no
   * approval. Optional rather than defaulted so a row written before this flag existed
   * still parses and still means "needs approval".
   */
  selfServe: z.boolean().optional(),
});
export type TaskRow = z.infer<typeof TaskRow>;

/** Sandboxed mockup source; the viewer renders it in a locked-down iframe. */
export const PrototypeSource = z.strictObject({
  html: z.string().max(200_000),
  css: z.string().max(100_000),
  js: z.string().max(200_000),
});
export type PrototypeSource = z.infer<typeof PrototypeSource>;

export const ViewportMode = z.enum(['desktop', 'mobile']);
export type ViewportMode = z.infer<typeof ViewportMode>;

/**
 * Revisioned content of each card type, shared verbatim by `Card` (content plus
 * placement) and by revision payloads (content only). `type` is the discriminator.
 */
const briefShape = {
  type: z.literal('brief'),
  title: boundedString(200),
  bodyMarkdown: z.string().max(20_000),
  goals: z.array(ChecklistItem),
  constraints: z.array(ChecklistItem),
  openQuestions: z.array(ChecklistItem),
};

const prototypeShape = {
  type: z.literal('prototype'),
  title: boundedString(200),
  source: PrototypeSource,
  viewport: ViewportMode,
  checkBar: LiveCheckBar,
};

const tasksShape = {
  type: z.literal('tasks'),
  title: boundedString(200),
  rows: z.array(TaskRow).min(1),
};

export const BriefContent = z.strictObject(briefShape);
export type BriefContent = z.infer<typeof BriefContent>;

export const PrototypeContent = z.strictObject(prototypeShape);
export type PrototypeContent = z.infer<typeof PrototypeContent>;

export const TasksContent = z.strictObject(tasksShape);
export type TasksContent = z.infer<typeof TasksContent>;

export const CardContent = z.discriminatedUnion('type', [
  BriefContent,
  PrototypeContent,
  TasksContent,
]);
export type CardContent = z.infer<typeof CardContent>;

const placementShape = {
  id: ObjectId,
  roomId: RoomId,
  x: FiniteNumber,
  y: FiniteNumber,
  width: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }),
  height: FiniteNumber.refine((value) => value > 0, { message: 'must be greater than 0' }),
  zIndex: z.number().int(),
  ownerSponsorId: SponsorId,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

export const BriefCard = z.strictObject({ ...briefShape, ...placementShape });
export type BriefCard = z.infer<typeof BriefCard>;

export const PrototypeCard = z.strictObject({
  ...prototypeShape,
  ...placementShape,
  // Live runtime state, not part of any revision: which check run last executed.
  lastCheckRunId: RunId.nullable(),
});
export type PrototypeCard = z.infer<typeof PrototypeCard>;

export const TasksCard = z.strictObject({ ...tasksShape, ...placementShape });
export type TasksCard = z.infer<typeof TasksCard>;

export const Card = z.discriminatedUnion('type', [BriefCard, PrototypeCard, TasksCard]);
export type Card = z.infer<typeof Card>;
