import type { HandoverPack } from "@kaitu/core";
import { useEffect, useState } from "react";
import css from "./Prototype.module.css";
import { type Locale, useLocale, useT } from "./i18n.js";

function compose(pack: HandoverPack, include: string[]) {
  const body = pack.sections
    .filter((section) => include.includes(section.id) && section.lines.length)
    .map((section) => `## ${section.title}\n${section.lines.join("\n")}`);
  return [pack.header, ...body, pack.footer].join("\n\n");
}

async function copyText(text: string, fallback: HTMLTextAreaElement | null) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    fallback?.select();
    return false;
  }
}

/**
 * 「在原来的 AI 里继续」：手动接续，不需要 API Key。
 * 1. 预览、删减后复制资料包，粘贴到任意 AI；2. 把 AI 按格式回复的内容贴回来核对。
 */
export function HandoverPanel({
  loadHandover,
  onAnswer,
  initialIncludeFinance,
}: {
  loadHandover: (locale?: Locale, includeFinance?: boolean) => Promise<HandoverPack>;
  onAnswer: (answer: string) => Promise<void>;
  /** Browser demos may preload a synthetic pack; normal products still ask first. */
  initialIncludeFinance?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const [pack, setPack] = useState<HandoverPack | null>(null);
  const [include, setInclude] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [copied, setCopied] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [area, setArea] = useState<HTMLTextAreaElement | null>(null);
  const [pending, setPending] = useState<{ id: string; on: boolean } | null>(null);
  const [includeFinance, setIncludeFinance] = useState<boolean | null>(initialIncludeFinance ?? null);
  useEffect(() => {
    if (includeFinance === null) return;
    let active = true;
    void loadHandover(locale, includeFinance)
      .then((value) => {
        if (!active) return;
        const ids = value.sections.filter((section) => section.defaultOn).map((section) => section.id);
        setPack(value);
        setInclude(ids);
        setText(compose(value, ids));
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      active = false;
    };
  }, [loadHandover, locale, includeFinance]);
  // 用户删改过文字后，换勾选不能悄悄按原始资料重写：删掉的私人内容会回来。
  const edited = !!pack && text !== compose(pack, include);
  const apply = (id: string, on: boolean) => {
    if (!pack) return;
    const next = on ? [...include, id] : include.filter((item) => item !== id);
    setInclude(next);
    setText(compose(pack, next));
    setCopied("");
    setPending(null);
  };
  const toggle = (id: string, on: boolean) => {
    if (edited) setPending({ id, on });
    else apply(id, on);
  };
  return (
    <section className={`${css.card} ${css["sub-form"]} ${css.handover}`} aria-labelledby="handover-title">
      <h2 id="handover-title">{t("带去别的 AI 聊", "Take this to another AI")}</h2>
      {error && (
        <p role="alert" className={css.error}>
          {error}
        </p>
      )}
      {!pack ? (
        includeFinance === null ? (
          <div className={css["sub-form"]}>
            <p>{t("这份资料包要带上财务近况吗？", "Include your finance summary in this pack?")}</p>
            <div className={css["dialog-foot"]}>
              <button
                type="button"
                className={`${css.btn} ${css["btn-quiet"]}`}
                onClick={() => setIncludeFinance(false)}
              >
                {t("不带财务", "Leave finance out")}
              </button>
              <button
                type="button"
                className={`${css.btn} ${css["btn-primary"]}`}
                onClick={() => setIncludeFinance(true)}
              >
                {t("带上财务近况", "Include finance")}
              </button>
            </div>
          </div>
        ) : (
          !error && <p className={css.small}>{t("正在整理资料包…", "Putting the pack together…")}</p>
        )
      ) : (
        <>
          <fieldset className={css.handoverSections}>
            <legend>{t("资料包内容", "Pack contents")}</legend>
            {pack.sections.map((section) => (
              <label key={section.id} data-empty={!section.lines.length}>
                <input
                  type="checkbox"
                  checked={include.includes(section.id)}
                  disabled={!section.lines.length}
                  onChange={(event) => toggle(section.id, event.target.checked)}
                />
                {section.title}
                <span className={css.small}>
                  {section.lines.length
                    ? t(` · ${section.lines.length} 条`, ` · ${section.lines.length}`)
                    : t(" · 还没有", " · none yet")}
                </span>
              </label>
            ))}
          </fieldset>
          {pending && (
            <div role="alertdialog" aria-labelledby="handover-rebuild" className={css["sub-form"]}>
              <p id="handover-rebuild" className={css.small}>
                {t("重新生成会丢掉你的删改", "Rebuilding drops your edits")}
              </p>
              <div className={css["dialog-foot"]}>
                <button type="button" className={css.link} onClick={() => setPending(null)}>
                  {t("保留我的修改", "Keep my edits")}
                </button>
                <button
                  type="button"
                  className={`${css.btn} ${css["btn-quiet"]}`}
                  onClick={() => apply(pending.id, pending.on)}
                >
                  {t("重新生成", "Rebuild")}
                </button>
              </div>
            </div>
          )}
          <label htmlFor="handover-text">{t("资料包预览", "Context pack preview")}</label>
          <p id="handover-privacy" className={css.small}>
            {pack.excluded}{" "}
            {t(
              "开图只复制到剪贴板，由你决定是否发送。",
              "Kaitu only copies to the clipboard. You choose whether to send it.",
            )}
          </p>
          <textarea
            id="handover-text"
            aria-describedby="handover-privacy"
            ref={setArea}
            rows={10}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setCopied("");
            }}
          />
          <div className={css["dialog-foot"]}>
            {copied && <output className={css.small}>{copied}</output>}
            <button
              type="button"
              className={`${css.btn} ${css["btn-primary"]}`}
              onClick={() =>
                void copyText(text, area).then((ok) =>
                  setCopied(ok ? t("已复制", "Copied") : t("已选中，请按复制", "Selected. Copy it now")),
                )
              }
            >
              {t("复制资料包到剪贴板", "Copy pack to clipboard")}
            </button>
          </div>
          <label htmlFor="handover-answer">{t("AI 的回答", "AI reply")}</label>
          <textarea
            id="handover-answer"
            rows={5}
            value={answer}
            placeholder={t("【目标】【现状】【下一步】或【路径】", "[Goal], [Now], [Next] or [Path]")}
            onChange={(event) => setAnswer(event.target.value)}
          />
          <div className={css["dialog-foot"]}>
            <button
              type="button"
              className={`${css.btn} ${css["btn-quiet"]}`}
              disabled={busy || !answer.trim()}
              onClick={() => {
                setBusy(true);
                setError("");
                void onAnswer(answer)
                  .then(() => setAnswer(""))
                  .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? t("正在读取…", "Reading…") : t("核对回答", "Review reply")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
