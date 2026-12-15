import {
  ProjectKit,
  type BriefContent,
  type Decision,
  type ObjectId,
  type ProjectKitPrototype,
  type ProjectKitTasks,
  type Revision,
  type RoomSnapshot,
} from '@kiln/protocol';

export type ProjectKitOptions = {
  /** Restrict the kit to these cards; everything else in the room is ignored. */
  readonly objectIds?: readonly ObjectId[];
};

function renderChecklist(items: BriefContent['goals'], emptyLine: string): string {
  if (items.length === 0) return `${emptyLine}\n`;
  return items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.label}`).join('\n') + '\n';
}

function renderBrief(brief: BriefContent): string {
  return [
    `## ${brief.title}`,
    '',
    brief.bodyMarkdown.trim().length === 0 ? '_No brief body._' : brief.bodyMarkdown.trim(),
    '',
    '### Goals',
    '',
    renderChecklist(brief.goals, '_None recorded._'),
    '### Constraints',
    '',
    renderChecklist(brief.constraints, '_None recorded._'),
    '### Open questions',
    '',
    renderChecklist(brief.openQuestions, '_None recorded._'),
  ].join('\n');
}

function renderSpec(
  roomName: string,
  briefs: readonly BriefContent[],
  prototypes: readonly ProjectKitPrototype[],
  tasks: readonly ProjectKitTasks[],
): string {
  const header = [
    `# ${roomName}`,
    '',
    'Exported from Kiln. Each card contributes its accepted revision: the revision a',
    'human approved, or the current revision where nothing has been approved yet.',
    '',
    '## Layout',
    '',
    '- `SPEC.md` — this document, built from the room briefs.',
    '- `prototype/index.html`, `prototype/styles.css`, `prototype/app.js` — the accepted prototype source.',
    '- `tasks.json` — the accepted task rows.',
    '',
  ].join('\n');

  const inventory = [
    '## Accepted work',
    '',
    prototypes.length === 0
      ? '- No accepted prototype.'
      : prototypes
          .map((prototype) => `- prototype \`${prototype.objectId}\` (revision \`${prototype.revisionId}\`)`)
          .join('\n'),
    tasks.length === 0
      ? '- No accepted task list.'
      : tasks.map((entry) => `- tasks \`${entry.objectId}\` (revision \`${entry.revisionId}\`)`).join('\n'),
    '',
  ].join('\n');

  const briefSections = briefs.length === 0 ? '## Brief\n\n_No brief cards._\n' : briefs.map(renderBrief).join('\n');
  return `${header}${inventory}${briefSections}`;
}

/**
 * The revision a card's accepted state is read from: the revision the most recent
 * human `approve` decision named, or the head revision when nothing has been
 * approved yet. An unapproved revision landed after an approval is *not* shipped,
 * and a proposal (an agent's draft) never is.
 */
function acceptedRevisions(snapshot: RoomSnapshot): Map<ObjectId, Revision> {
  const heads = new Map<ObjectId, Revision>();
  for (const revision of snapshot.revisions) {
    const current = heads.get(revision.objectId);
    if (current === undefined || revision.seq > current.seq) heads.set(revision.objectId, revision);
  }

  const approvals = new Map<ObjectId, Decision>();
  for (const decision of snapshot.decisions) {
    if (decision.kind !== 'approve') continue;
    const current = approvals.get(decision.objectId);
    if (current === undefined || decision.createdAt >= current.createdAt) {
      approvals.set(decision.objectId, decision);
    }
  }

  const accepted = new Map<ObjectId, Revision>();
  for (const [objectId, head] of heads) {
    const approval = approvals.get(objectId);
    if (approval === undefined) {
      accepted.set(objectId, head);
      continue;
    }
    const approved = snapshot.revisions.find(
      (revision) => revision.revisionId === approval.revisionId && revision.objectId === objectId,
    );
    accepted.set(objectId, approved ?? head);
  }
  return accepted;
}

/**
 * Pure function over a room snapshot: the Export Kit the user downloads and the
 * `kiln_pull_accepted` tool returns. It reads accepted revision payloads only, so
 * nothing a client keeps private and nothing unapproved can reach the kit.
 */
export function buildProjectKit(snapshot: RoomSnapshot, options: ProjectKitOptions = {}): ProjectKit {
  const only = options.objectIds === undefined ? null : new Set<ObjectId>(options.objectIds);
  const accepted = acceptedRevisions(snapshot);
  const briefs: BriefContent[] = [];
  const prototypes: ProjectKitPrototype[] = [];
  const tasks: ProjectKitTasks[] = [];

  for (const card of snapshot.cards) {
    if (only !== null && !only.has(card.id)) continue;
    const revision = accepted.get(card.id);
    if (revision === undefined) continue;
    const payload = revision.payload;
    switch (payload.type) {
      case 'brief':
        briefs.push(payload);
        break;
      case 'prototype':
        prototypes.push({
          objectId: card.id,
          revisionId: revision.revisionId,
          title: payload.title,
          source: payload.source,
          viewport: payload.viewport,
        });
        break;
      case 'tasks':
        tasks.push({
          objectId: card.id,
          revisionId: revision.revisionId,
          title: payload.title,
          rows: payload.rows,
        });
        break;
    }
  }

  return ProjectKit.parse({
    specMarkdown: renderSpec(snapshot.room.name, briefs, prototypes, tasks),
    prototypes,
    tasks,
  });
}
