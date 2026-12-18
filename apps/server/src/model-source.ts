import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  supportsModelSource,
  type ModelSource,
  type ModelProbe,
  type ModelSourceTool,
} from "@superhive/protocol";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

const model = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.:-][a-zA-Z0-9_.:/@+-]{0,159}$/);
const form = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^{}\p{Cc}]+$/u),
  url: z
    .string()
    .trim()
    .max(512)
    .url()
    .refine((s) => !/[?#{}\\\s"<>]/.test(s)),
  models: z.array(model).max(48),
  key: z
    .string()
    .max(4096)
    .regex(/^[!-~]*$/),
  responses: z.boolean(),
});
const stored = z.object({ revision: z.string(), enabled: z.boolean(), profile: form.optional() });
type Stored = z.infer<typeof stored>;
type Profile = z.infer<typeof form>;
const edit = z.union([
  z.object({ revision: z.string(), action: z.enum(["disable", "remove", "enable"]) }).strict(),
  form
    .extend({ revision: z.string(), action: z.enum(["save", "probe"]), noKey: z.boolean() })
    .strict(),
]);
function publicView({ revision, enabled, profile: p }: Stored): ModelSource {
  return {
    revision,
    enabled,
    ...(p
      ? {
          profile: {
            name: p.name,
            url: p.url,
            models: p.models,
            hasKey: !!p.key,
            responses: p.responses,
          },
        }
      : {}),
  };
}
function base(tool: ModelSourceTool, url: string) {
  return tool === "agy" || tool === "claude" ? url.replace(/\/v1$/i, "") : url;
}
function fresh(input: z.infer<typeof edit>, old: Stored): Stored | undefined {
  const revision = randomUUID();
  if (!("url" in input)) {
    if (input.action === "remove") return { revision, enabled: false };
    if (!old.profile) return;
    return { ...old, enabled: input.action === "enable", revision };
  }
  const u = new URL(input.url);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (u.username || u.password || !(u.protocol === "https:" || (local && u.protocol === "http:")))
    return;
  const url = u.href.replace(/\/+$/, "");
  if (input.noKey && !local) return;
  const key = input.noKey ? "" : input.key || (old.profile?.url === url ? old.profile.key : "");
  if (!key && !input.noKey) return;
  const models = [...new Set(input.models)];
  if (!models.length && input.action === "save") return;
  return {
    revision,
    enabled: true,
    profile: { name: input.name, url, models, key, responses: input.responses },
  };
}

/** Keys are only sent to the selected origin. This never runs a completion. */
async function probe(tool: ModelSourceTool, p: Profile): Promise<ModelProbe> {
  const url =
    base(tool, p.url) +
    (tool === "gemini" ? "/v1beta" : tool === "claude" || tool === "agy" ? "/v1" : "");
  const headers = new Headers();
  if (tool === "claude") {
    headers.set("anthropic-version", "2023-06-01");
    if (p.key) headers.set("x-api-key", p.key);
  } else if (tool === "gemini") {
    if (p.key) headers.set("x-goog-api-key", p.key);
  } else if (p.key) headers.set("authorization", "Bearer " + p.key);
  let status = 0;
  try {
    const response = await fetch(url + "/models", {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    status = response.status;
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return { status, available: [], reachable: false };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    const list = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const rows: unknown[] = list.data ?? list.models;
    if (Array.isArray(rows) && size <= 2 * 1024 * 1024) {
      const available = rows.slice(0, 500).flatMap((row) => {
        const item = row as { id?: unknown; name?: unknown };
        const id = model.safeParse(
          item?.id ?? (typeof item?.name === "string" ? item.name.replace(/^models\//, "") : ""),
        );
        return id.success && id.data !== p.key ? [id.data] : [];
      });
      return { status, available, reachable: true };
    }
  } catch {
    /* Do not return the endpoint, response body or credential in diagnostics. */
  }
  return { status, available: [], reachable: false };
}

export class ModelSources {
  constructor(private readonly dir: string) {}
  private file(tool: ModelSourceTool) {
    return path.join(this.dir, tool + ".json");
  }
  private read(tool: ModelSourceTool): Stored {
    try {
      return stored.parse(JSON.parse(readFileSync(this.file(tool), "utf8")));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { revision: "0", enabled: false };
      throw new Error("Unreadable model source");
    }
  }
  view(tool: ModelSourceTool) {
    return publicView(this.read(tool));
  }
  async update(tool: ModelSourceTool, body: unknown) {
    const input = edit.safeParse(body);
    if (!input.success) return { error: "invalid" } as const;
    const old = this.read(tool);
    if (input.data.revision !== old.revision) return { error: "stale" } as const;
    const next = fresh(input.data, old);
    if (!next || (next.profile?.responses && tool !== "dsh")) return { error: "invalid" } as const;
    if (input.data.action === "probe" && next.profile) return probe(tool, next.profile);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, next.revision + ".tmp");
    try {
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.file(tool));
    } finally {
      rmSync(tmp, { force: true });
    }
    return publicView(next);
  }
  launch(tool: string) {
    if (!supportsModelSource(tool)) return;
    const { enabled, profile: p } = this.read(tool);
    if (!enabled || !p) return;
    const url = base(tool, p.url),
      key = p.key || "local-no-key";
    const ids = p.models.map((m) =>
      tool === "opencode" || tool === "dsh" ? "hivecustom/" + m : m,
    );
    const env: Record<string, string> = { HIVE_CUSTOM_MODELS: JSON.stringify(ids) };
    switch (tool) {
      case "agy":
        Object.assign(env, {
          AGY_LLM_GATEWAY_URL: url,
          AGY_LLM_GATEWAY_API_KEY: key,
          AGY_LLM_GATEWAY_MODELS: ids.join(","),
          AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
        });
        break;
      case "claude":
        Object.assign(env, {
          ANTHROPIC_BASE_URL: url,
          ANTHROPIC_API_KEY: key,
          ANTHROPIC_AUTH_TOKEN: "",
          CLAUDE_CODE_OAUTH_TOKEN: "",
          ANTHROPIC_MODEL: ids[0],
          ANTHROPIC_DEFAULT_HAIKU_MODEL: ids[0],
          ANTHROPIC_DEFAULT_SONNET_MODEL: ids[0],
          ANTHROPIC_DEFAULT_OPUS_MODEL: ids[0],
        });
        break;
      case "gemini":
        Object.assign(env, {
          GOOGLE_GEMINI_BASE_URL: url,
          GEMINI_API_KEY: key,
          GEMINI_DEFAULT_AUTH_TYPE: "gemini-api-key",
          GOOGLE_GENAI_USE_VERTEXAI: "false",
          GEMINI_MODEL: ids[0],
        });
        break;
      case "copilot":
        Object.assign(env, {
          COPILOT_PROVIDER_TYPE: "openai",
          COPILOT_PROVIDER_BASE_URL: url,
          COPILOT_PROVIDER_API_KEY: key,
          COPILOT_PROVIDER_BEARER_TOKEN: "",
        });
        break;
      case "codex":
        Object.assign(env, { HIVE_CODEX_BASE: url, HIVE_CODEX_KEY: key });
        break;
      case "opencode":
        Object.assign(env, {
          HIVE_OPENCODE_KEY: key,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            model: ids[0],
            provider: {
              hivecustom: {
                npm: "@ai-sdk/openai-compatible",
                name: p.name,
                options: { baseURL: url, apiKey: "{env:HIVE_OPENCODE_KEY}" },
                models: Object.fromEntries(p.models.map((id) => [id, { name: id }])),
              },
            },
          }),
        });
        break;
      case "dsh":
        Object.assign(env, {
          HIVE_DSH_KEY: key,
          HIVE_DSH_PROVIDER: JSON.stringify({
            api: p.responses ? "openai-responses" : "openai-completions",
            baseURL: url,
            displayName: p.name,
            apiKeyEnv: "HIVE_DSH_KEY",
            models: p.models.map((id) => ({
              id,
              name: id,
              input: ["text"],
              contextWindow: 65536,
              maxTokens: 4096,
            })),
          }),
        });
    }
    return { ids, env };
  }
}

export function registerModelSources(
  app: FastifyInstance,
  store: ModelSources,
  authorize: (req: FastifyRequest, reply: FastifyReply) => boolean,
) {
  for (const method of ["GET", "PUT"] as const)
    app.route<{ Params: { tool: string } }>({
      method,
      url: "/api/local/model-source/:tool",
      bodyLimit: 32768,
      async handler(req, reply) {
        reply.header("Cache-Control", "no-store");
        if (!authorize(req, reply)) return reply;
        const { tool } = req.params;
        if (!supportsModelSource(tool)) return reply.code(404).send({ error: "unsupported" });
        try {
          if (method === "GET") return store.view(tool);
          const result = await store.update(tool, req.body);
          if ("error" in result)
            return reply.code(result.error === "stale" ? 409 : 400).send(result);
          return result;
        } catch {
          return reply.code(500).send({ error: "storage" });
        }
      },
    });
}
