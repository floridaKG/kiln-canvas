import { describe, expect, it } from 'vitest';
import {
  type PrivateDraftPayload,
  SharedRevisionPayload,
  WsServerEvent,
  toSharedPayload,
} from '../src/index.js';
import { NOW, REV_2, prototypeContent, revision2 } from './fixtures.js';

const privateDraft: PrivateDraftPayload = {
  content: prototypeContent,
  privateNotes: 'internal: pricing copy is not agreed yet',
  localContext: { '/home/alex/notes.md': 'draft positioning' },
};

describe('privacy boundary', () => {
  it('rejects a private payload riding inside a shared event envelope', () => {
    expect(
      WsServerEvent.safeParse({
        type: 'server.revisionLanded',
        seq: 4,
        revision: { ...revision2, payload: privateDraft },
      }).success,
    ).toBe(false);
  });

  it('rejects shared content carrying a private field', () => {
    expect(
      SharedRevisionPayload.safeParse({ ...prototypeContent, privateNotes: 'internal' }).success,
    ).toBe(false);
  });

  it('promotes a draft through the allowlist and drops private fields', () => {
    const shared = toSharedPayload(privateDraft);
    expect(shared).toEqual(prototypeContent);
    expect(Object.keys(shared).sort()).toEqual(['checkBar', 'source', 'title', 'type', 'viewport']);
  });

  it('parses a shared revision payload inside a landed revision', () => {
    const landed = WsServerEvent.parse({
      type: 'server.revisionLanded',
      seq: 5,
      revision: { ...revision2, payload: toSharedPayload(privateDraft), createdAt: NOW },
    });
    expect(landed.type).toBe('server.revisionLanded');
    expect(landed.seq ?? landed.seq).toBe(5);
    expect(REV_2).toBe(revision2.revisionId);
  });

  it('cannot be typed as shared content', () => {
    // @ts-expect-error a private draft is not shared revision content
    const leaked: SharedRevisionPayload = privateDraft;
    expect(leaked).toBe(privateDraft);
  });
});
