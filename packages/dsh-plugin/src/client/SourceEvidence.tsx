import { useEffect, useMemo, useRef, useState } from "react";
import type { ExperienceSource } from "../types.js";
import css from "./MapPage.module.css";
import { useT } from "./i18n.js";

function sourceMessage(message: string, t: ReturnType<typeof useT>) {
  switch (message) {
    case "来源链接不完整，请核对来源":
      return t("来源链接不完整，请核对地址。", "The source link is incomplete. Check the address.");
    case "这条经历尚未附可打开的原文路径":
      return t("没有可打开的原文路径。", "No source file to open.");
    case "这条资料没有附来源链接":
      return t("未附来源链接。", "No source link.");
    case "原文已移动或不在当前工作区，经历仍保留":
      return t(
        "未在当前工作区找到原文，请核对位置。",
        "Source not found in this workspace. Check its location.",
      );
    case "来源不能读取隐藏目录":
      return t(message, "Sources cannot be read from hidden folders.");
    case "来源不能读取程序状态或隐藏目录":
      return t(message, "Sources cannot be read from application state or hidden folders.");
    case "经历不存在或已隐藏":
      return t(message, "This record is missing or hidden.");
  }
  const missingLine = /^当前原文没有第 (\d+) 行，请核对来源定位$/.exec(message);
  return missingLine ? t(message, `Line ${missingLine[1]} is missing. Check the source location.`) : message;
}

export function SourceEvidence({
  id,
  load,
  label,
}: { id: string; label?: string; load: (id: string) => Promise<ExperienceSource> }) {
  const t = useT();
  const focus = useRef<HTMLElement>(null);
  const request = useRef(0);
  const sourceId = useRef(id);
  const [source, setSource] = useState<ExperienceSource | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    sourceId.current = id;
    request.current++;
    setOpen(false);
    setBusy(false);
    setSource(null);
    setError(null);
    return () => {
      request.current++;
    };
  }, [id]);
  const attachment = useMemo(() => {
    if (source?.kind !== "attachment") return null;
    const bytes = Uint8Array.from(atob(source.data), (value) => value.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: source.mime }));
  }, [source]);
  useEffect(
    () => () => {
      if (attachment) URL.revokeObjectURL(attachment);
    },
    [attachment],
  );
  useEffect(() => {
    if (source?.kind === "local" && source.focusLine) focus.current?.scrollIntoView({ block: "nearest" });
  }, [source]);
  const lines = source?.kind === "local" && source.focusLine ? source.text.split("\n") : null;
  const lineIndex = source?.kind === "local" && source.focusLine ? source.focusLine - source.firstLine : 0;
  return (
    <div className={css.evidence}>
      <button
        type="button"
        className={css.link}
        aria-busy={busy}
        aria-expanded={open}
        onClick={async () => {
          if (open) {
            request.current++;
            setBusy(false);
            setOpen(false);
            return;
          }
          const seq = ++request.current;
          setOpen(true);
          setBusy(true);
          setError(null);
          setSource(null);
          try {
            const result = await load(id);
            if (request.current === seq && sourceId.current === id) setSource(result);
          } catch (err) {
            if (request.current === seq) setError(err instanceof Error ? err.message : String(err));
          } finally {
            if (request.current === seq) setBusy(false);
          }
        }}
      >
        {open ? t("收起原文", "Hide source") : (label ?? t("查看原文", "View source"))}
      </button>
      {open && (
        <div aria-label={t("来源原文", "Source text")}>
          {busy && <output>{t("正在读取原文…", "Loading source…")}</output>}
          {error && <p role="alert">{sourceMessage(error, t)}</p>}
          {source?.kind === "attachment" && attachment && (
            <>
              <p className={css.source}>
                {source.name} · {t(`第 ${source.page} 页`, `Page ${source.page}`)}
              </p>
              {source.mime.startsWith("image/") && (
                <img
                  src={`data:${source.mime};base64,${source.data}`}
                  alt={t("导入的本人经历截图", "Imported personal career screenshot")}
                  style={{ maxWidth: "100%", maxHeight: 600, objectFit: "contain" }}
                />
              )}
              <a href={`${attachment}#page=${source.page}`} target="_blank" rel="noreferrer">
                {t("打开原件 ↗", "Open original ↗")}
              </a>
              {" · "}
              <a href={attachment} download={source.name}>
                {t("下载原件", "Download original")}
              </a>
            </>
          )}
          {source?.kind === "local" && (
            <>
              <p className={css.source}>
                {source.file} · {t(`从第 ${source.firstLine} 行显示`, `From line ${source.firstLine}`)}
                {source.focusLine
                  ? t(` · 定位第 ${source.focusLine} 行`, ` · Highlighting line ${source.focusLine}`)
                  : ""}
              </p>
              <pre className={css.sourceText}>
                {lines ? (
                  <>
                    {lines.slice(0, lineIndex).join("\n")}
                    {lineIndex > 0 ? "\n" : ""}
                    <mark ref={focus}>{lines[lineIndex]}</mark>
                    {"\n"}
                    {lines.slice(lineIndex + 1).join("\n")}
                  </>
                ) : (
                  source.text
                )}
              </pre>
              {source.truncated && <p className={css.secondary}>{t("原文片段", "Source excerpt")}</p>}
            </>
          )}
          {source?.kind === "external" && (
            <a href={source.url} target="_blank" rel="noreferrer">
              {t("打开来源网页 ↗", "Open source page ↗")}
            </a>
          )}
          {source?.kind === "unavailable" && (
            <p className={css.secondary}>{sourceMessage(source.reason, t)}</p>
          )}
        </div>
      )}
    </div>
  );
}
