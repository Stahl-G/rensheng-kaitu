import type { CalendarPushSettings } from "@kaitu/core";
import { useState } from "react";
import css from "./Prototype.module.css";
import { useT } from "./i18n.js";

export interface CalendarPushServices {
  loadCalendarPush: () => Promise<CalendarPushSettings>;
  retryCalendarPush: (id: string) => Promise<CalendarPushSettings>;
  configureCalendarPush: (enabled: boolean) => Promise<CalendarPushSettings>;
  removeCalendarPush: () => Promise<CalendarPushSettings>;
  scheduleNext: (file: string, id: string, start: string, end: string) => Promise<unknown>;
  editCalendarBlock: (id: string, start: string, end: string) => Promise<unknown>;
}

const receiptReasons = new Map<string, readonly [string, string]>([
  [
    "请导入取消文件以移除之前导入的事件",
    ["导入取消文件，移除之前导入的日程。", "Import the cancellation file to remove the event you imported."],
  ],
  [
    "当前为浏览器、DSH 插件或非 macOS 环境，请导入日历文件",
    [
      "此处无法直接写入系统日历。请下载并导入日历文件。",
      "To add this event to your calendar, download and import the file.",
    ],
  ],
  [
    "请在 Kaitu.app 中移除已写入的日历事件",
    ["请在 Kaitu.app 中移除这条日程。", "Open Kaitu.app to remove this event."],
  ],
]);

export function CalendarPushResult({
  id,
  state,
  retry,
}: {
  id: string;
  state: CalendarPushSettings | null;
  retry: (id: string) => Promise<unknown>;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const receipt = state?.entries[id];
  if (!receipt)
    return state && !state.enabled ? (
      <span className={css.small}>{t("系统日历已关闭", "System calendar is off")}</span>
    ) : null;
  const reason = receipt.reason && receiptReasons.get(receipt.reason);
  const labels = {
    added: t("已加入『开图』日历", "Added to the Kaitu calendar"),
    file: t("已生成日历文件", "Calendar file ready"),
    deleted: t("已从日历删除", "Deleted from calendar"),
    removed: t("已移除日历安排", "Event removed"),
    error: t("日历操作失败", "Calendar action failed"),
  };
  return (
    <output className={css.stack}>
      <span>
        {receipt.status === "removed" && receipt.ics
          ? t("已生成取消日历文件", "Cancellation file ready")
          : labels[receipt.status]}
      </span>
      {receipt.reason && <span className={css.small}>{reason ? t(...reason) : receipt.reason}</span>}
      {receipt.ics && (
        <a
          className={css.link}
          download={`kaitu-block-${encodeURIComponent(id)}.ics`}
          href={`data:text/calendar;charset=utf-8,${encodeURIComponent(receipt.ics)}`}
        >
          {t("下载日历文件", "Download calendar file")}
        </a>
      )}
      {["file", "error"].includes(receipt.status) && (
        <button
          type="button"
          className={css.link}
          disabled={busy || (!state?.enabled && receipt.status !== "error")}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await retry(id);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("重试日历操作", "Retry calendar action")}
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </output>
  );
}

export function CalendarSlotForm({
  date,
  start = "",
  end = "",
  save,
  close,
}: {
  date: string;
  start?: string;
  end?: string;
  save: (start: string, end: string) => Promise<unknown>;
  close: () => void;
}) {
  const t = useT();
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className={`${css.card} ${css["sub-form"]}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
          event.preventDefault();
          close();
        }
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          await save(from, to);
          close();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <b>
        {t("安排时间段", "Schedule a time")} · {date}
      </b>
      <div className={css.fields}>
        <label>
          {t("开始时间", "Start time")}
          <input
            type="time"
            required
            // biome-ignore lint/a11y/noAutofocus: 点开安排时间段后直接聚焦开始时间。
            autoFocus
            value={from}
            onChange={(event) => {
              const nextFrom = event.target.value;
              setFrom(nextFrom);
              if (nextFrom && !to) {
                const [hh = "0", mm = "00"] = nextFrom.split(":");
                const nextHour = Number(hh) + 1;
                setTo(nextHour >= 24 ? "23:59" : `${String(nextHour).padStart(2, "0")}:${mm}`);
              }
            }}
          />
        </label>
        <label>
          {t("结束时间", "End time")}
          <input type="time" required value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className={`${css.btn} ${css["btn-primary"]}`} disabled={busy}>
        {t("确认时间段", "Confirm time")}
      </button>
      <button type="button" className={css.link} disabled={busy} onClick={close}>
        {t("取消", "Cancel")}
      </button>
    </form>
  );
}
