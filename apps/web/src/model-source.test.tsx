// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ModelSourcePanel } from "./model-source";
afterEach(cleanup);
it("keeps native sign-in by default and discards a typed key when the destination changes", async () => {
  const api = vi.fn(async () => ({ revision: "0", enabled: false }));
  render(<ModelSourcePanel tool="dsh" api={api} />);
  fireEvent.click(await screen.findByText("自定义服务商"));
  const field = screen.getByLabelText("API Key") as HTMLInputElement;
  fireEvent.change(field, { target: { value: "fixture" } });
  fireEvent.change(screen.getByLabelText(/服务地址/), {
    target: { value: "https://example.test" },
  });
  expect(field.value).toBe("");
  expect(api).toHaveBeenCalledTimes(1);
});
it("switches back without deleting the saved profile", async () => {
  const api = vi.fn(async () => ({
    revision: "1",
    enabled: true,
    profile: {
      name: "Example",
      url: "https://example.test",
      models: ["one"],
      hasKey: true,
      responses: false,
    },
  }));
  render(<ModelSourcePanel tool="codex" api={api} />);
  fireEvent.click(await screen.findByText("沿用本地 CLI"));
  fireEvent.click(screen.getByText("切回本地配置"));
  expect(api).toHaveBeenLastCalledWith("codex", { action: "disable", revision: "1" });
});
