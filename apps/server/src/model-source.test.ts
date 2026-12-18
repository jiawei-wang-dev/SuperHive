import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { ModelSources, registerModelSources } from "./model-source.js";
import type { ModelSourceTool } from "@superhive/protocol";
let dir: string, store: ModelSources;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "model-source-"));
  store = new ModelSources(dir);
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});
const save = {
  action: "save",
  name: "Example",
  revision: "0",
  models: ["one", "two"],
  url: "https://example.test/v1",
  key: "fixture-only",
  noKey: false,
  responses: false,
};
it("limits access to the local owner, never returns keys and rejects stale changes", async () => {
  const app = Fastify();
  registerModelSources(app, store, (req, reply) => {
    if (req.headers.authorization === "owner") return true;
    reply.code(403).send();
    return false;
  });
  const url = "/api/local/model-source/dsh";
  const headers = { authorization: "owner" };
  try {
    expect((await app.inject({ url, method: "PUT", payload: save })).statusCode).toBe(403);
    expect((await app.inject({ url, method: "PUT", payload: save, headers })).body).not.toContain(
      save.key,
    );
    const view = await app.inject({ url, headers });
    expect(view.headers["cache-control"]).toBe("no-store");
    expect(view.body).not.toContain(save.key);
    expect(view.json().profile.hasKey).toBe(true);
    if (process.platform !== "win32")
      expect(statSync(path.join(dir, "dsh.json")).mode & 0o777).toBe(0o600);
    expect((await app.inject({ url, method: "PUT", payload: save, headers })).statusCode).toBe(409);
  } finally {
    await app.close();
  }
});
it("never reuses credentials at a new address or on an insecure endpoint", async () => {
  await store.update("agy", save);
  const revision = store.view("agy").revision;
  for (const url of [
    "https://other.test",
    "https://example.test/v2",
    "http://example.test",
    "file:///tmp",
    "https://user:pass@example.test",
    "https://example.test/?key=test",
  ]) {
    expect(await store.update("agy", { ...save, url, revision, key: "" })).toEqual({
      error: "invalid",
    });
  }
  expect(await store.update("agy", { ...save, revision, noKey: true })).toEqual({
    error: "invalid",
  });
  expect(
    await store.update("agy", { ...save, revision, noKey: true, url: "http://localhost:1234" }),
  ).toMatchObject({ profile: { hasKey: false } });
});
it("only probes on request, without following redirects or writing the draft", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ data: [{ id: "model-A" }, { id: "invalid id" }] }),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await store.update("codex", { ...save, action: "probe", models: [] })).toMatchObject({
    available: ["model-A"],
  });
  expect(fetcher).toHaveBeenCalledWith(
    save.url + "/models",
    expect.objectContaining({ redirect: "error" }),
  );
  expect(store.view("codex")).toEqual({ enabled: false, revision: "0" });
});
it.each(["agy", "dsh", "codex", "claude", "opencode", "copilot", "gemini"] as ModelSourceTool[])(
  "isolates %s overrides and restores native launch",
  async (tool) => {
    expect(store.launch(tool)).toBeUndefined();
    await store.update(tool, save);
    const launch = new ModelSources(dir).launch(tool)!;
    expect(launch.ids).toHaveLength(2);
    expect(Object.values(launch.env)).toContain(save.key);
    expect(JSON.stringify(store.view(tool))).not.toContain(save.key);
    await store.update(tool, { revision: store.view(tool).revision, action: "disable" });
    expect(store.launch(tool)).toBeUndefined();
    await store.update(tool, { ...save, revision: store.view(tool).revision, key: "" });
    expect(store.launch(tool)).toEqual(launch);
    await store.update(tool, { revision: store.view(tool).revision, action: "remove" });
    expect(store.view(tool).profile).toBeUndefined();
  },
);
