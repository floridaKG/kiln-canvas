import { IsoDateTime } from '@kiln/protocol';

/**
 * One clock for the whole server. Every server-authoritative timestamp is read
 * here so a client can never supply `createdAt`/`updatedAt`/`decidedAt`.
 */
export function now(): IsoDateTime {
  return IsoDateTime.parse(new Date().toISOString());
}

export function afterSeconds(from: IsoDateTime, seconds: number): IsoDateTime {
  return IsoDateTime.parse(new Date(Date.parse(from) + seconds * 1000).toISOString());
}
