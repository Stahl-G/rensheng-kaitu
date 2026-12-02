import { useState } from "react";
import css from "./NewsPage.module.css";
import { useT } from "./i18n.js";

export interface NewsRulesProps {
  keywords: string[];
  save: (keywords: string[]) => Promise<string[]>;
  suggest?: () => Promise<string[]>;
  onPrompt: (text: string) => void;
  onSaved: (keywords: string[]) => void;
}
export function NewsRules(props: NewsRulesProps) {
  const t = useT();
  const [baseline, setBaseline] = useState(props.keywords);
  const [text, setText] = useState(props.keywords.join("\n"));
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState<"suggest" | "save" | null>(null);
  const [error, setError] = useState<"suggest" | "save" | "size" | null>(null);
  const [saved, setSaved] = useState(false);
  const keywords = [
    ...new Set(
      text
        // 一行一个，也认顿号和逗号，不靠说明文字教格式。
        .split(/[\n、，,]/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  const added = keywords.filter((word) => !baseline.includes(word));
  const removed = baseline.filter((word) => !keywords.includes(word));
  const changed = added.length > 0 || removed.length > 0;
  const run = async (action: "suggest" | "save", operation: () => Promise<void>) => {
    setBusy(action);
    setError(null);
    setSaved(false);
    try {
      await operation();
    } catch {
      setError(
        action === "save" && (keywords.length > 100 || keywords.some((word) => word.length > 200))
          ? "size"
          : action,
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={css.rules}>
      <label className={css.editor}>
        <textarea
          aria-label={t("关注话题，每行一个", "Interests, one per line")}
          rows={6}
          value={text}
          disabled={busy !== null}
          onChange={(event) => {
            setText(event.target.value);
            setPreview(false);
            setSaved(false);
            setError(null);
          }}
        />
      </label>
      <div className={css.actions}>
        <button
          type="button"
          className={css.button}
          disabled={busy !== null}
          onClick={() => {
            if (!props.suggest) {
              props.onPrompt(
                t(
                  "请按开图 feed/COLLECT.md 的采集规则，读取我的目标、项目、方向、所在地、当前关注话题和资讯反馈，提出 5–10 个关注话题。只在对话里给草稿，不修改采集规则。我会复制到资讯的关注话题，查看变化后确认保存。",
                  "Follow the collection rules in Kaitu feed/COLLECT.md. Read my goals, projects, directions, location, current interests and news feedback, then suggest 5–10 keywords. Draft them in chat without changing the rules. I will copy them into News, review the changes and save.",
                ),
              );
              return;
            }
            void run("suggest", async () => {
              const proposal = await props.suggest?.();
              if (proposal) {
                setText(proposal.join("\n"));
                setPreview(true);
              }
            });
          }}
        >
          {busy === "suggest"
            ? t("正在生成话题…", "Suggesting interests…")
            : props.suggest
              ? t("让 AI 结合反馈提议", "Ask AI to suggest interests")
              : t("在对话里生成方案", "Draft in Ask")}
        </button>
        <button
          type="button"
          className={css.button}
          disabled={busy !== null || !changed}
          onClick={() => setPreview(true)}
        >
          {t("查看变化", "Review changes")}
        </button>
      </div>
      {preview && (
        <div className={css.diff} aria-label={t("方案变化", "Proposed changes")}>
          <h4>{t("方案变化", "Proposed changes")}</h4>
          {added.length > 0 && (
            <p>
              {t("新增：", "Added: ")}
              {added.join(t("、", ", "))}
            </p>
          )}
          {removed.length > 0 && (
            <p>
              {t("移除：", "Removed: ")}
              {removed.join(t("、", ", "))}
            </p>
          )}
          {!changed && <p>{t("与当前关注话题相同", "No changes to your interests")}</p>}
          {changed && (
            <div className={css.actions}>
              <button
                type="button"
                className={`${css.button} ${css.primary}`}
                disabled={busy !== null}
                onClick={() =>
                  void run("save", async () => {
                    const result = await props.save(keywords);
                    setBaseline(result);
                    setText(result.join("\n"));
                    setPreview(false);
                    setSaved(true);
                    props.onSaved(result);
                  })
                }
              >
                {busy === "save"
                  ? t("正在保存…", "Saving…")
                  : keywords.length === 0
                    ? t("确认保存并清空关注话题", "Save and clear interests")
                    : t("确认保存", "Save interests")}
              </button>
              <button
                type="button"
                className={css.button}
                disabled={busy !== null}
                onClick={() => {
                  setText(baseline.join("\n"));
                  setPreview(false);
                }}
              >
                {t("放弃变化", "Discard changes")}
              </button>
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert">
          {error === "suggest" &&
            t(
              "未能生成话题，请检查 AI 连接或手动输入。",
              "Couldn’t suggest interests. Check your AI connection or enter them manually.",
            )}
          {error === "save" && t("关注话题未保存，请重试。", "Couldn’t save your interests. Try again.")}
          {error === "size" &&
            t(
              "最多可保存 100 个话题，每个不超过 200 字。",
              "Enter up to 100 interests of 200 characters each.",
            )}
        </p>
      )}
      {saved && <output className={css.saved}>{t("已保存关注话题", "Interests saved")}</output>}
    </div>
  );
}
