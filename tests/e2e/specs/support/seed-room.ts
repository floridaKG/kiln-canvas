/**
 * Seeds the room `apps/web` pins, through the room authority's own store.
 *
 * `apps/web` hardcodes `ROOM_ID = room_kiln01` (it has no `VITE_ROOM_ID` yet), and
 * `POST /rooms` always generates a fresh id. So the browser proof cannot be
 * pointed at an API-created room: the socket would be opened for a different room
 * than the one the store subscribes to.
 *
 * This script closes that gap the honest way — it opens the same SQLite database
 * the authority uses, and inserts the room, its owner, a membership, a human
 * token and a Brief card using `apps/server`'s own `Repository` and the protocol
 * schemas. No SQL strings, no hand-written rows: if the server's shape changes,
 * this fails loudly instead of drifting.
 *
 * It writes `.tmp/ws-url.txt` (the real `ws://…/rooms/:id/ws?token=…` URL) so the
 * web server can be started with `VITE_ROOM_WS_URL=$(cat .tmp/ws-url.txt)`.
 *
 *   node specs/support/seed-room.ts [databasePath]
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashTokenSecret } from "../../../../apps/server/src/auth.ts";
import { Repository } from "../../../../apps/server/src/store/repository.ts";

// `tests/e2e` is deliberately outside the pnpm workspace, so `@kiln/protocol` is
// not linked here; import the built package directly. (`apps/server` still
// imports it by name, which is the resolution that matters for the authority.)
const protocol = await import(new URL("../../../../packages/protocol/dist/index.js", import.meta.url).href);
const {
  BriefContent,
  Card,
  ObjectId,
  Room,
  RoomId,
  RoomMembership,
  Revision,
  ScopedToken,
  Sponsor,
  SponsorId,
  TokenId,
  RevisionId,
} = protocol as typeof import("../../../../packages/protocol/dist/index.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E_ROOT = join(HERE, "..", "..");
const TMP = join(E2E_ROOT, ".tmp");
const ROOM_ID = RoomId.parse("room_kiln01");
const databasePath = process.argv[2] ?? join(TMP, "kiln-e2e.sqlite");

mkdirSync(TMP, { recursive: true });

const repository = new Repository(databasePath);
const createdAt = new Date().toISOString();
const sponsorId = SponsorId.parse("spn_kiln0001");
const tokenId = TokenId.parse("tok_kiln0001");
const briefId = ObjectId.parse("obj_kilnbrief1");
const revisionId = RevisionId.parse("rev_kilnbrief1");
const secret = `kiln_e2e_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

const sponsor = Sponsor.parse({
  id: sponsorId,
  displayName: "Ada Lovelace",
  color: "#3b82f6",
  badge: "ada-1",
});

const room = Room.parse({
  id: ROOM_ID,
  name: "Kiln W1",
  ownerSponsorId: sponsorId,
  memberSponsorIds: [sponsorId],
  privacyMode: "shared",
  settings: { gridSize: 16, snapToGrid: true, maxCards: 50 },
  createdAt,
});

const membership = RoomMembership.parse({
  roomId: ROOM_ID,
  sponsorId,
  role: "owner",
  joinedAt: createdAt,
});

const scopes = [
  "room:read",
  "object:read",
  "object:write",
  "revision:propose",
  "review:request",
  "revision:approve",
  "revision:decline",
  "revision:restore",
  "merge:approve",
] as const;

const scopedToken = ScopedToken.parse({
  tokenId,
  sponsorId,
  roomId: ROOM_ID,
  scopes: [...scopes],
  issuedAt: createdAt,
  expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
});

const briefContent = BriefContent.parse({
  type: "brief",
  title: "W1 brief",
  bodyMarkdown: "Two browsers, one canvas. Nothing may be lost on refresh.",
  goals: [{ id: "itm_goal0001", label: "Sync two browsers", done: false }],
  constraints: [],
  openQuestions: [],
});

const card = Card.parse({
  ...briefContent,
  id: briefId,
  roomId: ROOM_ID,
  x: 40,
  y: 40,
  width: 360,
  height: 240,
  zIndex: 1,
  ownerSponsorId: sponsorId,
  createdAt,
  updatedAt: createdAt,
});

const revision = Revision.parse({
  revisionId,
  objectId: briefId,
  seq: 1,
  parentRevisionId: null,
  payload: briefContent,
  author: { kind: "human", sponsorId },
  createdAt,
});

repository.transaction(() => {
  repository.insertSponsor(sponsor);
  repository.insertRoom(room);
  repository.insertMember(membership);
  repository.insertToken(hashTokenSecret(secret), {
    token: scopedToken,
    actor: { kind: "human", sponsorId },
  });
  repository.insertCard(card);
  repository.insertRevision(revision, ROOM_ID);
});

const roomPort = process.env["KILN_ROOM_PORT"] ?? "8890";
writeFileSync(join(TMP, "ws-url.txt"), `ws://127.0.0.1:${roomPort}/rooms/${ROOM_ID}/ws?token=${secret}`, "utf8");
writeFileSync(
  join(TMP, "room.json"),
  JSON.stringify({ roomId: ROOM_ID, token: secret, briefId, revisionId, databasePath }, null, 2),
  "utf8",
);

process.stdout.write(
  `seeded ${ROOM_ID} in ${databasePath}\n  owner ${sponsorId} · brief ${briefId} (${revisionId})\n  ws url written to .tmp/ws-url.txt\n`,
);
repository.close();
