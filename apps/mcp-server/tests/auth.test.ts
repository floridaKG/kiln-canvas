import { describe, expect, it } from "vitest";
import { mintDevToken } from "../src/auth/dev-token.js";
import { HmacTokenVerifier, TokenError, extractBearerToken, tokenFromEnv } from "../src/auth/token.js";
import { createRig, TEST_SECRET, call } from "./harness.js";
import { ROOM_A } from "../src/testing/fixture-room-server.js";

const verifier = () => new HmacTokenVerifier({ secret: TEST_SECRET });

describe("token verification", () => {
  it("accepts a well-formed sponsor token and returns scoped claims", async () => {
    const token = mintDevToken({
      sponsorId: "spn_ada1",
      roomId: "room_alpha1",
      scopes: ["room:read", "object:read"],
      secret: TEST_SECRET,
      tokenId: "tok_abc123",
    });
    const claims = await verifier().verify(token);
    expect(claims.sponsorId).toBe("spn_ada1");
    expect(claims.roomId).toBe("room_alpha1");
    expect(claims.scopes).toEqual(["room:read", "object:read"]);
    expect(claims.tokenId).toBe("tok_abc123");
  });

  it("refuses a missing token", async () => {
    await expect(verifier().verify(null)).rejects.toMatchObject({ refusal: "missing" });
  });

  it("refuses a malformed token", async () => {
    await expect(verifier().verify("not-a-kiln-token")).rejects.toMatchObject({ refusal: "malformed" });
  });

  it("refuses a token whose signature does not verify", async () => {
    const token = mintDevToken({
      sponsorId: "spn_ada1",
      roomId: "room_alpha1",
      scopes: ["room:read"],
      secret: "some-other-secret",
    });
    await expect(verifier().verify(token)).rejects.toMatchObject({ refusal: "bad-signature" });
  });

  it("refuses an expired token", async () => {
    const token = mintDevToken({
      sponsorId: "spn_ada1",
      roomId: "room_alpha1",
      scopes: ["room:read"],
      secret: TEST_SECRET,
      ttlSeconds: -60,
    });
    await expect(verifier().verify(token)).rejects.toMatchObject({ refusal: "expired" });
  });

  it("drops scopes this build cannot enforce instead of granting them", async () => {
    const token = mintDevToken({
      sponsorId: "spn_ada1",
      roomId: "room_alpha1",
      // A future issuer may add scopes; an unknown string must never become a grant.
      scopes: ["room:read", "room:admin" as never],
      secret: TEST_SECRET,
    });
    const claims = await verifier().verify(token);
    expect(claims.scopes).toEqual(["room:read"]);
  });

  it("refuses claims that are not branded protocol ids", async () => {
    const token = mintDevToken({
      sponsorId: "sponsor-ada",
      roomId: "room-alpha",
      scopes: ["room:read"],
      secret: TEST_SECRET,
    });
    await expect(verifier().verify(token)).rejects.toBeInstanceOf(TokenError);
  });

  it("reads the token from the environment, never from argv", () => {
    expect(tokenFromEnv({ KILN_MCP_TOKEN: "kiln_v1.a.b" })).toBe("kiln_v1.a.b");
    expect(tokenFromEnv({ KILN_MCP_AUTHORIZATION: "Bearer kiln_v1.c.d" })).toBe("kiln_v1.c.d");
    expect(tokenFromEnv({})).toBeNull();
    expect(extractBearerToken("bearer abc")).toBe("abc");
  });
});

describe("sponsor binding end to end", () => {
  it("serves the token's room and confines every request to it", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      expect(result.isError).toBe(false);
      expect(result.envelope.ok).toBe(true);
      // The compact index names the token's room, never one the caller asked for,
      // and the sponsors in it are the room's, taken from the server.
      expect(result.envelope.output?.["roomId"]).toBe(ROOM_A);
      expect(result.envelope.output?.["mode"]).toBe("compact");
      expect(rig.roomServer.requests.every((request) => request.roomId === ROOM_A)).toBe(true);
    } finally {
      await rig.close();
    }
  });
});
