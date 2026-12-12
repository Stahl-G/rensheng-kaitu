import type {
  OnboardingAi,
  OnboardingChoices,
  OnboardingStart,
  OnboardingStatus,
  OnboardingTarget,
} from "@kaitu/core";
import { useEffect, useRef, useState } from "react";
import css from "./Onboarding.module.css";
import { OnboardingMatter } from "./OnboardingMatter.js";
import { OnboardingFileImport, OnboardingSetup } from "./OnboardingSources.js";
import type { PersonalServices } from "./PersonalPages.js";
import v2 from "./Prototype.module.css";
import { StorageChoice, type StorageInfo } from "./StorageChoice.js";
import { TodayStart } from "./TodayPage.js";
import { useLocale, useT } from "./i18n.js";
import type { OnboardingServices } from "./onboarding-services.js";

export interface MemoryImportReceipt {
  rows: { id: string; text: string }[];
  choicesError?: string;
}

type Destination = "today" | "ask" | "connections" | "profile";
type Panel = "apple-health" | "chatgpt-conversations" | "projects" | "news";
interface Props
  extends OnboardingServices,
    Pick<PersonalServices, "loadSettings" | "moveStorage" | "pickStorageFolder" | "workspaceBackup"> {
  status: OnboardingStatus;
  step: number;
  active: boolean;
  builtin: boolean;
  initialSource?: string;
  initialText?: string;
  workspaceRoot?: string;
  setStep: (step: number) => void;
  onStatus: (status: OnboardingStatus) => void;
  refresh: () => Promise<void>;
  onComplete: (destination: Destination, receipt?: MemoryImportReceipt) => void;
  openSource: (source: string) => void;
  onPrompt: (text: string) => void;
}
const primary = `${v2.btn} ${v2["btn-primary"]}`;
const quiet = `${v2.btn} ${v2["btn-quiet"]}`;
const focusHeading = (element: HTMLHeadingElement | null) => element?.focus();
/** 主动打开存放位置时使用；引导里其他步骤的编号不变。 */
export const STORAGE_STEP = 6;

export function OnboardingPage(props: Props) {
  const t = useT();
  const locale = useLocale();
  const { status, step } = props;
  const { content, choices } = status;
  const [matterText, setMatterText] = useState(props.initialText ?? "");
  const [confirmedGoal, setConfirmedGoal] = useState<string>();
  const [entry, setEntry] = useState<"matter" | "memory">("matter");
  const memoryMode = step === 5 || (step === 1 && entry === "memory");
  const warmup = useRef<{ id: string; registered: Promise<unknown>; input: () => void }>();
  const shouldWarm = props.active && props.builtin && (step === 0 || (step === 1 && entry === "matter"));
  const { onboardingWarmup, workspaceRoot } = props;
  useEffect(() => {
    if (!shouldWarm || !onboardingWarmup || !workspaceRoot) return;
    const id = crypto.randomUUID();
    let ready = false;
    let closed = false;
    let lastInputAt: number | undefined;
    let nextInputAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reportInput = () => {
      timer = undefined;
      if (closed || lastInputAt === undefined) return;
      const now = performance.now();
      if (now < nextInputAt) {
        timer = setTimeout(reportInput, nextInputAt - now);
        return;
      }
      const idleMs = now - lastInputAt;
      lastInputAt = undefined;
      nextInputAt = now + 60_000;
      void onboardingWarmup("input", id, idleMs).catch(() => {});
    };
    const registered = onboardingWarmup("open", id)
      .catch(() => {})
      .then(() => {
        ready = true;
        reportInput();
      });
    warmup.current = {
      id,
      registered,
      input: () => {
        lastInputAt = performance.now();
        if (ready && timer === undefined) reportInput();
      },
    };
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      void registered.then(() => onboardingWarmup("close", id)).catch(() => {});
    };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      warmup.current = undefined;
      close();
    };
  }, [shouldWarm, onboardingWarmup, workspaceRoot]);
  const keepWarm = () => warmup.current?.input();
  const firstAi = content.ais.find((ai) => ai.id === choices?.memoryAi) ?? content.ais[0];
  const [ai, setAi] = useState(firstAi?.id ?? "chatgpt");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<Props["previewOnboardingMemory"]>> | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [targets, setTargets] = useState<Record<string, OnboardingTarget>>({});
  const [starts, setStarts] = useState<OnboardingStart[]>(choices?.starts ?? []);
  const [aiChoice, setAiChoice] = useState(
    !props.builtin && choices?.aiChoice === "builtin"
      ? "mine"
      : (choices?.aiChoice ?? (props.builtin ? "builtin" : "mine")),
  );
  const [panel, setPanel] = useState<Panel | null>(
    props.initialSource === "health"
      ? "apple-health"
      : props.initialSource === "projects" || props.initialSource === "news"
        ? props.initialSource
        : null,
  );
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  useEffect(() => {
    if (step !== STORAGE_STEP) return;
    void props
      .loadSettings()
      .then((settings) => setStorage({ ...settings.storage, github: !!settings.backup.connection }))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [step, props.loadSettings]);
  const [error, setError] = useState("");
  const [copyState, setCopyState] = useState("");
  const prompt = useRef<HTMLPreElement>(null);
  const token = useRef<string | null>(null);
  const confirming = useRef(false);
  const alive = useRef(true);
  const aiInfo = content.ais.find((item) => item.id === ai) ?? firstAi;
  const groups = new Map<string, NonNullable<typeof preview>["candidates"]>();
  for (const candidate of preview?.candidates ?? []) {
    groups.set(candidate.category, [...(groups.get(candidate.category) ?? []), candidate]);
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (token.current && !confirming.current) void props.cancelOnboarding(token.current).catch(() => {});
    };
  }, [props.cancelOnboarding]);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const save = async (input: OnboardingChoices) => {
    const result = await props.chooseOnboarding(input);
    if (alive.current) props.onStatus(result.status);
  };
  const skip = (ids: string[], value: boolean) => {
    const next = new Set(status.choices?.skipped ?? []);
    for (const id of ids) {
      if (value) next.add(id as NonNullable<OnboardingChoices["skipped"]>[number]);
      else next.delete(id as NonNullable<OnboardingChoices["skipped"]>[number]);
    }
    return [...next];
  };
  const clearPreview = async () => {
    if (token.current) await props.cancelOnboarding(token.current);
    token.current = null;
    setPreview(null);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content.prompt);
      setCopyState(t("已复制", "Copied"));
    } catch {
      if (prompt.current) {
        const range = document.createRange();
        range.selectNodeContents(prompt.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        prompt.current.focus();
      }
      setCopyState(t("已选中提示词，请复制", "Prompt selected. Copy it now"));
    }
  };
  const move = (nextStep: number) => {
    if (nextStep === 0) setConfirmedGoal(undefined);
    if (alive.current) props.setStep(nextStep);
  };
  const memoryReturn = props.initialSource === "profile" ? "profile" : "today";
  const finish = (destination: Destination, receipt?: MemoryImportReceipt) => {
    if (alive.current) props.onComplete(destination, receipt);
  };
  const next = async () => {
    if (memoryMode) {
      if (!preview) {
        const result = await props.previewOnboardingMemory(text, ai as OnboardingAi, locale);
        token.current = result.token;
        if (!alive.current) {
          await props.cancelOnboarding(result.token);
          return;
        }
        setPreview(result);
        setSelected(result.candidates.map((candidate) => candidate.id));
        setTargets(
          Object.fromEntries(result.candidates.map((candidate) => [candidate.id, candidate.target])),
        );
      } else {
        confirming.current = true;
        let rows: MemoryImportReceipt["rows"];
        try {
          const result = await props.confirmOnboardingMemory(
            preview.token,
            selected,
            Object.fromEntries(Object.entries(targets).filter(([id]) => selected.includes(id))),
          );
          const ids = new Set(result.savedIds);
          rows = preview.candidates
            .filter((entry) => ids.has(entry.id))
            .map(({ id, text }) => ({ id, text }));
          token.current = null;
          setPreview(null);
        } finally {
          confirming.current = false;
        }
        // These preferences are separate from the committed records. Never ask to import them again.
        try {
          await save({ memoryAi: ai as OnboardingAi, skipped: skip(["memory"], false) });
          finish(memoryReturn, { rows });
        } catch (err) {
          finish(memoryReturn, { rows, choicesError: err instanceof Error ? err.message : String(err) });
        }
      }
    } else if (step === 2) {
      await save({ starts });
      finish("today");
    } else if (step === 3) {
      setPanel(null);
      finish("today");
    } else {
      const choice = !props.builtin && aiChoice === "builtin" ? "mine" : aiChoice;
      await save({ seen: true, aiChoice: choice, skipped: skip(["ai"], choice === "none") });
      finish(choice === "builtin" ? "ask" : choice === "mine" ? "connections" : "today");
    }
  };
  const skipStep = async () => {
    await clearPreview();
    await save({
      seen: true,
      ...(memoryMode ? { memoryAi: ai as OnboardingAi, skipped: skip(["memory"], true) } : {}),
      ...(step === 3
        ? {
            skipped: skip(
              status.sources.filter((source) => !source.done).map((source) => source.id),
              true,
            ),
          }
        : {}),
      ...(step === 4 ? { aiChoice: "none", skipped: skip(["ai"], true) } : {}),
    });
    finish(memoryMode ? memoryReturn : "today");
  };
  const back = async () => {
    setError("");
    if (panel) setPanel(null);
    else if (preview) await clearPreview();
    else if (step >= 2) finish("today");
    else move(0);
  };
  const open = (source: string) => {
    if (source === "health") setPanel("apple-health");
    else if (source === "projects" || source === "news") setPanel(source);
    else props.openSource(source);
  };
  const footer = (label: string, skipLabel: string, disabled = false) => (
    <div className={css.footer}>
      {step === 1 ? (
        <button type="button" className={quiet} disabled={busy} onClick={() => void run(back)}>
          {t("上一步", "Back")}
        </button>
      ) : (
        <span />
      )}
      <div className={css.footerActions}>
        <button type="button" className={v2.link} disabled={busy} onClick={() => void run(skipStep)}>
          {skipLabel}
        </button>
        <button type="button" className={primary} disabled={busy || disabled} onClick={() => void run(next)}>
          {busy ? t("处理中…", "Working…") : label}
        </button>
      </div>
    </div>
  );
  if (step === STORAGE_STEP)
    return (
      <section className={`${v2.welcome} ${css.welcome}`} aria-label={t("资料放哪", "Where your notes live")}>
        <h1 ref={focusHeading} tabIndex={-1}>
          {t("资料放哪", "Where your notes live")}
        </h1>
        {error && (
          <p role="alert" className={v2.error}>
            {error}
          </p>
        )}
        {storage ? (
          <StorageChoice
            storage={storage}
            moveStorage={props.moveStorage}
            workspaceBackup={props.workspaceBackup}
            pickStorageFolder={props.pickStorageFolder}
            submitLabel={t("下一步", "Next")}
            onDone={async (moved, github, opened) => {
              const firstRun = status.checklist.completed === 0;
              await save({ storage: true });
              if (moved) await props.refresh();
              // GitHub 同步在「AI 与连接」里建库或连接已有仓库。
              if (github) finish("connections");
              // 打开的是已有资料：回到今天看它的下一步，不再从头引导。
              else if (firstRun && !opened) move(1);
              else finish("today");
            }}
          />
        ) : (
          !error && <p className={v2.small}>{t("正在读取…", "Loading…")}</p>
        )}
        <p className={v2.small}>
          <button type="button" className={v2.link} onClick={() => finish("connections")}>
            {t("从 GitHub 仓库恢复", "Restore from GitHub")}
          </button>
        </p>
        <div className={css.footer}>
          <button type="button" className={quiet} onClick={() => move(0)}>
            {t("上一步", "Back")}
          </button>
        </div>
      </section>
    );
  if (step === 0)
    return (
      <div style={{ display: "contents" }} onInputCapture={keepWarm}>
        <TodayStart
          workspaceRoot={props.workspaceRoot}
          status={status}
          connect={() => move(4)}
          storage={() => move(STORAGE_STEP)}
          busy={busy}
          start={(text) => {
            setMatterText(text);
            setConfirmedGoal(text);
            setEntry("matter");
            void run(async () => {
              const pending =
                !status.hasUserData && !status.checklist.items.find((i) => i.id === "storage")?.done;
              await save({ seen: true, ...(pending ? { storage: false } : {}) });
              move(1);
            });
          }}
          memory={() => {
            setEntry("memory");
            move(5);
          }}
        />
        {error && (
          <p role="alert" className={v2.error}>
            {error}
          </p>
        )}
        <button type="button" className={v2.link} disabled={busy} onClick={() => void run(skipStep)}>
          {t("先随便看看", "Look around first")}
        </button>
      </div>
    );
  return (
    <section
      onInputCapture={keepWarm}
      className={`${css.flow} ${v2.card}`}
      aria-label={t("开始使用", "Get started")}
      aria-busy={busy}
    >
      {step >= 2 && (
        <button
          type="button"
          className={v2.link}
          disabled={busy}
          onClick={() => finish(props.initialSource === "profile" ? "profile" : "today")}
        >
          {props.initialSource === "profile"
            ? t("← 回到个人档案", "← Back to profile")
            : t("← 回到今天", "← Back to Today")}
        </button>
      )}
      {step === 1 && (
        <div className={css.entryTabs} role="tablist" aria-label={t("从哪里开始", "Where to start")}>
          <button
            type="button"
            role="tab"
            aria-selected={entry === "matter"}
            disabled={busy}
            onClick={() => setEntry("matter")}
          >
            {content.matter.entry}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={entry === "memory"}
            disabled={busy}
            onClick={() => setEntry("memory")}
          >
            {t("从常用的 AI 搬来记忆", "Bring memories from your AI")}
          </button>
        </div>
      )}
      {step === 1 && entry === "matter" && (
        <>
          <OnboardingMatter
            {...props}
            onBusy={setBusy}
            organizeOnboardingMatter={async (source, locale) => {
              const current = warmup.current;
              await current?.registered;
              return props.organizeOnboardingMatter(source, locale, current?.id);
            }}
            initial={confirmedGoal === undefined ? status.draft : null}
            initialText={matterText}
            initialGoal={confirmedGoal}
            content={content.matter}
            onDone={async () => {
              await save({ seen: true });
              await props.refresh();
              finish("today");
            }}
          />
          <div className={css.footer}>
            <button type="button" className={quiet} disabled={busy} onClick={() => move(0)}>
              {t("上一步", "Back")}
            </button>
            <button type="button" className={v2.link} disabled={busy} onClick={() => void run(skipStep)}>
              {t("先随便看看", "Look around first")}
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className={v2.error}>
          {error}
        </p>
      )}
      {memoryMode && (
        <>
          <h1 className={css.title} key={`${step}-${!!preview}`} ref={focusHeading} tabIndex={-1}>
            {preview
              ? t(
                  `${aiInfo?.name} · 导入预览（${preview.candidates.length}）`,
                  `${aiInfo?.name} · Import preview (${preview.candidates.length})`,
                )
              : t("导入 AI 记忆", "Import AI memories")}
          </h1>
          {panel === "chatgpt-conversations" ? (
            <OnboardingFileImport
              {...props}
              source={panel}
              onDone={async () => {
                setPanel(null);
                await props.refresh();
              }}
              onClose={() => setPanel(null)}
            />
          ) : preview ? (
            <div className={css.groups}>
              {!preview.candidates.length && <p className={v2.small}>{t("没有新条目", "No new items")}</p>}
              {[...groups].map(([category, candidates]) => (
                <section className={css.group} key={category}>
                  <h2 className={v2.eyebrow}>{category}</h2>
                  {candidates.map((candidate) => (
                    <label className={css.memory} key={candidate.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(candidate.id)}
                        disabled={busy}
                        onChange={(event) =>
                          setSelected((current) =>
                            event.target.checked
                              ? [...current, candidate.id]
                              : current.filter((id) => id !== candidate.id),
                          )
                        }
                      />
                      <span>
                        {candidate.content}
                        {candidate.when && <span className={v2.small}> · {candidate.when}</span>}
                        {candidate.raw && (
                          <span className={css.raw}>
                            {t("格式没对上，原样保留", "Kept as is; the format didn't match")}
                          </span>
                        )}
                      </span>
                      {candidate.target !== "memory" && (
                        <select
                          className={css.target}
                          aria-label={t("放到哪里", "Where it goes")}
                          value={targets[candidate.id] ?? candidate.target}
                          disabled={busy || !selected.includes(candidate.id)}
                          onChange={(event) =>
                            setTargets((current) => ({
                              ...current,
                              [candidate.id]: event.target.value as OnboardingTarget,
                            }))
                          }
                        >
                          <option value="goal">{t("设为目标", "Make it a goal")}</option>
                          <option value="project">{t("建为在做的事", "Make it a project")}</option>
                          <option value="direction">{t("放进在探索的方向", "Add as a direction")}</option>
                          <option value="memory">{t("只记作记忆", "Keep as a memory")}</option>
                        </select>
                      )}
                    </label>
                  ))}
                </section>
              ))}
            </div>
          ) : (
            <>
              <fieldset className={css.ais} disabled={busy}>
                <legend className={v2.sr}>{t("你最常用的 AI", "The AI you use most")}</legend>
                {content.ais.map((item) => (
                  <label key={item.id} data-checked={ai === item.id}>
                    <input
                      type="radio"
                      name="memory-ai"
                      value={item.id}
                      checked={ai === item.id}
                      onChange={() => setAi(item.id)}
                    />
                    <span>{item.name}</span>
                  </label>
                ))}
              </fieldset>
              <div className={css.instruction}>
                <span className={css.number}>1</span>
                <div className={css.instructionBody}>
                  <b>
                    {aiInfo?.id === "other"
                      ? t("复制提示词，发给你的 AI", "Copy the prompt and send it to your AI")
                      : t(
                          `复制提示词，发给 ${aiInfo?.name}`,
                          `Copy the prompt and send it to ${aiInfo?.name}`,
                        )}
                  </b>
                  <div className={css.prompt}>
                    <pre ref={prompt} tabIndex={-1} aria-label={t("记忆导出提示词", "Memory export prompt")}>
                      {content.prompt}
                    </pre>
                    <button type="button" className={quiet} onClick={() => void copy()}>
                      {t("复制", "Copy")}
                    </button>
                  </div>
                  {copyState && <output className={v2.small}>{copyState}</output>}
                  {aiInfo?.hint && <span className={v2.small}>{aiInfo.hint}</span>}
                </div>
              </div>
              <div className={css.instruction}>
                <span className={css.number}>2</span>
                <div className={css.instructionBody}>
                  <label htmlFor="onboarding-memory">
                    <b>{t("把它的回答粘贴到这里", "Paste its answer here")}</b>
                  </label>
                  <textarea
                    id="onboarding-memory"
                    rows={7}
                    value={text}
                    disabled={busy}
                    onChange={(event) => setText(event.target.value)}
                    placeholder={t("[工作] 独立开发者……", "[Work] Indie developer…")}
                  />
                  <span className={v2.small}>
                    <button
                      type="button"
                      className={v2.link}
                      onClick={() => setPanel("chatgpt-conversations")}
                    >
                      {t("导入 ChatGPT 数据导出包", "Import a ChatGPT data export")}
                    </button>
                  </span>
                </div>
              </div>
            </>
          )}
          {!panel &&
            footer(
              preview
                ? selected.length
                  ? t(`保存所选（${selected.length}）`, `Save selected (${selected.length})`)
                  : t("完成", "Done")
                : t("预览导入", "Preview import"),
              t("暂不搬入", "Skip import"),
              !preview && !text.trim(),
            )}
        </>
      )}
      {step === 2 && (
        <>
          <h1 className={css.title} key={`${step}-${!!preview}`} ref={focusHeading} tabIndex={-1}>
            {t("你最想先管好哪几件事？", "What do you want to focus on first?")}
          </h1>
          <fieldset className={css.options} disabled={busy}>
            <legend className={v2.sr}>{t("先管哪些事情，可多选", "What to focus on; pick several")}</legend>
            {content.starts.map((item) => (
              <label
                className={css.option}
                key={item.id}
                data-checked={starts.includes(item.id as OnboardingStart)}
              >
                <input
                  type="checkbox"
                  checked={starts.includes(item.id as OnboardingStart)}
                  onChange={(event) =>
                    setStarts((current) =>
                      event.target.checked
                        ? [...current, item.id as OnboardingStart]
                        : current.filter((id) => id !== item.id),
                    )
                  }
                />
                <b>{item.title}</b>
              </label>
            ))}
          </fieldset>
          {footer(t("完成", "Done"), t("暂时不选", "Not now"))}
        </>
      )}
      {step === 3 && (
        <>
          <h1 className={css.title} key={`${step}-${!!preview}`} ref={focusHeading} tabIndex={-1}>
            {t("把数据接进来", "Connect your data")}
          </h1>
          <div className={css.sources}>
            {!status.sources.length && (
              <p className={v2.small}>{t("没有待连接的数据源", "No sources to connect")}</p>
            )}
            {status.sources.map((source) => {
              const item = source;
              return (
                <div className={css.source} key={source.id}>
                  <div className={css.sourceText}>
                    <b>{source.title}</b>
                    <span className={v2.small}>{source.description}</span>
                  </div>
                  {item?.done ? (
                    <span className={css.complete}>{t("已接上", "Connected")}</span>
                  ) : (
                    <>
                      {item?.skipped && <span className={v2.small}>{t("已跳过", "Skipped")}</span>}
                      <button
                        type="button"
                        className={quiet}
                        disabled={busy || !!panel}
                        onClick={() => open(source.id)}
                      >
                        {source.action}
                      </button>
                      <button
                        type="button"
                        className={v2.link}
                        disabled={busy || !!panel}
                        onClick={() => void run(() => save({ skipped: skip([source.id], !item?.skipped) }))}
                      >
                        {item?.skipped ? t("撤回跳过", "Undo skip") : t("跳过", "Skip")}
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {panel === "apple-health" && (
            <OnboardingFileImport
              {...props}
              source={panel}
              onDone={async () => {
                setPanel(null);
                await props.refresh();
              }}
              onClose={() => setPanel(null)}
            />
          )}
          {(panel === "projects" || panel === "news") && (
            <OnboardingSetup
              {...props}
              source={panel}
              onDone={async () => {
                setPanel(null);
                await props.refresh();
              }}
              onClose={() => setPanel(null)}
            />
          )}
          {!panel && footer(t("完成", "Done"), t("都先跳过", "Skip all for now"))}
        </>
      )}
      {step === 4 && (
        <>
          <h1 className={css.title} key={`${step}-${!!preview}`} ref={focusHeading} tabIndex={-1}>
            {t("选择 AI", "Choose an AI")}
          </h1>
          <fieldset className={css.options} disabled={busy}>
            <legend className={v2.sr}>{t("用哪个 AI", "Which AI")}</legend>
            {content.aiChoices
              .filter((item) => props.builtin || item.id !== "builtin")
              .map((item) => (
                <label className={css.option} key={item.id} data-checked={aiChoice === item.id}>
                  <input
                    type="radio"
                    name="onboarding-ai"
                    checked={aiChoice === item.id}
                    onChange={() => setAiChoice(item.id as NonNullable<OnboardingChoices["aiChoice"]>)}
                  />
                  <b>{item.title}</b>
                  <span>{item.description}</span>
                </label>
              ))}
          </fieldset>
          {footer(
            aiChoice === "none"
              ? t("完成", "Done")
              : aiChoice === "builtin"
                ? t("去填 API Key", "Add an API key")
                : t("去复制资料包", "Get the context pack"),
            t("先不用 AI，完成", "No AI for now"),
          )}
        </>
      )}
    </section>
  );
}
