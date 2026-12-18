import { Input } from "./input";
import { Checkbox } from "./checkbox";
import { Select } from "./select";
import { useEffect, useState, useId } from "react";
import {
  modelProtocols,
  type ModelSource,
  type ModelSourceEdit,
  type ModelSourceTool,
} from "@superhive/protocol";
import { Button } from "./button";
import { t } from "./i18n";
import type { LocalAgentsState } from "./local-agents";

export function ModelSourcePanel({
  tool,
  api,
}: {
  tool: ModelSourceTool;
  api: NonNullable<LocalAgentsState["modelSource"]>;
}) {
  const [source, setSource] = useState<ModelSource>();
  const [updated, setUpdated] = useState(false);
  const [failed, setFailed] = useState(false);
  const [load] = useState(() => api);
  useEffect(() => {
    let ignore = false;
    void load(tool)
      .then((result) => {
        if (!ignore && "revision" in result) setSource(result);
      })
      .catch(() => {
        if (!ignore) setFailed(true);
      });
    return () => {
      ignore = true;
    };
  }, [load, tool]);
  if (!source)
    return <p className="settings-note">{failed ? t("无法读取本机模型配置") : t("正在加载…")}</p>;
  return (
    <>
      {updated && (
        <p className="settings-note" role="status">
          {t("已保存。重启相关 Agent 后生效。")}
        </p>
      )}
      <SourceForm
        key={source.revision}
        source={source}
        tool={tool}
        submit={api}
        saved={(result) => {
          setSource(result);
          setUpdated(true);
        }}
      />
    </>
  );
}

function SourceForm({
  source,
  tool,
  submit,
  saved,
}: {
  source: ModelSource;
  tool: ModelSourceTool;
  submit: NonNullable<LocalAgentsState["modelSource"]>;
  saved: (source: ModelSource) => void;
}) {
  const p = source.profile;
  const [custom, setCustom] = useState(source.enabled);
  const [name, setName] = useState(p?.name ?? "");
  const [url, setUrl] = useState(p?.url ?? "");
  const [key, setKey] = useState("");
  const [noKey, setNoKey] = useState(!!p && !p.hasKey);
  const [responses, setResponses] = useState(p?.responses ?? false);
  const [models, setModels] = useState(p?.models.join(", ") ?? "");
  const [available, setAvailable] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const listId = useId();
  const reuse = !!p?.hasKey && p.url === url.trim();
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url.trim());
  const ids = models.split(/[,，\s]+/).filter(Boolean);
  const ready = name.trim() && url.trim() && (key || reuse || noKey);
  const protocol = responses ? "Responses" : modelProtocols[tool];
  function reset() {
    setMessage("");
    setAvailable([]);
    setConfirm(false);
  }
  async function run(action: "probe" | "save" | "disable" | "remove") {
    setBusy(true);
    reset();
    const revision = source.revision;
    const edit: ModelSourceEdit =
      action === "remove" || action === "disable"
        ? { action, revision }
        : { action, revision, name, url, models: ids, key, noKey, responses };
    try {
      const result = await submit(tool, edit);
      if ("revision" in result) {
        saved(result);
        return;
      }
      setAvailable(result.available);
      setMessage(
        result.reachable
          ? t("读取到 {0} 个模型，未验证推理能力。", { 0: result.available.length })
          : t("无法读取模型列表，可手动填写。"),
      );
    } catch (e) {
      setMessage(
        (e as { status?: number }).status === 409
          ? t("配置已更新，请返回后重新打开。")
          : t("操作失败，请检查地址、密钥和模型 ID。"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="model-source" disabled={busy}>
      <legend>{t("模型来源")}</legend>
      <div className="model-choice">
        {[false, true].map((value) => (
          <Button
            key={String(value)}
            aria-pressed={custom === value}
            variant={custom === value ? "primary" : "secondary"}
            onClick={() => {
              setCustom(value);
              reset();
              setKey("");
            }}
          >
            {value ? t("自定义服务商") : t("沿用本地 CLI")}
          </Button>
        ))}
      </div>
      {!custom ? (
        <p className="settings-note">{t("使用终端已有的登录和模型设置。")}</p>
      ) : (
        <>
          <p className="settings-note">
            {t("仅用于本机 Hive 启动的 Agent。对话和工具结果将发送至所选服务商。")}
          </p>
          <label>
            {t("服务商名称")}
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {tool === "dsh" && (
            <label>
              {t("接口协议")}
              <Select
                aria-label={t("接口协议")}
                value={protocol}
                options={["Chat Completions", "Responses"].map((value) => ({
                  value,
                  label: value,
                }))}
                onChange={(value) => {
                  reset();
                  setResponses(value === "Responses");
                }}
              />
            </label>
          )}
          <label>
            {t("服务地址")} · {protocol}
            <Input
              type="url"
              placeholder={
                ["agy", "claude", "gemini"].includes(tool)
                  ? "https://api.example.com"
                  : "https://api.example.com/v1"
              }
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setKey("");
                setNoKey(false);
                reset();
              }}
            />
          </label>
          <label>
            API Key
            <Input
              type="password"
              autoComplete="new-password"
              disabled={noKey}
              placeholder={reuse ? t("已保存，留空保留") : ""}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                reset();
              }}
            />
          </label>
          {local && (
            <label className="model-local">
              <Checkbox
                checked={noKey}
                onChange={(e) => {
                  setNoKey(e.target.checked);
                  setKey("");
                  reset();
                }}
              />
              {t("本地服务无需密钥")}
            </label>
          )}
          <p className="settings-note">{t("密钥以明文保存在本机用户目录中。")}</p>
          <label>
            {t("模型 ID（逗号分隔，首个为默认）")}
            <Input value={models} list={listId} onChange={(e) => setModels(e.target.value)} />
          </label>
          <datalist id={listId}>
            {available.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          <Button onClick={() => void run("probe")} disabled={!ready}>
            {t("读取模型列表")}
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
      {(custom || source.enabled || p) && (
        <p className="settings-note">{t("更改在重启使用此运行时的 Agent 后生效。")}</p>
      )}
      <div className="model-choice">
        {custom ? (
          <Button
            variant="primary"
            disabled={!ready || !ids.length}
            onClick={() => void run("save")}
          >
            {t("保存并启用")}
          </Button>
        ) : (
          source.enabled && (
            <Button variant="primary" onClick={() => void run("disable")}>
              {t("切回本地配置")}
            </Button>
          )
        )}
        {p && (
          <Button
            tone="danger"
            variant="ghost"
            onClick={() => (confirm ? void run("remove") : setConfirm(true))}
          >
            {confirm ? t("确认删除服务商和密钥") : t("删除服务商")}
          </Button>
        )}
        {confirm && <Button onClick={() => setConfirm(false)}>{t("取消")}</Button>}
      </div>
    </fieldset>
  );
}
