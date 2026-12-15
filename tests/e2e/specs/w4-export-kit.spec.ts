import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, createRoom, issueAgentToken, mcpCallTool } from "./support/kiln.js";

/**
 * W4 / L14c — the exported kit carries a test that runs.
 *
 * The promise: "pull accepted specs + working code straight into your repo" ends
 * with something the engineer's CI can execute on the first pull. This suite
 * pulls the kit through `kiln_pull_accepted` on the mounted MCP surface, writes it
 * to a temp directory exactly as a download would, and then runs the *generated*
 * spec in real Chromium against the exported prototype — twice: once as pulled,
 * and once with the exported copy deliberately broken, where it must fail.
 *
 * It also pins the two properties that make a kit diffable and safe to share: two
 * pulls of one accepted revision are byte-identical, and nothing private rides
 * along in the new files.
 */

const PROTOTYPE_SOURCE = {
  html: [
    '<main id="app">',
    '  <h1 id="hero">Welcome to Kiln</h1>',
    '  <p class="lead">Pull the accepted spec, not a screenshot of it.</p>',
    '  <button type="button">Start the build</button>',
    "</main>",
  ].join("\n"),
  css: [
    "body { margin: 0; font-family: system-ui, sans-serif; background: #ffffff; }",
    "#hero { color: #111111; background-color: #ffffff; margin: 0; }",
    ".lead { color: #333333; }",
  ].join("\n"),
  js: 'document.body.dataset.ready = "1";',
};

/**
 * Six assertions the accepted source satisfies and one it does not. The failing
 * one exists to prove the kit only generates tests for checks that actually pass:
 * a check that never held is never shipped as a green test.
 */
const CHECK_BAR = [
  { kind: "console-error", checkId: "chk_kit00001", label: "Loads without a console error", maxErrors: 0 },
  {
    kind: "overflow",
    checkId: "chk_kit00002",
    label: "Nothing overflows a 390px phone",
    viewportWidth: 390,
    maxHorizontalOverflowPx: 0,
  },
  {
    kind: "contrast",
    checkId: "chk_kit00003",
    label: "The hero heading clears 4.5:1 contrast",
    selector: "#hero",
    minRatio: 4.5,
  },
  { kind: "a11y", checkId: "chk_kit00004", label: "Every control carries a name", selector: "#app", maxViolations: 0 },
  {
    kind: "dom-assertion",
    checkId: "chk_kit00005",
    label: "The hero greets the reader",
    selector: "#hero",
    assertion: "text-equals",
    expected: "Welcome to Kiln",
  },
  {
    kind: "dom-assertion",
    checkId: "chk_kit00006",
    label: "No stray banner ships",
    selector: ".banner",
    assertion: "not-exists",
  },
  {
    kind: "dom-assertion",
    checkId: "chk_kit00007",
    label: "A check the source never satisfied",
    selector: "#hero",
    assertion: "text-equals",
    expected: "This copy does not exist",
  },
];

const PASSING_LABELS = CHECK_BAR.slice(0, 6).map((check) => check.label);
const FAILING_LABEL = CHECK_BAR[6]?.label ?? "";

interface KitFile {
  path: string;
  content: string;
}

interface ProjectKit {
  specMarkdown: string;
  prototypes: Array<{ objectId: string; revisionId: string; title: string; source: typeof PROTOTYPE_SOURCE }>;
  tasks: unknown[];
  tests: KitFile[];
}

async function createPrototypeCard(
  request: APIRequestContext,
  roomId: string,
  token: string,
): Promise<{ id: string; revisionId: string }> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/cards`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      content: {
        type: "prototype",
        title: "Hero panel",
        source: PROTOTYPE_SOURCE,
        viewport: "desktop",
        checkBar: CHECK_BAR,
      },
      x: 420,
      y: 40,
      width: 360,
      height: 300,
      zIndex: 1,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const card = (await response.json()) as { id: string };

  const history = await request.get(`${ROOM_URL}/rooms/${roomId}/cards/${card.id}/history`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(history.status(), await history.text()).toBe(200);
  const head = (await history.json()) as { headRevisionId: string | null };
  if (head.headRevisionId === null) throw new Error(`prototype ${card.id} landed with no head revision`);
  return { id: card.id, revisionId: head.headRevisionId };
}

async function pullKit(
  request: APIRequestContext,
  roomId: string,
  objectId: string,
  token: string,
): Promise<ProjectKit> {
  const result = await mcpCallTool(request, "kiln_pull_accepted", { roomId, objectIds: [objectId] }, token);
  expect(result.envelope.ok, result.text).toBe(true);
  const output = result.envelope.output as { kit?: ProjectKit } | undefined;
  if (output?.kit === undefined) throw new Error(`kiln_pull_accepted returned no kit: ${result.text}`);
  return output.kit;
}

/** Writes the kit the way a download would: one file per kit file, plus the prototype. */
function writeKit(directory: string, kit: ProjectKit): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "SPEC.md"), kit.specMarkdown, "utf8");
  writeFileSync(join(directory, "tasks.json"), `${JSON.stringify(kit.tasks, null, 2)}\n`, "utf8");
  for (const file of kit.tests) {
    const target = join(directory, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, "utf8");
  }
  for (const prototype of kit.prototypes) {
    const single = kit.prototypes.length === 1;
    const relative = single ? "prototype" : join("prototype", prototype.objectId);
    mkdirSync(join(directory, relative), { recursive: true });
    writeFileSync(join(directory, relative, "index.html"), prototype.source.html, "utf8");
    writeFileSync(join(directory, relative, "styles.css"), prototype.source.css, "utf8");
    writeFileSync(join(directory, relative, "app.js"), prototype.source.js, "utf8");
  }
  // The engineer's own harness. The kit ships the test, not the runner.
  writeFileSync(
    join(directory, "playwright.config.ts"),
    [
      'import { defineConfig } from "@playwright/test";',
      "",
      "export default defineConfig({",
      '  testDir: "./tests",',
      '  outputDir: "./results",',
      '  reporter: [["line"]],',
      "  fullyParallel: false,",
      "  workers: 1,",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );
}

interface GeneratedRun {
  status: number | null;
  output: string;
}

/** Runs the *generated* spec in real Chromium, in the directory the kit was written to. */
function runGeneratedSpec(directory: string): GeneratedRun {
  const env = { ...process.env };
  delete env["CI"];
  const result = spawnSync(join(process.cwd(), "node_modules", ".bin", "playwright"), ["test"], {
    cwd: directory,
    encoding: "utf8",
    timeout: 120_000,
    env,
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const PRIVATE_MARKERS = [
  "/home/",
  "/mnt/c",
  ["fireworks", "canvas"].join("-"),
  "worktrees",
  ".hermes",
  "apps/server/src",
  "packages/protocol/src",
  "apps/mcp-server/src",
  "KILN_MCP_TOKEN",
  "KILN_SERVER_URL",
  ["BEGIN ", "PRIVATE KEY"].join(""),
  "sk-",
];

test.describe("W4 — the exported kit carries a test that runs (L14c)", () => {
  test("the generated spec runs green in Chromium, fails on a mutated export, and is byte-identical across pulls", async ({
    request,
  }) => {
    const room = await createRoom(request, "L14c export kit");
    const agent = await issueAgentToken(request, room.room.id, room.token, AGENT_SCOPES, "kit-agent");
    const prototype = await createPrototypeCard(request, room.room.id, room.token);

    // --- 1. the kit carries a runnable spec, generated from passing checks ---
    const kit = await pullKit(request, room.room.id, prototype.id, agent.token);
    expect(kit.tests).toHaveLength(1);
    const spec = kit.tests[0];
    if (spec === undefined) throw new Error("the kit carried no test file");
    expect(spec.path).toBe("tests/kiln.spec.ts");

    // One test per passing check, named for the behaviour it protects...
    for (const label of PASSING_LABELS) {
      expect(spec.content, `the generated spec is missing "${label}"`).toContain(`test("${label}"`);
    }
    // ...and nothing for a check the accepted source never satisfied.
    expect(spec.content).not.toContain(FAILING_LABEL);
    expect(spec.content).toContain(`revision ${prototype.revisionId}`);
    expect(kit.prototypes[0]?.revisionId).toBe(prototype.revisionId);

    // --- 2. two pulls of one accepted revision are byte-identical ------------
    const second = await pullKit(request, room.room.id, prototype.id, agent.token);
    expect(JSON.stringify(second), "two pulls of one revision differ").toBe(JSON.stringify(kit));
    expect(second.tests[0]?.content).toBe(spec.content);

    // A real temp directory: Playwright wipes `test-results/` at the start of every
    // run, so a pulled kit never accumulates between gates.
    const directory = join(process.cwd(), "test-results", "export-kit");
    writeKit(directory, kit);

    // --- 3. the generated test actually runs, against the exported prototype --
    const green = runGeneratedSpec(directory);
    expect(green.status, `the generated spec failed as pulled:\n${green.output}`).toBe(0);
    expect(green.output).toContain(`${PASSING_LABELS.length} passed`);

    // --- 4. break the exported copy, and the generated test must catch it ----
    const exportedHtml = join(directory, "prototype", "index.html");
    const original = readFileSync(exportedHtml, "utf8");
    writeFileSync(exportedHtml, original.replace("Welcome to Kiln", "Welcome to nowhere"), "utf8");

    const red = runGeneratedSpec(directory);
    expect(red.status, `the generated spec passed against a mutated export:\n${red.output}`).not.toBe(0);
    expect(red.output).toContain("The hero greets the reader");
    expect(red.output).toContain("1 failed");

    // Restoring the export proves the failure was the mutation, not a flaky run.
    writeFileSync(exportedHtml, original, "utf8");
    const restored = runGeneratedSpec(directory);
    expect(restored.status, `the generated spec stayed red after restore:\n${restored.output}`).toBe(0);

    // --- 5. nothing private rides along in the new files ---------------------
    const artifacts: Array<[string, string]> = [
      ["kit json", JSON.stringify(kit)],
      ["SPEC.md", kit.specMarkdown],
      ["tests/kiln.spec.ts", spec.content],
      ["exported index.html", readFileSync(exportedHtml, "utf8")],
    ];
    for (const [name, text] of artifacts) {
      for (const marker of PRIVATE_MARKERS) {
        expect(text.includes(marker), `${name} leaked ${marker}`).toBe(false);
      }
    }
  });
});
