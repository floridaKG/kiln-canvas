import { describe, expect, it } from "vitest";
import { HmacTokenVerifier, extractBearerToken, tokenFromEnv } from "../src/auth/token.js";
import { mintDevToken } from "../src/auth/dev-token.js";
import { KilnMcpError } from "../src/errors.js";

const SECRET = "unit-test-secret";

function verifierAt(now: number): HmacTokenVerifier {
  return new HmacTokenVerifier({ secret: SECRET, now: () => now });
}

async function expectKilnError(promise: Promise<unknown>, code: string, reason?: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(KilnMcpError);
  await promise.catch((error: KilnMcpError) => {
    expect(error.code).toBe(code);
    if (reason) expect(error.details?.["reason"]).toBe(reason);
  });
}

describe("HmacTokenVerifier", () => {
  it("returns sponsor-bound claims for a valid token", async () => {
    const token = mintDevToken({
      sponsorId: "sponsor-ada",
      roomId: "room-alpha",
      scopes: ["room:read", "room:write"],
      secret: SECRET,
      ttlSeconds: 600,
      now: 1_000,
    });

    const claims = await verifierAt(1_100).verify(token);
    expect(claims.sponsorId).toBe("sponsor-ada");
    expect(claims.roomId).toBe("room-alpha");
    expect(claims.scopes).toEqual(["room:read", "room:write"]);
    expect(claims.expiresAt).toBe(1_600);
    expect(claims.tokenId).toMatch(/^tok_/);
  });

  it("rejects a missing token as unauthorized/missing_token", async () => {
    await expectKilnError(verifierAt(0).verify(undefined), "unauthorized", "missing_token");
    await expectKilnError(verifierAt(0).verify(""), "unauthorized", "missing_token");
    await expectKilnError(verifierAt(0).verify("   "), "unauthorized", "missing_token");
  });

  it("rejects a token that is not a kiln v1 token", async () => {
    await expectKilnError(verifierAt(0).verify("not-a-token"), "unauthorized", "malformed_token");
    await expectKilnError(verifierAt(0).verify("kiln_v2.aaa.bbb"), "unauthorized", "malformed_token");
    await expectKilnError(verifierAt(0).verify("kiln_v1.aaa"), "unauthorized", "malformed_token");
  });

  it("rejects a token signed with a different secret", async () => {
    const token = mintDevToken({
      sponsorId: "sponsor-ada",
      roomId: "room-alpha",
      scopes: ["room:read"],
      secret: "other-secret",
      ttlSeconds: 600,
      now: 1_000,
    });
    await expectKilnError(verifierAt(1_100).verify(token), "unauthorized", "bad_signature");
  });

  it("rejects a token whose payload was edited after signing", async () => {
    const token = mintDevToken({
      sponsorId: "sponsor-ada",
      roomId: "room-alpha",
      scopes: ["room:read"],
      secret: SECRET,
      ttlSeconds: 600,
      now: 1_000,
    });
    const [prefix, , signature] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: "sponsor-evil", room: "room-beta", scope: ["room:read"], iat: 1_000, exp: 9_999_999 }),
      "utf8",
    ).toString("base64url");
    const forged = `${prefix}.${forgedPayload}.${signature}`;
    await expectKilnError(verifierAt(1_100).verify(forged), "unauthorized", "bad_signature");
  });

  it("rejects an expired token and reports the reason", async () => {
    const token = mintDevToken({
      sponsorId: "sponsor-ada",
      roomId: "room-alpha",
      scopes: ["room:read"],
      secret: SECRET,
      ttlSeconds: -1,
      now: 1_000,
    });
    await expectKilnError(verifierAt(1_100).verify(token), "unauthorized", "expired");
  });

  it("rejects a signed token that omits its room binding", async () => {
    const { createHmac } = await import("node:crypto");
    const payload = Buffer.from(JSON.stringify({ sub: "sponsor-ada", exp: 9_999_999 }), "utf8").toString("base64url");
    const signature = createHmac("sha256", SECRET).update(`kiln_v1.${payload}`).digest("base64url");
    await expectKilnError(verifierAt(1_000).verify(`kiln_v1.${payload}.${signature}`), "unauthorized", "missing_claim");
  });

  it("drops scopes this build cannot enforce instead of granting them", async () => {
    const { createHmac } = await import("node:crypto");
    const payload = Buffer.from(
      JSON.stringify({
        sub: "sponsor-ada",
        room: "room-alpha",
        scope: ["room:read", "admin:everything", "review:approve"],
        exp: 9_999_999,
      }),
      "utf8",
    ).toString("base64url");
    const signature = createHmac("sha256", SECRET).update(`kiln_v1.${payload}`).digest("base64url");

    const claims = await verifierAt(1_000).verify(`kiln_v1.${payload}.${signature}`);
    expect(claims.scopes).toEqual(["room:read"]);
  });
});

describe("bearer extraction", () => {
  it("accepts the Bearer scheme in any casing, or a bare token", () => {
    expect(extractBearerToken("Bearer abc")).toBe("abc");
    expect(extractBearerToken("bearer abc")).toBe("abc");
    expect(extractBearerToken("BEARER  abc ")).toBe("abc");
    expect(extractBearerToken("abc")).toBe("abc");
    expect(extractBearerToken("")).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
  });

  it("reads the token from the environment, preferring KILN_MCP_TOKEN", () => {
    expect(tokenFromEnv({ KILN_MCP_TOKEN: "Bearer env-token" })).toBe("env-token");
    expect(tokenFromEnv({ KILN_MCP_AUTHORIZATION: "Bearer header-token" })).toBe("header-token");
    expect(tokenFromEnv({})).toBeNull();
  });
});
