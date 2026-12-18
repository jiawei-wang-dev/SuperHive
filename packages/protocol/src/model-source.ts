/** Only the local owner may change the credentials used to launch a CLI. */
export const modelProtocols = {
  agy: "Chat Completions",
  dsh: "Chat Completions",
  opencode: "Chat Completions",
  copilot: "Chat Completions",
  codex: "Responses",
  claude: "Anthropic Messages",
  gemini: "Gemini",
} as const;
export type ModelSourceTool = keyof typeof modelProtocols;
export function supportsModelSource(tool: string): tool is ModelSourceTool {
  return Object.hasOwn(modelProtocols, tool);
}
export type ModelSource = {
  revision: string;
  enabled: boolean;
  profile?: { name: string; url: string; models: string[]; hasKey: boolean; responses: boolean };
};
export type ModelSourceEdit = { revision: string } & (
  | { action: "disable" | "remove" | "enable" }
  | {
      action: "save" | "probe";
      name: string;
      url: string;
      models: string[];
      key: string;
      noKey: boolean;
      responses: boolean;
    }
);
export type ModelProbe = { available: string[]; status: number; reachable: boolean };
