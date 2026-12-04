import type { HomeState, HomeThread } from "@kaitu/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PlanDetails, type ReadPlanOriginal } from "./PlanReading.js";
import css from "./Prototype.module.css";
import styles from "./TodayPage.module.css";
import { useLocale, useT } from "./i18n.js";
import {
  englishUnit,
  todayMetricEnglish,
  todayNumber,
  todayProjectDate,
  todayResultError,
} from "./next-presentation.js";
import { planHeadline } from "./plan-reading.js";

import {
  type ResultTransport,
  type Step,
  type TodayBoardSession,
  createTodayBoardSession,
  resultId,
} from "./result-session.js";
export { createTodayBoardSession, type TodayBoardSession } from "./result-session.js";

/** The home projection can fail before the rest of the overview has loaded. */
export function TodayLoadError({ error, library }: { error: string; library: () => void }) {
  const t = useT();
  const locale = useLocale();
  const messages: Record<string, string> = {
    首页组件缺失: t("首页组件缺失，请重新打开开图。", "Today is unavailable. Reopen Kaitu."),
    首页读取失败: t("首页读取失败", "Couldn’t load Today"),
    首页读取超时: t("首页读取超时", "Loading Today timed out"),
    首页读取中断: t("首页读取中断", "Loading Today was interrupted"),
    首页连接中断: t("首页连接中断", "Lost the connection to Today"),
  };
  return (
    <section className={styles.actionCard}>
      <p role="alert">{messages[error] ?? todayResultError(error, locale)}</p>
      <button type="button" className={css.btn} onClick={library}>
        {t("打开资料", "Open Library")}
      </button>
    </section>
  );
}

export function TodayBoard({
  data,
  resultAction,
  openProject,
  openGoal,
  readOriginal,
  library,
  begin,
  ask,
  canAsk,

  busy,
  session,
}: {
  data: HomeState;
  session?: TodayBoardSession;
  resultAction?: ResultTransport;
  openProject: (id: string) => void;
  openGoal?: (id: string) => void;
  readOriginal?: ReadPlanOriginal;
  library: () => void;
  begin?: () => void;
  ask: (text: string) => void;
  canAsk: boolean;

  busy: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const threads = data.data?.threads ?? [];
  const steps: Step[] =
    data.data?.steps ??
    threads.flatMap((thread) =>
      thread.next ? [{ ...thread.next, key: thread.key, parent: thread.title }] : [],
    );
  const localSession = useRef(session ?? createTodayBoardSession());
  const board = session ?? localSession.current;
  const { selected, showLatest, drafts, pending, error, receipt } = useSyncExternalStore(
    board.subscribe,
    board.read,
  );
  const canEdit = !!resultAction && !pending;
  const setSelected = (value: string | undefined) => board.set("selected", value);
  const setDrafts = (
    value: Record<string, string> | ((current: Record<string, string>) => Record<string, string>),
  ) => board.set("drafts", value);
  const setError = (value: string) => board.set("error", value);
  const setReceipt = () => board.expire();
  const [review, setReview] = useState(false);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const decided =
    receipt?.request.op === "adopt_task" || receipt?.request.op === "cancel_task"
      ? receipt.step.id
      : undefined;
  const preview = (data.data?.pending ?? []).filter((item) => item.id !== decided);
  const suggestions = data.presentation?.proposedTasks?.filter((item) => item.id !== decided) ?? preview;
  const hasMoreSuggestions = suggestions.length > preview.length;
  const field = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const operation = board.operation;
  const focus =
    (!showLatest ? operation.current?.step : undefined) ??
    steps.find((step) => step.key === selected) ??
    steps[0];
  const shown = receipt?.step ?? focus;
  const shownThread = shown
    ? threads.find((thread) => thread.next?.id === shown.id && thread.next.file === shown.file)
    : undefined;
  const shownContext = data.data?.steps?.find((step) => step.key === shown?.key)?.context;
  const result =
    (!showLatest ? operation.current?.text : undefined) ?? (focus ? (drafts[focus.key] ?? "") : "");
  const results = data.data?.results;
  const today = data.data?.today ?? "";
  const days = today
    ? Array.from({ length: 7 }, (_, index) =>
        new Date(Date.parse(`${today}T12:00:00Z`) - (6 - index) * 86400000).toISOString().slice(0, 10),
      )
    : [];
  const resultDays = new Set(
    results
      ?.filter((item) => item.by === "user" || (item.file !== "task" && item.by === "unknown"))
      .map((item) => item.date),
  );
  const activityDays = data.data?.resultActivityDays;
  const openThread = (thread: HomeThread) =>
    thread.kind === "project"
      ? openProject(thread.id)
      : thread.kind === "goal" && openGoal
        ? openGoal(thread.id)
        : library();
  useEffect(() => {
    if (typeof window === "undefined") return;
    const focusCurrent = () => {
      field.current?.focus();
    };
    window.addEventListener("kaitu:complete-current", focusCurrent);
    return () => window.removeEventListener("kaitu:complete-current", focusCurrent);
  }, []);
  const finish = async () => {
    if (!canEdit) return;
    if (operation.current) return board.send(resultAction);
    if (!focus?.precondition || !focus.file) return;
    if (/[\r\n\u2028\u2029]/u.test(result) || Array.from(result).length > 2000) {
      setError(t("结果限一行，最多 2000 字。", "Use one line of up to 2,000 characters."));
      return;
    }
    await board.send(resultAction, {
      step: focus,
      text: result,
      request: {
        client_id: resultId(),
        op: "complete_next_result",
        args: {
          file: focus.file,
          id: focus.id,
          result_text: result,
          ...(focus.precondition.kind === "task"
            ? { expected_rev: focus.precondition.expectedRev }
            : { expected_next: { ...focus.precondition.expectedNext } }),
        },
      },
    });
  };
  const decide = (item: NonNullable<HomeState["data"]>["pending"][number], adopt: boolean) =>
    board.send(resultAction, {
      step: {
        id: item.id,
        key: `task:${item.id}`,
        file: "task",
        title: item.title,
        parent: t("AI 建议", "AI suggestion"),
        due: null,
        precondition: { kind: "task", expectedRev: item.rev },
      },
      text: adopt ? t("已采纳", "Adopted") : t("已忽略", "Dismissed"),
      request: {
        client_id: resultId(),
        op: adopt ? "adopt_task" : "cancel_task",
        args: { id: item.id, expected_rev: item.rev },
      },
    });
  const reverse = () => board.undo(resultAction);
  return (
    <div className={styles.todayBoard}>
      {today && (
        <button
          type="button"
          className={styles.resultWeek}
          aria-label={t(
            `近 7 天有结果的天数：${activityDays ?? "未知"}，打开近期回顾`,
            `Days with results in the past seven days: ${activityDays ?? "unknown"}. Open review`,
          )}
          aria-expanded={review}
          onClick={() => setReview(!review)}
        >
          <span>{t("7 天", "Days with results")}</span>
          {days.map((day) => (
            <i key={day} title={day} data-result={resultDays.has(day)} data-today={day === today} />
          ))}
          <b>{t(String(activityDays ?? "—"), `${activityDays ?? "—"} of 7`)}</b>
        </button>
      )}
      {today && review && (
        <section className={styles.weekReview} aria-label={t("近期回顾", "Recent review")}>
          <div className={styles.sectionHeading}>
            <h2>{t("近 7 天的结果", "Results in the past seven days")}</h2>
            <button type="button" className={css.link} onClick={() => setReview(false)}>
              {t("收起", "Close")}
            </button>
          </div>
          {!results?.length && (
            <p>{results ? t("还没有记下结果", "No results recorded yet") : t("正在读取…", "Loading…")}</p>
          )}
          {results?.map((item) => (
            <article key={`${item.file}:${item.id}:${item.at}`}>
              <time dateTime={item.at}>{todayProjectDate(item.date, today, locale)}</time>
              <strong>{item.title}</strong>
              <p style={{ whiteSpace: "pre-wrap" }}>{item.text}</p>
            </article>
          ))}
        </section>
      )}
      {showLatest && operation.current && (
        <section className={styles.stepList} aria-label={t("上次结果待核实", "Previous result unconfirmed")}>
          <strong>{planHeadline(operation.current.step.title)}</strong>
          <button type="button" className={css.btn} disabled={!canEdit} onClick={() => void finish()}>
            {t("核对上次结果", "Check previous result")}
          </button>
        </section>
      )}
      {shown ? (
        <section
          className={styles.actionCard}
          data-done={receipt?.request.op === "complete_next_result"}
          aria-label={t("当前事项", "Current step")}
        >
          <div className={styles.actionMeta}>
            <span>{planHeadline(shown.parent, 48)}</span>
            {shown.due && <time dateTime={shown.due}>{shown.due}</time>}
          </div>
          <h2>
            <mark>{planHeadline(shown.title, 72)}</mark>
          </h2>
          {receipt ? (
            <div className={styles.completionReceipt} aria-live="polite">
              <span>{receipt.text || t("已完成", "Completed")}</span>
              <button type="button" className={css.btn} disabled={!canEdit} onClick={() => void reverse()}>
                {t("撤销", "Undo")}
              </button>
              <button type="button" className={css.link} onClick={() => setReceipt()}>
                {t("下一件", "Next")}
              </button>
            </div>
          ) : (
            <>
              {shown.file && shown.precondition ? (
                <form
                  className={styles.resultForm}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!composing.current) void finish();
                  }}
                >
                  {/[\r\n\u2028\u2029]/u.test(result) ? (
                    <textarea
                      aria-label={t("结果", "Result")}
                      value={result}
                      disabled={!canEdit || !!operation.current}
                      onChange={(event) => {
                        if (focus) setDrafts((current) => ({ ...current, [focus.key]: event.target.value }));
                      }}
                    />
                  ) : (
                    <input
                      ref={field}
                      onCompositionStart={() => {
                        composing.current = true;
                      }}
                      onCompositionEnd={() => {
                        composing.current = false;
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          (event.nativeEvent.isComposing ||
                            event.repeat ||
                            event.metaKey ||
                            event.ctrlKey ||
                            event.altKey ||
                            event.shiftKey)
                        )
                          event.preventDefault();
                      }}
                      onPaste={(event) => {
                        const pasted = event.clipboardData.getData("text");
                        if (/[\r\n\u2028\u2029]/u.test(pasted) && focus) {
                          event.preventDefault();
                          const input = event.currentTarget;
                          const value =
                            result.slice(0, input.selectionStart ?? result.length) +
                            pasted +
                            result.slice(input.selectionEnd ?? result.length);
                          setDrafts((current) => ({ ...current, [focus.key]: value }));
                          setError(t("结果限一行。", "Use one line for the result."));
                        }
                      }}
                      aria-label={t("结果", "Result")}
                      placeholder={t("结果", "Result")}
                      value={result}
                      disabled={!canEdit || !!operation.current}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (focus) setDrafts((current) => ({ ...current, [focus.key]: value }));
                      }}
                    />
                  )}
                  <button
                    className={`${css.btn} ${css["btn-strong"]}`}
                    disabled={!canEdit || (showLatest && !!operation.current)}
                    type="submit"
                  >
                    {pending
                      ? t("正在保存…", "Saving…")
                      : operation.current
                        ? t("重试", "Retry")
                        : t("完成", "Done")}{" "}
                    ↩
                  </button>
                </form>
              ) : null}
              {canAsk && (
                <button
                  type="button"
                  className={styles.askSoft}
                  onClick={() =>
                    ask(
                      t(
                        `帮我推进「${shown.title}」。先读相关资料。`,
                        `Help me move “${shown.title}” forward. Read related notes first.`,
                      ),
                    )
                  }
                >
                  {t("问问", "Ask")}
                </button>
              )}
            </>
          )}
          <PlanDetails
            key={shown.key}
            goal={shown.parent}
            step={shown.title}
            goalSource={shownThread?.kind === "goal" ? `me/goals.json#${shownThread.id}` : shownThread?.file}
            source={
              shownContext?.source ??
              (shown.file && shown.file !== "task" ? `${shown.file}#${shown.id}` : undefined)
            }
            current={shownContext?.current}
            captureSource={shownContext?.captureSource}
            readOriginal={readOriginal}
          />
        </section>
      ) : data.error ? null : (
        <section className={styles.actionCard}>
          <h2>{data.loading ? t("正在读取…", "Loading…") : t("暂无下一步", "No next step yet")}</h2>
          <button type="button" className={css.btn} onClick={begin ?? library}>
            {begin ? t("设定目标", "Set a goal") : t("打开资料", "Open Library")}
          </button>
        </section>
      )}
      {error && (
        <div role="alert" className={css.error}>
          <p>{todayResultError(error, locale)}</p>
          {operation.current && !pending && (
            <button
              type="button"
              className={css.link}
              onClick={() => {
                board.set("showLatest", true);
                setSelected(undefined);
                setError("");
              }}
            >
              {t("查看最新事项", "View latest steps")}
            </button>
          )}
        </div>
      )}
      {(steps.length > 1 || !!data.data?.pending.length) && (
        <section className={styles.stepList} aria-label={t("接下来", "Up next")}>
          {steps
            .filter((step) => step.key !== shown?.key)
            .slice(0, 2)
            .map((step) => (
              <div className={styles.stepRow} key={step.key}>
                <button
                  type="button"
                  className={styles.stepCircle}
                  disabled={!canEdit}
                  aria-label={t(`完成并记结果：${step.title}`, `Complete and record result: ${step.title}`)}
                  onClick={() => {
                    setSelected(step.key);
                    if (operation.current) board.set("showLatest", true);
                    setReceipt();
                    requestAnimationFrame(() => field.current?.focus());
                  }}
                />
                <button
                  type="button"
                  className={styles.stepTitle}
                  disabled={!canEdit}
                  onClick={() => {
                    setSelected(step.key);
                    if (operation.current) board.set("showLatest", true);
                    setReceipt();
                  }}
                >
                  {planHeadline(step.title)}
                </button>
                <span>{planHeadline(step.parent, 35)}</span>
                {step.due && <time data-overdue={step.due < today}>{step.due}</time>}
              </div>
            ))}
          {hasMoreSuggestions && (
            <button
              type="button"
              className={css.link}
              aria-expanded={showAllSuggestions}
              onClick={() => setShowAllSuggestions(!showAllSuggestions)}
            >
              {showAllSuggestions
                ? t("收起建议", "Show fewer suggestions")
                : t(`全部建议（${suggestions.length}）`, `All suggestions (${suggestions.length})`)}
            </button>
          )}
          {(showAllSuggestions && hasMoreSuggestions ? suggestions : preview).map((item) => (
            <div className={styles.stepRow} key={item.id}>
              <span aria-hidden="true">✎</span>
              <span className={styles.stepTitle}>{item.title}</span>
              <small>{t("AI 建议", "AI suggestion")}</small>
              <button
                type="button"
                className={css.btn}
                disabled={busy || !canEdit || !!operation.current}
                onClick={() => void decide(item, true)}
              >
                {t("采纳", "Adopt")}
              </button>
              <button
                type="button"
                className={css.link}
                disabled={busy || !canEdit || !!operation.current}
                aria-label={t(`不要这条建议：${item.title}`, `Dismiss suggestion: ${item.title}`)}
                onClick={() => void decide(item, false)}
              >
                ×
              </button>
            </div>
          ))}
        </section>
      )}
      {data.data?.handoffDecisions && (
        <section className={styles.weekReview} aria-label={t("需要你决定", "Needs your decision")}>
          <div className={styles.sectionHeading}>
            <h2>{t("需要你决定", "Needs your decision")}</h2>
          </div>
          <ul>
            {data.data.handoffDecisions.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <small>{data.data.handoffDecisions.file}</small>
        </section>
      )}
      {threads.length > 0 && (
        <section className={styles.threadLinks} aria-label={t("接着上次", "Continue")}>
          {threads.slice(0, 3).map((thread) => (
            <button
              type="button"
              key={thread.key}
              aria-label={t(`打开${thread.title}`, `Open ${thread.title}`)}
              onClick={() => openThread(thread)}
            >
              <strong>{planHeadline(thread.title, 54)}</strong>
              {thread.next ? (
                <span>
                  {t("下一步：", "Next: ")}
                  {planHeadline(thread.next.title)}
                </span>
              ) : (
                thread.last && <span>{planHeadline(thread.last.text)}</span>
              )}
              {thread.resultCount !== null && (
                <small>
                  {t(
                    `${thread.resultCount} 条结果`,
                    `${thread.resultCount} ${englishUnit(thread.resultCount, "result")}`,
                  )}
                </small>
              )}
            </button>
          ))}
        </section>
      )}
      {!!data.data?.traces.length && (
        <section className={styles.traceCards} aria-label={t("最近的痕迹", "Recent traces")}>
          {data.data.traces.slice(0, 3).map((trace) => {
            const metric =
              locale === "en" && trace.kind === "metric"
                ? todayMetricEnglish[trace.key.slice("metric:".length)]
                : undefined;
            const unit =
              trace.kind === "project-metric" && trace.unit === "words"
                ? t("字", "words")
                : trace.kind === "project-metric" && trace.unit === "commits"
                  ? t("次提交", "commits")
                  : (metric?.unit ?? trace.unit);
            return (
              <article key={trace.key}>
                <strong>
                  {metric?.label ?? trace.label}
                  {trace.value !== null
                    ? ` ${trace.estimated ? "≈" : ""}${todayNumber(trace.value, locale)}${unit ? ` ${unit}` : ""}`
                    : ""}
                </strong>
                <time dateTime={trace.date}>{todayProjectDate(trace.date, today, locale)}</time>
              </article>
            );
          })}
        </section>
      )}
      {data.error && <TodayLoadError error={data.error} library={library} />}
    </div>
  );
}
