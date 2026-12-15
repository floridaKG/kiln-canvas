/**
 * Registry contract: one name surface, exact tool set, no approval capability,
 * and a declared scope on every tool.
 */

import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOOL_NAMES } from "../src/protocol/contract.js";
import { TOOL_SCOPES, buildToolSpecs } from "../src/tools/registry.js";
import { createHandlers } from "../src/tools/handlers.js";
import { createKilnServer } from "../src/server.js";
import { HmacTokenVerifier } from "../src/auth/token.js";
import { HttpRoomClient } from "../src/kiln/client.js";
import { TEST_SECRET } from "./harness.js";

const handlers = createHandlers(new HttpRoomClient({ baseUrl: "http://127.0.0.1:1" }));

describe("tool registry", () => {
  it("exposes exactly the canonical tool names, with no aliases", () => {
    const names = buildToolSpecs(handlers).map((spec) => spec.name);
    expect(names).toEqual([...TOOL_NAMES]);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).not.toMatch(/^kiln_(list|get|create|propose|reply|submit|run)/);
    }
  });

  it("declares no tool that could accept or decline a revision", () => {
    for (const spec of buildToolSpecs(handlers)) {
      // `kiln_pull_accepted` reads what a human accepted; it cannot accept.
      expect(spec.name).not.toMatch(/approve|decline|promote|merge/i);
      expect(spec.name).not.toMatch(/(^|_)accept($|_)/i);
      expect(spec.annotations.readOnlyHint || spec.name !== "kiln_pull_accepted").toBe(true);
      expect(spec.description.toLowerCase()).not.toMatch(/\baccept (the|this) revision\b/);
    }
  });

  it("assigns exactly one enforced scope to every tool", () => {
    for (const spec of buildToolSpecs(handlers)) {
      expect(TOOL_SCOPES[spec.name]).toBe(spec.scope);
      expect(spec.scope).toMatch(/^(room|review|export):(read|write|request)$/);
    }
  });

  it("marks read tools read-only and write tools non-destructive", () => {
    const specs = buildToolSpecs(handlers);
    const readOnly = new Set([
      "read_room",
      "read_object",
      "read_selection",
      "read_outcome",
      "kiln_pull_accepted",
    ]);
    for (const spec of specs) {
      expect(spec.annotations.destructiveHint).toBe(false);
      expect(spec.annotations.readOnlyHint).toBe(readOnly.has(spec.name));
    }
  });
});

describe("tools/list over a real MCP client", () => {
  it("advertises the tool set with JSON schemas and required scopes", async () => {
    const server = createKilnServer({
      client: new HttpRoomClient({ baseUrl: "http://127.0.0.1:1" }),
      verifier: new HmacTokenVerifier({ secret: TEST_SECRET }),
      token: () => null,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "registry-test", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual([...TOOL_NAMES].sort());

      const readObject = listed.tools.find((tool) => tool.name === "read_object");
      expect(readObject?.description).toBeTruthy();
      expect(readObject?.inputSchema.type).toBe("object");
      expect(readObject?.inputSchema.properties).toHaveProperty("objectId");
      expect(readObject?.inputSchema.required).toContain("objectId");
      expect(readObject?._meta?.["kiln/requiredScope"]).toBe("room:read");

      const pull = listed.tools.find((tool) => tool.name === "kiln_pull_accepted");
      expect(pull?._meta?.["kiln/requiredScope"]).toBe("export:read");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("lists tools even with no token, so a client can discover capabilities before authenticating", async () => {
    const server = createKilnServer({
      client: new HttpRoomClient({ baseUrl: "http://127.0.0.1:1" }),
      verifier: new HmacTokenVerifier({ secret: TEST_SECRET }),
      token: () => null,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "registry-test", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(TOOL_NAMES.length);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
