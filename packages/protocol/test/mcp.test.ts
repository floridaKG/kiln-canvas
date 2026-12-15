import { describe, expect, it } from 'vitest';
import {
  MCP_TOOL_CONTRACTS,
  MCP_TOOL_NAMES,
  McpError,
  PlaceCardBesideInput,
  ProposeRevisionInput,
  ReadOutcomeOutput,
} from '../src/index.js';
import {
  OBJ_PROTO,
  REV_2,
  REV_3,
  ROOM,
  SPN_MAYA,
  alexAgent,
  alexSponsor,
  briefCard,
  keptTrial,
  loop,
  prototypeContent,
  room,
  variant,
} from './fixtures.js';

describe('mcp tool contracts', () => {
  it('registers a contract for every declared tool name', () => {
    expect(Object.keys(MCP_TOOL_CONTRACTS).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it('parses a read_room call and its success envelope', () => {
    const input = MCP_TOOL_CONTRACTS.read_room.input.parse({ roomId: ROOM });
    expect(input.roomId).toBe(ROOM);

    const result = MCP_TOOL_CONTRACTS.read_room.result.parse({
      ok: true,
      output: { room, cards: [briefCard], sponsors: [alexSponsor], stale: [] },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a propose_revision call that tries to claim authorship', () => {
    expect(
      ProposeRevisionInput.safeParse({
        objectId: OBJ_PROTO,
        baseRevisionId: REV_2,
        payload: prototypeContent,
        author: alexAgent,
      }).success,
    ).toBe(false);
  });

  it('rejects a place_card_beside call that tries to choose the owner', () => {
    expect(
      PlaceCardBesideInput.safeParse({
        roomId: ROOM,
        besideObjectId: OBJ_PROTO,
        type: 'prototype',
        offset: { x: 24, y: 0 },
        ownerSponsorId: SPN_MAYA,
      }).success,
    ).toBe(false);
  });

  it('returns a structured out-of-scope error envelope', () => {
    const result = MCP_TOOL_CONTRACTS.propose_revision.result.parse({
      ok: false,
      error: {
        code: 'out-of-scope',
        message: 'token lacks revision:propose',
        retryable: false,
        requiredScope: 'revision:propose',
        conflict: null,
      },
    });
    expect(result.ok).toBe(false);
  });

  it('carries the 409 conflict body on a stale call', () => {
    const parsed = McpError.parse({
      code: 'stale',
      message: 'the base revision is no longer current',
      retryable: true,
      requiredScope: null,
      conflict: {
        type: 'conflict',
        status: 409,
        code: 'stale-base-revision',
        objectId: OBJ_PROTO,
        baseRevisionId: REV_2,
        currentRevisionId: REV_3,
        message: 're-read the card and propose again',
      },
    });
    expect(parsed.conflict?.status).toBe(409);
  });

  it('parses a read_outcome output that ties a kept variant to its revision', () => {
    const parsed = ReadOutcomeOutput.parse({
      loop,
      variants: [variant],
      trials: [keptTrial],
      keptRevisionIds: [REV_3],
    });
    expect(parsed.keptRevisionIds).toEqual([REV_3]);
  });

  it('rejects an error envelope with a code outside the vocabulary', () => {
    expect(
      McpError.safeParse({
        code: 'rate-limited',
        message: 'slow down',
        retryable: true,
        requiredScope: null,
        conflict: null,
      }).success,
    ).toBe(false);
  });
});
