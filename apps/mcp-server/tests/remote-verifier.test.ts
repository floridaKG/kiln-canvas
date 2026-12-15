import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { RemoteTokenVerifier } from "../src/auth/remote.js";
import { TokenError } from "../src/auth/token.js";
import { fromTokenError } from "../src/errors.js";

/**
 * The authority issues opaque secrets and stores only their hash, so the adapter
 * asks it what a token means. These tests pin that contract, including the
 * failure modes that must never authenticate anyone.
 */

interface Stub {
  url: string;
  requests: Array<{ authorization: string | null }>;
  close(): Promise<void>;
}

let stub: Server | undefined;

async function startStub(
  respond: (authorization: string | null) => { status: number; body: unknown } | "hang" | "nonjson",
): Promise<Stub> {
  const requests: Array<{ authorization: string | null }> = [];
  const server = createServer((req, res) => {
    const authorization = req.headers.authorization ?? null;
    requests.push({ authorization });
    const result = respond(authorization);
    if (result === "hang") return; // never answers: exercises the timeout path
    if (result === "nonjson") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("not json");
      return;
    }
    const text = JSON.stringify(result.body);
    res.writeHead(result.status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub = server;
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const scopedToken = {
  tokenId: "tok_live0001",
  sponsorId: "spn_ada1",
  roomId: "room_alpha1",
  scopes: ["room:read", "object:read"],
  issuedAt: "2026-12-15T10:00:00.000Z",
  expiresAt: "2026-12-15T11:00:00.000Z",
};

const NOW = Date.parse("2026-12-15T10:30:00.000Z");

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (!stub) return resolve();
    stub.closeAllConnections();
    stub.close(() => resolve());
  });
  stub = undefined;
});

describe("RemoteTokenVerifier", () => {
  it("turns an active introspection into a scoped token", async () => {
    const s = await startStub(() => ({
      status: 200,
      body: { active: true, token: scopedToken, actor: null, sponsor: null },
    }));
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });

    const token = await verifier.verify("Bearer opaque-secret");
    expect(token).toMatchObject({ sponsorId: "spn_ada1", roomId: "room_alpha1" });
    expect(token.scopes).toEqual(["room:read", "object:read"]);
    expect(s.requests[0]?.authorization).toBe("Bearer opaque-secret");
  });

  it("refuses an inactive token as `inactive`, not as a claim mismatch", async () => {
    const s = await startStub(() => ({ status: 200, body: { active: false, token: null, actor: null, sponsor: null } }));
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });

    await expect(verifier.verify("opaque-secret")).rejects.toMatchObject({ refusal: "inactive" });
  });

  it("refuses a missing token without calling the authority", async () => {
    const s = await startStub(() => ({ status: 200, body: { active: true, token: scopedToken } }));
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });

    await expect(verifier.verify(null)).rejects.toMatchObject({ refusal: "missing" });
    expect(s.requests).toHaveLength(0);
  });

  it("refuses an already-expired row even if the authority calls it active", async () => {
    const s = await startStub(() => ({ status: 200, body: { active: true, token: scopedToken } }));
    const verifier = new RemoteTokenVerifier({
      serverUrl: s.url,
      now: () => Date.parse("2026-12-15T12:00:00.000Z"),
    });

    await expect(verifier.verify("opaque-secret")).rejects.toMatchObject({ refusal: "expired" });
  });

  it("refuses an unreachable authority instead of letting the call through", async () => {
    const verifier = new RemoteTokenVerifier({ serverUrl: "http://127.0.0.1:9", timeoutMs: 500 });
    await expect(verifier.verify("opaque-secret")).rejects.toMatchObject({ refusal: "unavailable" });
  });

  it("refuses a non-JSON introspection body", async () => {
    const s = await startStub(() => "nonjson");
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });
    await expect(verifier.verify("opaque-secret")).rejects.toBeInstanceOf(TokenError);
  });

  it("refuses claims that are not a scoped token", async () => {
    const s = await startStub(() => ({ status: 200, body: { active: true, token: { sponsorId: "nope" } } }));
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });
    await expect(verifier.verify("opaque-secret")).rejects.toMatchObject({ refusal: "invalid-claims" });
  });

  it("maps every refusal onto a structured McpError, never a stack trace", async () => {
    const s = await startStub(() => ({ status: 200, body: { active: false, token: null } }));
    const verifier = new RemoteTokenVerifier({ serverUrl: s.url, now: () => NOW });

    try {
      await verifier.verify("opaque-secret");
      throw new Error("should have refused");
    } catch (error) {
      const failure = fromTokenError(error as TokenError);
      expect(failure.error.code).toBe("unauthorized");
      expect(failure.error.retryable).toBe(false);
      expect(failure.error.message).not.toContain("at ");
    }
  });
});
