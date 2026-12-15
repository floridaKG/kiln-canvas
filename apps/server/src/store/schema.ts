/**
 * Schema for the room authority store. It is applied on every boot and is written
 * entirely with `IF NOT EXISTS`, so opening an existing database is a no-op and a
 * fresh database is created in one step.
 *
 * Timestamps and protocol objects are stored as the ISO text / JSON the protocol
 * schemas emit, so a row round-trips through the same parsers the wire uses.
 */
export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sponsors (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  color         TEXT NOT NULL,
  badge         TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS rooms (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  owner_sponsor_id  TEXT NOT NULL REFERENCES sponsors(id),
  privacy_mode      TEXT NOT NULL,
  settings_json     TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  seq               INTEGER NOT NULL DEFAULT 0,
  state_seq         INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS room_members (
  room_id     TEXT NOT NULL REFERENCES rooms(id),
  sponsor_id  TEXT NOT NULL REFERENCES sponsors(id),
  role        TEXT NOT NULL,
  joined_at   TEXT NOT NULL,
  PRIMARY KEY (room_id, sponsor_id)
) STRICT;

CREATE TABLE IF NOT EXISTS tokens (
  token_hash        TEXT PRIMARY KEY,
  token_id          TEXT NOT NULL UNIQUE,
  sponsor_id        TEXT NOT NULL REFERENCES sponsors(id),
  room_id           TEXT NOT NULL REFERENCES rooms(id),
  scopes_json       TEXT NOT NULL,
  actor_kind        TEXT NOT NULL,
  agent_session_id  TEXT,
  issued_at         TEXT NOT NULL,
  expires_at        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS agent_sessions (
  id           TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL REFERENCES rooms(id),
  sponsor_id   TEXT NOT NULL REFERENCES sponsors(id),
  agent_label  TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  revoked_at   TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS invites (
  code          TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id),
  role          TEXT NOT NULL,
  created_by    TEXT NOT NULL REFERENCES sponsors(id),
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  used_by       TEXT,
  revoked_at    TEXT,
  -- How many redemptions the code is worth (1 is the original single-use link) and
  -- how many it has had. used_at and used_by stay the FIRST redemption.
  max_uses      INTEGER NOT NULL DEFAULT 1,
  uses          INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS cards (
  id                TEXT PRIMARY KEY,
  room_id           TEXT NOT NULL REFERENCES rooms(id),
  owner_sponsor_id  TEXT NOT NULL REFERENCES sponsors(id),
  card_type         TEXT NOT NULL,
  content_json      TEXT NOT NULL,
  x                 REAL NOT NULL,
  y                 REAL NOT NULL,
  width             REAL NOT NULL,
  height            REAL NOT NULL,
  z_index           INTEGER NOT NULL,
  last_check_run_id TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS revisions (
  revision_id        TEXT PRIMARY KEY,
  room_id            TEXT NOT NULL REFERENCES rooms(id),
  object_id          TEXT NOT NULL REFERENCES cards(id),
  parent_revision_id TEXT,
  seq                INTEGER NOT NULL,
  author_json        TEXT NOT NULL,
  payload_json       TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  UNIQUE (object_id, seq)
) STRICT;

CREATE TABLE IF NOT EXISTS edges (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id),
  relation    TEXT NOT NULL,
  from_json   TEXT NOT NULL,
  to_json     TEXT NOT NULL,
  rationale   TEXT,
  created_at  TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS proposals (
  id                TEXT PRIMARY KEY,
  room_id           TEXT NOT NULL REFERENCES rooms(id),
  object_id         TEXT NOT NULL REFERENCES cards(id),
  base_revision_id  TEXT NOT NULL,
  payload_json      TEXT NOT NULL,
  author_json       TEXT NOT NULL,
  origin_json       TEXT NOT NULL,
  status            TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
) STRICT;

-- One row per re-base: an append-only record of what a proposal was, what it became and
-- the run that measured it, so replay can reconstruct a proposal as it stood at a seq.
CREATE TABLE IF NOT EXISTS proposal_rebases (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id),
  proposal_id   TEXT NOT NULL REFERENCES proposals(id),
  object_id     TEXT NOT NULL REFERENCES cards(id),
  from_base_id  TEXT NOT NULL,
  -- Both sides of the rewrite: the draft as it stood and the draft as it became. A
  -- row that kept only the result could not tell replay what the draft was before.
  from_payload_json TEXT NOT NULL,
  to_base_id    TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  run_id        TEXT REFERENCES check_runs(id),
  -- The room sequence the re-base was broadcast at, stamped right after the publish:
  -- it is what makes replay exact instead of millisecond-approximate.
  seq           INTEGER,
  created_at    TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS comments (
  id                 TEXT PRIMARY KEY,
  room_id            TEXT NOT NULL REFERENCES rooms(id),
  anchor_json        TEXT NOT NULL,
  author_json        TEXT NOT NULL,
  body               TEXT NOT NULL,
  parent_comment_id  TEXT,
  resolved           INTEGER NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS reviews (
  id                   TEXT PRIMARY KEY,
  room_id              TEXT NOT NULL REFERENCES rooms(id),
  object_id            TEXT NOT NULL REFERENCES cards(id),
  revision_id          TEXT NOT NULL,
  requested_by_json    TEXT NOT NULL,
  reviewer_sponsor_id  TEXT NOT NULL,
  verdict              TEXT NOT NULL,
  findings_json        TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  decided_at           TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS decisions (
  id                TEXT PRIMARY KEY,
  room_id           TEXT NOT NULL REFERENCES rooms(id),
  object_id         TEXT NOT NULL REFERENCES cards(id),
  revision_id       TEXT NOT NULL,
  base_revision_id  TEXT NOT NULL,
  kind              TEXT NOT NULL,
  decided_by_json   TEXT NOT NULL,
  rationale         TEXT NOT NULL,
  created_at        TEXT NOT NULL
) STRICT;

-- Who may decide one card's proposals besides its owner. Append-only: the newest row
-- wins, a null sponsor clears the delegation, and nothing is ever rewritten, so the
-- log shows every hand-over with who made it and when.
CREATE TABLE IF NOT EXISTS card_delegates (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id),
  object_id   TEXT NOT NULL REFERENCES cards(id),
  sponsor_id  TEXT,
  set_by_json TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS merges (
  id                    TEXT PRIMARY KEY,
  room_id               TEXT NOT NULL REFERENCES rooms(id),
  source_branch_id      TEXT,
  source_object_id      TEXT NOT NULL REFERENCES cards(id),
  source_revision_id    TEXT NOT NULL,
  target_object_id      TEXT NOT NULL REFERENCES cards(id),
  target_revision_id    TEXT NOT NULL,
  parts_json            TEXT NOT NULL,
  candidate_revision_id TEXT,
  merge_branch_id       TEXT,
  attempt_revision_id   TEXT,
  conflict              TEXT NOT NULL,
  status                TEXT NOT NULL,
  requested_by_json     TEXT NOT NULL,
  accepted_by_json      TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS branches (
  id                  TEXT PRIMARY KEY,
  room_id             TEXT NOT NULL REFERENCES rooms(id),
  object_id           TEXT NOT NULL REFERENCES cards(id),
  name                TEXT NOT NULL,
  parent_revision_id  TEXT NOT NULL,
  head_revision_id    TEXT NOT NULL,
  created_by_json     TEXT NOT NULL,
  created_at          TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS check_suites (
  id           TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL REFERENCES rooms(id),
  object_id    TEXT NOT NULL REFERENCES cards(id),
  name         TEXT NOT NULL,
  checks_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS check_runs (
  id            TEXT PRIMARY KEY,
  suite_id      TEXT NOT NULL REFERENCES check_suites(id),
  room_id       TEXT NOT NULL REFERENCES rooms(id),
  object_id     TEXT NOT NULL REFERENCES cards(id),
  revision_id   TEXT NOT NULL,
  status        TEXT NOT NULL,
  results_json  TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  finished_at   TEXT
) STRICT;

-- The shots a browser evaluation took, keyed by the run that took them and indexed by
-- the revision a client asks about, so the canvas can show what a revision looked like.
CREATE TABLE IF NOT EXISTS check_screenshots (
  run_id        TEXT NOT NULL REFERENCES check_runs(id),
  room_id       TEXT NOT NULL REFERENCES rooms(id),
  object_id     TEXT NOT NULL REFERENCES cards(id),
  revision_id   TEXT NOT NULL,
  viewport      TEXT NOT NULL,
  content_type  TEXT NOT NULL,
  byte_size     INTEGER NOT NULL,
  bytes         BLOB NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (run_id, viewport)
) STRICT;

CREATE TABLE IF NOT EXISTS loops (
  id                TEXT PRIMARY KEY,
  room_id           TEXT NOT NULL REFERENCES rooms(id),
  object_id         TEXT NOT NULL REFERENCES cards(id),
  suite_id          TEXT NOT NULL REFERENCES check_suites(id),
  metric_name       TEXT NOT NULL,
  direction         TEXT NOT NULL,
  iteration_budget  INTEGER NOT NULL,
  iterations_used   INTEGER NOT NULL,
  status            TEXT NOT NULL,
  best_score        REAL,
  best_variant_id   TEXT,
  created_at        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS variants (
  id                 TEXT PRIMARY KEY,
  loop_id            TEXT NOT NULL REFERENCES loops(id),
  branch_id          TEXT NOT NULL REFERENCES branches(id),
  label              TEXT NOT NULL,
  params_json        TEXT NOT NULL,
  revision_id        TEXT NOT NULL,
  parent_variant_id  TEXT,
  rationale          TEXT,
  created_at         TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS variant_sources (
  variant_id   TEXT PRIMARY KEY REFERENCES variants(id),
  source_json  TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS trials (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id),
  loop_id       TEXT NOT NULL REFERENCES loops(id),
  variant_id    TEXT NOT NULL REFERENCES variants(id),
  run_id        TEXT REFERENCES check_runs(id),
  score         REAL NOT NULL,
  score_delta   REAL NOT NULL,
  outcome_json  TEXT NOT NULL,
  measured_at   TEXT NOT NULL
) STRICT;

/*
 * One row per broadcast event, with the object it was about. read_room with a
 * since sequence needs the mapping from room sequence to card, and the sequence
 * itself is assigned by the hub, so the index is written where the sequence is:
 * in RoomHub.publish. An event with no single object stores NULL and makes no
 * card look changed.
 */
CREATE TABLE IF NOT EXISTS room_events (
  room_id    TEXT NOT NULL REFERENCES rooms(id),
  seq        INTEGER NOT NULL,
  object_id  TEXT,
  type       TEXT NOT NULL,
  created_at TEXT,
  PRIMARY KEY (room_id, seq)
) STRICT;

-- The endpoint a room generates against. One row per room, so a deployment can host
-- rooms that talk to different vendors and a room can move vendors without a restart.
-- The live state a prototype's controls write: one row per (room, card-namespaced key).
CREATE TABLE IF NOT EXISTS room_state (
  room_id      TEXT NOT NULL REFERENCES rooms(id),
  key          TEXT NOT NULL,
  value_json   TEXT NOT NULL,
  updated_by_json TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  state_seq    INTEGER NOT NULL,
  PRIMARY KEY (room_id, key)
) STRICT;

CREATE TABLE IF NOT EXISTS room_providers (
  room_id     TEXT PRIMARY KEY REFERENCES rooms(id),
  base_url    TEXT NOT NULL,
  model       TEXT NOT NULL,
  api_key     TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL REFERENCES sponsors(id)
) STRICT;

CREATE INDEX IF NOT EXISTS branches_by_room ON branches(room_id);
CREATE INDEX IF NOT EXISTS check_suites_by_room ON check_suites(room_id);
CREATE INDEX IF NOT EXISTS check_runs_by_room ON check_runs(room_id);
CREATE INDEX IF NOT EXISTS check_screenshots_by_revision ON check_screenshots(room_id, object_id, revision_id, viewport, created_at);
CREATE INDEX IF NOT EXISTS loops_by_room ON loops(room_id);
CREATE INDEX IF NOT EXISTS variants_by_loop ON variants(loop_id);
CREATE INDEX IF NOT EXISTS trials_by_room ON trials(room_id);
CREATE INDEX IF NOT EXISTS agent_sessions_by_room ON agent_sessions(room_id);
CREATE INDEX IF NOT EXISTS invites_by_room ON invites(room_id);
CREATE INDEX IF NOT EXISTS cards_by_room ON cards(room_id);
CREATE INDEX IF NOT EXISTS revisions_by_room ON revisions(room_id);
CREATE INDEX IF NOT EXISTS revisions_by_object ON revisions(object_id, seq);
CREATE INDEX IF NOT EXISTS proposals_by_room ON proposals(room_id);
CREATE INDEX IF NOT EXISTS proposal_rebases_by_proposal ON proposal_rebases(proposal_id, created_at);
CREATE INDEX IF NOT EXISTS comments_by_room ON comments(room_id);
CREATE INDEX IF NOT EXISTS edges_by_room ON edges(room_id);
CREATE INDEX IF NOT EXISTS decisions_by_room ON decisions(room_id);
CREATE INDEX IF NOT EXISTS reviews_by_room ON reviews(room_id);
CREATE INDEX IF NOT EXISTS merges_by_room ON merges(room_id);
`;

/**
 * Columns added after a table first shipped. `CREATE TABLE IF NOT EXISTS` leaves an
 * existing database untouched, so a live room would otherwise keep the old shape;
 * each entry is applied only when `PRAGMA table_info` says the column is missing,
 * which keeps opening a database idempotent.
 *
 * `variants.parent_variant_id` carries no foreign key on purpose: the parent is a
 * self-reference validated by the loop surface, and a self-referencing FK makes the
 * additive migration path harder to reason about for no extra guarantee.
 */
export const COLUMN_MIGRATIONS: readonly {
  readonly table: string;
  readonly column: string;
  readonly definition: string;
}[] = [
  { table: 'variants', column: 'parent_variant_id', definition: 'TEXT' },
  { table: 'variants', column: 'rationale', definition: 'TEXT' },
  { table: 'trials', column: 'score_delta', definition: 'REAL NOT NULL DEFAULT 0' },
  { table: 'loops', column: 'best_score', definition: 'REAL' },
  { table: 'loops', column: 'best_variant_id', definition: 'TEXT' },
  { table: 'merges', column: 'merge_branch_id', definition: 'TEXT' },
  { table: 'merges', column: 'attempt_revision_id', definition: 'TEXT' },
  { table: 'agent_sessions', column: 'revoked_at', definition: 'TEXT' },
  { table: 'invites', column: 'revoked_at', definition: 'TEXT' },
  // A bounded number of redemptions instead of one. A row written before these
  // columns exist has `used_at` set but `uses` 0, so the effective count is
  // `max(uses, used_at IS NOT NULL)`: read `effectiveInviteUses`, never `uses` alone.
  { table: 'invites', column: 'max_uses', definition: 'INTEGER NOT NULL DEFAULT 1' },
  { table: 'invites', column: 'uses', definition: 'INTEGER NOT NULL DEFAULT 0' },
  // Added for replay: the boundary sequence needs a moment to scope the audit
  // collections to. Rows written before this column exists read as null, and replay
  // falls back to the room's own creation time.
  { table: 'room_events', column: 'created_at', definition: 'TEXT' },
  { table: 'proposal_rebases', column: 'seq', definition: 'INTEGER' },
  { table: 'rooms', column: 'state_seq', definition: 'INTEGER NOT NULL DEFAULT 0' },
  // Where an imported or generated revision came from. Authored revisions read as
  // null, which is what every row written before this column means.
  { table: 'revisions', column: 'source_json', definition: 'TEXT' },
  // The one card a share token is bound to. Null on every session token, which is
  // what every row written before this column means.
  { table: 'tokens', column: 'share_object_id', definition: 'TEXT' },
  // A task proposal's row scope: which row, which fields. Null on a whole-card
  // proposal, which is what every row written before this column means.
  { table: 'proposals', column: 'row_scope_json', definition: 'TEXT' },
  // How a decision came to exist. Null on rows written before the field existed, which
  // the kit's changelog reports as "no origin" rather than guessing one.
  { table: 'decisions', column: 'origin', definition: 'TEXT' },
];
