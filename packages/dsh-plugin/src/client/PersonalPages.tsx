import type {
  AgentConnectionId,
  CalendarPushSettings,
  HandoverPack,
  OrganizerStatus,
  SyncProvider,
} from "@kaitu/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AutomationKey, AutomationSettings, SettingsData } from "../types.js";
import { AiSettings } from "./AiSettings.js";
import { CalendarPushResult, type CalendarPushServices } from "./CalendarPush.js";
import { type ChannelRequest, ChannelSettings } from "./ChannelSettings.js";
import { CloudOrganizer } from "./CloudOrganizer.js";
import { type FeatureUpdateRequest, FeatureUpdates } from "./FeatureUpdates.js";
import { HandoverPanel } from "./Handover.js";
import { MePage, type MePageProps } from "./MePage.js";
import { MediaLocation, type MediaServices } from "./MediaPreview.js";
import { type FileImportServices, OnboardingFileImport } from "./OnboardingSources.js";
import { PhoneChannels } from "./PhoneChannels.js";
import { type PluginRequest, Plugins } from "./Plugins.js";
import css from "./Prototype.module.css";
import settingsCss from "./SettingsPage.module.css";
import { PROVIDERS, StorageChoice } from "./StorageChoice.js";
import { WorkspaceBackup, type WorkspaceBackupRequest } from "./WorkspaceBackup.js";
import { aiHandover } from "./connections.js";
import dshBadge from "./dsh-badge.png";
import { type Locale, providerDisplayName, useT, versionText } from "./i18n.js";
import { call as readAiConnection } from "./useAiConnection.js";

function VersionList(props: {
  versions: SettingsData["versions"];
  locale: Locale;
  onRestore: (oid: string) => void;
  onMore: () => void;
}) {
  const t = useT();
  const rowHeight = 108;
  const viewport = useRef<HTMLElement>(null);
  const [start, setStart] = useState(0);
  const [height, setHeight] = useState(540);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const count = Math.ceil(height / rowHeight) + 2;
  const first = Math.min(start, Math.max(0, props.versions.length - count));
  return (
    <section
      ref={viewport}
      aria-label={t("版本历史", "Version history")}
      style={{ maxHeight: "min(60vh, 540px)", overflowY: "auto" }}
      onScroll={(event) => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        setStart(Math.max(0, Math.floor(scrollTop / rowHeight) - 1));
        if (scrollHeight - scrollTop - clientHeight < rowHeight * 3) props.onMore();
      }}
    >
      <div
        style={{
          paddingTop: first * rowHeight,
          paddingBottom: Math.max(0, props.versions.length - first - count) * rowHeight,
        }}
      >
        {props.versions.slice(first, first + count).map((version) => {
          const title = versionText(version.message, props.locale);
          return (
            <div
              className={css.card}
              key={version.oid}
              style={{
                height: rowHeight,
                boxSizing: "border-box",
                padding: "10px 18px",
                display: "grid",
                alignContent: "center",
                gap: 4,
              }}
            >
              <b title={title} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {title}
              </b>
              <time className={css.small}>{version.time}</time>
              <button
                type="button"
                className={css.link}
                style={{ justifySelf: "start" }}
                onClick={() => props.onRestore(version.oid)}
              >
                {t("恢复这个版本", "Restore this version")}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export interface PersonalServices
  extends CalendarPushServices,
    FileImportServices,
    Pick<MediaServices, "loadMediaLocation" | "selectMediaLibrary"> {
  desktopUpdate?: FeatureUpdateRequest;
  privacyNotice?: () => Promise<unknown>;
  /** 只有开图 App 有；DSH 插件版用 DSH 自己的插件管理。 */
  plugins?: PluginRequest;
  pluginOpenLabel?: readonly [string, string];
  phoneChannels?: boolean;
  loadSettings: (limit?: number, before?: string) => Promise<SettingsData>;
  selectPhoneConsumer?: (deviceId: string) => Promise<OrganizerStatus>;
  organizerSeen?: () => Promise<OrganizerStatus>;
  workspaceBackup?: WorkspaceBackupRequest;
  configureAutomation: (
    tasks: Partial<Record<AutomationKey, boolean>>,
    times?: Partial<Record<AutomationKey, string>>,
  ) => Promise<AutomationSettings>;
  exportWorkspace: () => Promise<{ name: string; base64: string }>;
  restoreVersion: (oid: string) => Promise<unknown>;
  moveStorage: (path: string, drive: boolean, provider?: SyncProvider) => Promise<SettingsData["storage"]>;
  pickStorageFolder: () => Promise<string | null>;
  loadHandover: (locale?: Locale, includeFinance?: boolean) => Promise<HandoverPack>;
  configureFinanceAccess: (id: AgentConnectionId, allowed: boolean) => Promise<unknown>;
}
const settingItems = [
  ["overview", "", "", "概览", "Overview"],
  ["profile", "我", "Me", "个人档案", "Profile"],
  ["ai", "AI", "AI", "问问用的 AI", "AI for Ask"],
  ["local-ai", "AI", "AI", "这台电脑上的 AI", "AI on this computer"],
  ["cloud-organizer", "AI", "AI", "云端整理员", "Cloud organizer"],
  ["channels", "资料从哪来", "Sources", "邮件与聊天", "Email and chat"],
  ["calendar", "资料从哪来", "Sources", "日历", "Calendar"],
  ["phone", "资料从哪来", "Sources", "手机", "Phone"],
  ["storage", "资料放哪", "Storage", "存放位置", "Location"],
  ["backup", "资料放哪", "Storage", "同步与备份", "Sync and backup"],
  ["automation", "自动", "Automatic", "自动整理", "Automatic organizing"],
  ["plugins", "自动", "Automatic", "插件", "Plugins"],
  ["language", "通用", "General", "语言与时区", "Language and time zone"],
  ["about", "通用", "General", "更新与关于", "Updates and about"],
] as const;
export type SettingsSection = (typeof settingItems)[number][0];
export type PersonalView = "profile" | "connections" | "settings";
export function PersonalPages(
  props: PersonalServices &
    MePageProps & {
      channelSettings?: ChannelRequest;
      channelFocus?: boolean;
      section: SettingsSection;
      selectSection: (section: SettingsSection) => void;
      onChannelFocused?: () => void;
      view: PersonalView;
      navigate: (view: PersonalView) => void;
      manageAi: () => void;
      builtinAi: boolean;
      aiKeyRequest?: number;
      restartGuide: () => void;
      refreshWorkspace: () => Promise<void>;
      onWorkspaceCreated: () => Promise<void>;
      openMoveForm?: boolean;
      onStorageConfirmed?: () => Promise<void>;
      subscribe?: (refresh: () => void) => () => void;
      onHandoverAnswer: (answer: string) => Promise<void>;
      locale: Locale;
      followSystem: boolean;
      onLocale: (locale: Locale | null) => Promise<void>;
    },
) {
  const t = useT();
  const [calendarPush, setCalendarPush] = useState<CalendarPushSettings | null>(null);
  const [data, setData] = useState<SettingsData | null>(null);
  const [searchProvider, setSearchProvider] = useState("perplexity");
  const [searchKey, setSearchKey] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmCalendarRemoval, setConfirmCalendarRemoval] = useState(false);
  const [restore, setRestore] = useState<string | null>(null);
  const [moving, setMoving] = useState(props.openMoveForm ?? false);
  const [opening, setOpening] = useState<"activate" | "initialize" | null>(null);
  const [workspacePath, setWorkspacePath] = useState("");
  const section = props.view === "profile" ? "profile" : props.section;
  const [ai, setAi] = useState<SettingsData["ai"]>(null);
  const [aiError, setAiError] = useState(false);
  useEffect(() => {
    if (!props.builtinAi || section !== "overview") return;
    const request = new AbortController();
    setAiError(false);
    void readAiConnection<SettingsData["ai"]>(t, "askSettings", [], request.signal)
      .then((value) => {
        if (!request.signal.aborted) setAi(value);
      })
      .catch(() => {
        if (!request.signal.aborted) setAiError(true);
      });
    return () => request.abort();
  }, [props.builtinAi, section, t]);
  const [calendarError, setCalendarError] = useState("");
  const pendingPage = useRef<string | undefined>(undefined);
  const lastPage = useRef<string | undefined>(undefined);
  const loadAttempt = useRef(0);
  const refresh = useCallback(async () => {
    const attempt = ++loadAttempt.current;
    const read = async <T,>(promise: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(t("读取超时，请重试", "Loading timed out. Retry."))),
              10000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    const current = () => attempt === loadAttempt.current;
    const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
    setError("");
    setCalendarError("");
    const base = read(props.loadSettings(40))
      .then((settings) => {
        if (!current()) return;
        setData((previous) =>
          previous &&
          previous.versions.length > settings.versions.length &&
          previous.versions[0]?.oid === settings.versions[0]?.oid
            ? { ...settings, versions: previous.versions }
            : settings,
        );
      })
      .catch((err) => {
        if (current()) setError(message(err));
      });
    await Promise.all([
      base,
      read(props.loadCalendarPush())
        .then((calendar) => {
          if (current()) setCalendarPush(calendar);
        })
        .catch((err) => {
          if (current()) setCalendarError(message(err));
        }),
    ]);
  }, [props.loadSettings, props.loadCalendarPush, t]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => props.subscribe?.(() => void refresh()), [props.subscribe, refresh]);
  const loadMoreVersions = async () => {
    if (!data || data.versions.length < 40) return;
    const before = data.versions.at(-1)?.oid;
    if (!before || pendingPage.current === before || lastPage.current === before) return;
    pendingPage.current = before;
    try {
      const { versions } = await props.loadSettings(256, before);
      if (versions.length < 256) lastPage.current = versions.at(-1)?.oid ?? before;
      if (versions.length)
        setData((current) =>
          current && current.versions.at(-1)?.oid === before
            ? { ...current, versions: [...current.versions, ...versions] }
            : current,
        );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (pendingPage.current === before) pendingPage.current = undefined;
    }
  };
  const run = async (operation: () => Promise<unknown>, message = t("已保存", "Saved")) => {
    setBusy(true);
    setError("");
    setReceipt("");
    try {
      await operation();
      setReceipt(message);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const saveAutomation = (
    tasks: Partial<Record<AutomationKey, boolean>>,
    times?: Partial<Record<AutomationKey, string>>,
  ) =>
    run(async () => {
      const automation = await props.configureAutomation(tasks, times);
      setData((current) => (current ? { ...current, automation } : current));
    });
  const search = ai?.search;
  const nativeSearch = search?.native;
  const nativeName = nativeSearch && providerDisplayName(nativeSearch.name, t);
  const nativeSearchIssue = () => {
    if (!nativeSearch?.provider || nativeSearch.supported) return "";
    const reason = nativeSearch.reason;
    if (reason === "此账号登录通道未提供独立搜索接口，可添加搜索服务。")
      return t("当前登录方式不提供独立搜索接口", "This sign-in method has no separate search API.");
    if (reason && reason !== `${nativeSearch.name} 没有可用的自带搜索，可添加搜索服务。`) return reason;
    return t(`${nativeSearch.name} 不支持自带搜索`, `Built-in search is unavailable for ${nativeName}.`);
  };
  const selectedSearch = search?.providers.find((item) => item.id === searchProvider);
  const saveSearch = (remove = false) =>
    run(
      async () => {
        const response = await fetch("/api/product/askSearchConfigure", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kaitu": "1" },
          body: JSON.stringify([
            {
              provider: searchProvider,
              ...(remove ? { remove: true } : searchKey ? { apiKey: searchKey } : {}),
            },
          ]),
        });
        const value = await response.json();
        if (!response.ok)
          throw new Error(
            value.error ?? t("搜索设置未保存，请重试", "Could not save search settings. Try again."),
          );
        setAi((current) => (current ? { ...current, search: value } : current));
        setSearchKey("");
        window.dispatchEvent(new Event("kaitu-ai-changed"));
      },
      remove
        ? t("已移除 Key，下一次搜索生效", "Key removed. Applies to the next search.")
        : t("搜索设置已保存，下一次搜索生效", "Search settings saved. Applies to the next search."),
    );
  const restoredMessage = t("已恢复版本", "Version restored");
  const showRestoreReceipt = section === "backup" && history && receipt === restoredMessage;
  const restoreReceipt = useRef<HTMLOutputElement>(null);
  useLayoutEffect(() => {
    if (showRestoreReceipt) restoreReceipt.current?.scrollIntoView({ block: "nearest" });
  }, [showRestoreReceipt]);
  const select = (id: SettingsSection) => {
    setConfirmCalendarRemoval(false);
    props.selectSection(id);
  };
  const [query, setQuery] = useState("");
  const visibleItems = settingItems.filter(([id]) => id !== "plugins" || props.plugins);
  const item = visibleItems.find(([id]) => id === section) ?? settingItems[0];
  const [phones, setPhones] = useState<
    { name: string; configured: boolean; paired: boolean; running: boolean; error?: string }[] | null
  >(null);
  const [phoneError, setPhoneError] = useState("");
  useEffect(() => {
    if (section !== "overview" || !props.phoneChannels || !props.channelSettings) return;
    let active = true;
    void props
      .channelSettings?.("phone-list")
      .then((value) => {
        if (active) {
          setPhones(value as typeof phones);
          setPhoneError("");
        }
      })
      .catch((err) => {
        if (active) {
          setPhones(null);
          setPhoneError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [section, props.phoneChannels, props.channelSettings]);
  const issues: { section: SettingsSection; text: string }[] = [];
  if (data?.backup.error || data?.backup.conflicts.length)
    issues.push({
      section: "backup",
      text:
        data.backup.error ||
        t(`${data.backup.conflicts.length} 项同步冲突`, `${data.backup.conflicts.length} sync conflicts`),
    });
  for (const phone of phones ?? [])
    if (phone.configured && (phone.error || !phone.paired))
      issues.push({
        section: "phone",
        text: `${phone.name} · ${phone.error || t("等待配对", "Pairing needed")}`,
      });
  const calendarErrors = Object.values(calendarPush?.entries ?? {}).filter(
    (entry) => entry.status === "error",
  ).length;
  if (calendarErrors)
    issues.push({
      section: "calendar",
      text: t(`${calendarErrors} 个日程需要处理`, `${calendarErrors} calendar items need attention`),
    });
  const storageName = (id: SyncProvider | undefined) => {
    const provider = PROVIDERS.find((entry) => entry.id === (id ?? "local"));
    return provider ? t(provider.zh, provider.en) : String(id);
  };
  return (
    <div className={settingsCss.page}>
      <nav className={settingsCss.navigation} aria-label={t("设置分类", "Settings sections")}>
        <input
          type="search"
          aria-label={t("搜索设置", "Search settings")}
          placeholder={t("搜索设置", "Search settings")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {visibleItems
          .filter((entry) => t(entry[3], entry[4]).toLocaleLowerCase().includes(query.toLocaleLowerCase()))
          .map(([id, zhGroup, enGroup, zh, en], index, list) => (
            <div key={id}>
              {zhGroup && (index === 0 || list[index - 1]?.[1] !== zhGroup) && <p>{t(zhGroup, enGroup)}</p>}
              <button
                type="button"
                aria-current={section === id ? "page" : undefined}
                onClick={() => select(id)}
              >
                {t(zh, en)}
                {issues.filter((issue) => id === "overview" || issue.section === id).length > 0 && (
                  <span className={settingsCss.badge}>
                    {issues.filter((issue) => id === "overview" || issue.section === id).length}
                  </span>
                )}
              </button>
            </div>
          ))}
      </nav>
      <div className={settingsCss.body}>
        <h1>{section === "overview" ? t("设置", "Settings") : t(item[3], item[4])}</h1>
        {error && (
          <p role="alert" className={css.error}>
            {error}{" "}
            <button type="button" onClick={() => void refresh()}>
              {t("重试读取", "Retry loading")}
            </button>
          </p>
        )}
        {calendarError && (
          <p role="alert" className={css.error}>
            {calendarError && `${t("日历状态读取失败", "Could not read calendar status")}: ${calendarError}`}{" "}
            <button type="button" onClick={() => void refresh()}>
              {t("重试读取", "Retry loading")}
            </button>
          </p>
        )}
        {receipt && !showRestoreReceipt && <output className={css.small}>{receipt}</output>}
        {section === "profile" ? (
          <MePage {...props} />
        ) : !data ? (
          !error && <p>{t("正在读取设置…", "Loading settings…")}</p>
        ) : (
          <>
            {section === "overview" && (
              <>
                {!!issues.length && (
                  <section className={settingsCss.attention}>
                    <h2>{t("需要你处理", "Needs attention")}</h2>
                    {issues.map((issue, index) => (
                      <div key={`${issue.section}:${index}`}>
                        <span>{issue.text}</span>
                        <button
                          type="button"
                          className={`${css.btn} ${css["btn-primary"]}`}
                          onClick={() => select(issue.section)}
                        >
                          {t("去处理", "Resolve")}
                        </button>
                      </div>
                    ))}
                  </section>
                )}
                <h2>{t("现在的状态", "Current status")}</h2>
                <div className={settingsCss.cards}>
                  {(
                    [
                      [
                        "ai",
                        ai
                          ? ai.configured
                            ? `${providerDisplayName(ai.providerName ?? "AI", t)} · ${ai.model}`
                            : t("还没连接", "Not connected")
                          : props.builtinAi
                            ? aiError
                              ? t("状态读取失败", "Could not read status")
                              : t("正在读取…", "Checking connection…")
                            : t("由 DSH 管理", "Managed by DSH"),
                      ],
                      [
                        "phone",
                        !props.phoneChannels || !props.channelSettings
                          ? t("此宿主未提供", "Not available in this host")
                          : phoneError
                            ? t("状态读取失败", "Could not read status")
                            : !phones
                              ? t("正在读取…", "Loading…")
                              : phones
                                  .filter((phone) => phone.running)
                                  .map((phone) => phone.name)
                                  .join(" · ") || t("还没连接", "Not connected"),
                      ],
                      ["storage", storageName(data.storage.provider)],
                      [
                        "backup",
                        data.backup.running
                          ? t("正在同步", "Syncing")
                          : data.backup.connection
                            ? t("已连接", "Connected")
                            : t("还没连接", "Not connected"),
                      ],
                      [
                        "automation",
                        t(
                          `${Object.values(data.automation.tasks).filter(Boolean).length} 项开启`,
                          `${Object.values(data.automation.tasks).filter(Boolean).length} enabled`,
                        ),
                      ],
                      ["plugins", null],
                      ["about", data.version ?? t("本地工作台", "Local workbench")],
                    ] as const
                  ).map(([id, status]) => {
                    const item = visibleItems.find(([key]) => key === id);
                    if (!item) return null;
                    return (
                      <button type="button" key={id} onClick={() => select(id)}>
                        <span>{t(item[3], item[4])}</span>
                        {status && <strong>{status}</strong>}
                      </button>
                    );
                  })}
                </div>
                <button type="button" className={css.link} onClick={props.restartGuide}>
                  {t("重新打开引导", "Open setup guide")}
                </button>
              </>
            )}
            {section === "storage" && (
              <section className={css.sec}>
                <MediaLocation
                  key={data.storage.root}
                  loadMediaLocation={props.loadMediaLocation}
                  selectMediaLibrary={props.selectMediaLibrary}
                  pickStorageFolder={props.pickStorageFolder}
                />
                <h2 className={css.eyebrow}>{t("资料位置", "Workspace location")}</h2>
                <div className={`${css.card} ${css["list-card"]}`}>
                  <div className={`${css["switch-row"]} ${css.storageRow}`}>
                    <span>
                      <b>{storageName(data.storage.provider)}</b>
                      <br />
                      <span className={css.small}>{data.storage.root}</span>
                    </span>
                    <button
                      type="button"
                      className={`${css.btn} ${css["btn-quiet"]}`}
                      aria-expanded={moving}
                      onClick={() => {
                        setOpening(null);
                        setMoving(!moving);
                      }}
                    >
                      {moving ? t("收起", "Close") : t("迁移当前资料…", "Move current notes…")}
                    </button>
                  </div>
                  <div className={css.storageActions}>
                    {props.workspaceBackup && (
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        aria-expanded={opening === "initialize"}
                        disabled={busy}
                        onClick={() => {
                          setMoving(false);
                          setWorkspacePath("");
                          setOpening(opening === "initialize" ? null : "initialize");
                        }}
                      >
                        {opening === "initialize"
                          ? t("收起", "Close")
                          : t("新建空白工作区…", "Create a blank workspace…")}
                      </button>
                    )}
                    {props.workspaceBackup && (
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        aria-expanded={opening === "activate"}
                        disabled={busy}
                        onClick={() => {
                          setMoving(false);
                          setWorkspacePath("");
                          setOpening(opening === "activate" ? null : "activate");
                        }}
                      >
                        {opening === "activate"
                          ? t("收起", "Close")
                          : t("打开已有工作区…", "Open an existing workspace…")}
                      </button>
                    )}
                  </div>
                </div>
                {opening && props.workspaceBackup && (
                  <form
                    className={`${css.card} ${css["sub-form"]}`}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && !busy) {
                        event.preventDefault();
                        setOpening(null);
                      }
                    }}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(
                        async () => {
                          const root = workspacePath.trim();
                          if (opening === "initialize") await props.workspaceBackup?.("initialize", { root });
                          await props.workspaceBackup?.("activate", { root });
                          if (opening === "initialize") await props.onWorkspaceCreated();
                          else await props.refreshWorkspace();
                          setOpening(null);
                        },
                        opening === "initialize"
                          ? t("已创建空白工作区", "Blank workspace created")
                          : t("已打开已有工作区", "Existing workspace opened"),
                      );
                    }}
                  >
                    <label>
                      {opening === "initialize"
                        ? t("空文件夹路径", "Empty folder path")
                        : t("已有工作区路径", "Existing workspace path")}
                      <input
                        required
                        // biome-ignore lint/a11y/noAutofocus: 展开工作区路径表单后直接聚焦输入。
                        autoFocus
                        value={workspacePath}
                        disabled={busy}
                        onChange={(event) => setWorkspacePath(event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className={`${css.btn} ${css["btn-quiet"]}`}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const folder = await props.pickStorageFolder();
                          if (folder) setWorkspacePath(folder);
                        }, "")
                      }
                    >
                      {opening === "initialize"
                        ? t("选择空文件夹…", "Choose an empty folder…")
                        : t("选择已有文件夹…", "Choose an existing folder…")}
                    </button>
                    <button
                      type="submit"
                      className={`${css.btn} ${css["btn-primary"]}`}
                      disabled={busy || !workspacePath.trim()}
                    >
                      {busy
                        ? t("正在打开…", "Opening…")
                        : opening === "initialize"
                          ? t("新建并打开", "Create and open")
                          : t("打开此工作区", "Open this workspace")}
                    </button>
                  </form>
                )}
                {moving && (
                  <StorageChoice
                    storage={{ ...data.storage, github: !!data.backup.connection }}
                    moveStorage={async (...args) => {
                      const storage = await props.moveStorage(...args);
                      ++loadAttempt.current;
                      setData((previous) => (previous ? { ...previous, storage } : previous));
                    }}
                    workspaceBackup={props.workspaceBackup}
                    pickStorageFolder={props.pickStorageFolder}
                    submitLabel={t("迁移到这里", "Move here")}
                    onDone={async (moved, _github, opened) => {
                      await props.onStorageConfirmed?.();
                      setMoving(false);
                      if (!moved) return;
                      setReceipt(
                        opened
                          ? t("已打开已有工作区", "Existing workspace opened")
                          : t("资料已迁移", "Notes moved"),
                      );
                      void refresh();
                      void props
                        .refreshWorkspace()
                        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                    }}
                  />
                )}
              </section>
            )}
            {section === "backup" && (
              <>
                {props.workspaceBackup && (
                  <WorkspaceBackup
                    request={props.workspaceBackup}
                    subscribe={props.subscribe}
                    pickFolder={props.pickStorageFolder}
                    onActivated={props.refreshWorkspace}
                    onRestored={props.onStorageConfirmed}
                  />
                )}
                <section className={css.sec}>
                  <h2 className={css.eyebrow}>{t("资料", "Data")}</h2>
                  <div className={`${css.card} ${css["list-card"]}`}>
                    <div className={css["switch-row"]}>
                      <b>{t("导入文件", "Import a file")}</b>
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        aria-expanded={importing}
                        onClick={() => setImporting(!importing)}
                      >
                        {importing ? t("收起", "Close") : t("打开", "Open")}
                      </button>
                    </div>
                    <div className={css["switch-row"]}>
                      <span>
                        <b>{t("导出全部资料", "Export everything")}</b>
                      </span>
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        disabled={busy}
                        onClick={() =>
                          void run(
                            async () => {
                              const file = await props.exportWorkspace();
                              const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
                              const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
                              const anchor = document.createElement("a");
                              anchor.href = url;
                              anchor.download = file.name;
                              anchor.click();
                              setTimeout(() => URL.revokeObjectURL(url), 10000);
                            },
                            t("导出文件已生成", "Export ready"),
                          )
                        }
                      >
                        {t("导出", "Export")}
                      </button>
                    </div>
                    <div className={css["switch-row"]}>
                      <span>
                        <b>{t("版本历史", "Version history")}</b>
                      </span>
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        aria-expanded={history}
                        onClick={() => setHistory(!history)}
                      >
                        {history ? t("收起", "Close") : t("打开", "Open")}
                      </button>
                    </div>
                  </div>
                  {importing && (
                    <OnboardingFileImport
                      {...props}
                      onClose={() => setImporting(false)}
                      onDone={async () => {
                        setImporting(false);
                        await props.refreshWorkspace();
                        await refresh();
                      }}
                    />
                  )}
                </section>
                {history && (
                  <section className={css.sec}>
                    <h2 className={css.eyebrow}>{t("版本历史", "Version history")}</h2>
                    <VersionList
                      versions={data.versions}
                      locale={props.locale}
                      onRestore={setRestore}
                      onMore={loadMoreVersions}
                    />
                  </section>
                )}
                {showRestoreReceipt && (
                  <output ref={restoreReceipt} className={css.small}>
                    {receipt}
                  </output>
                )}
                {restore && (
                  <section className={css.ask}>
                    <p>{t("恢复到这个版本？", "Restore this version?")}</p>
                    <button
                      type="button"
                      className={`${css.btn} ${css["btn-primary"]}`}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await props.restoreVersion(restore);
                          setRestore(null);
                          void props
                            .refreshWorkspace()
                            .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                        }, restoredMessage)
                      }
                    >
                      {busy ? t("正在恢复…", "Restoring…") : t("确认恢复", "Restore")}
                    </button>
                    <button
                      type="button"
                      className={css.link}
                      disabled={busy}
                      onClick={() => setRestore(null)}
                    >
                      {t("取消", "Cancel")}
                    </button>
                  </section>
                )}
              </>
            )}
            {section === "ai" && (
              <>
                {props.builtinAi ? (
                  <AiSettings focusKey={props.aiKeyRequest} onSaved={refresh} onLoaded={setAi} />
                ) : (
                  <section className={css.sec}>
                    <div className={`${css.card} ${css["list-card"]}`}>
                      <div className={css.conn}>
                        <span className={css.logo} style={{ background: "var(--explore)" }}>
                          AI
                        </span>
                        <b>{t("由 DSH 管理", "Managed by DSH")}</b>
                        <button
                          type="button"
                          className={`${css.btn} ${css["btn-quiet"]}`}
                          onClick={props.manageAi}
                        >
                          {t("在问问中选择模型", "Choose a model in Ask")}
                        </button>
                      </div>
                    </div>
                  </section>
                )}
                {ai?.configured && !data.automation.asked && (
                  <p>
                    <button type="button" className={css.link} onClick={() => select("automation")}>
                      {t("查看自动整理设置", "Review automation settings")}
                    </button>
                  </p>
                )}
                {search && (
                  <section className={css.sec}>
                    <h2 className={css.eyebrow}>{t("网络搜索", "Web search")}</h2>
                    <div className={`${css.card} ${css.sum} ${css["sub-form"]}`}>
                      <b>
                        {search.native?.configured
                          ? t(
                              `使用 ${search.native.name} 自带搜索`,
                              `Using ${providerDisplayName(search.native.name, t)} built-in search`,
                            )
                          : search.configured
                            ? t(`当前使用 ${search.name}`, `Using ${search.name}`)
                            : t("未配置搜索服务", "No search provider configured")}
                      </b>
                      {nativeSearch?.provider && !nativeSearch.supported && (
                        <p className={css.small}>{nativeSearchIssue()}</p>
                      )}
                      <details>
                        <summary className={css.link}>
                          {t("改用专门的搜索服务", "Use a dedicated search provider")}
                        </summary>
                        <div className={css["sub-form"]}>
                          <label className={css.small} htmlFor="search-provider">
                            {t("搜索服务", "Search provider")}
                          </label>
                          <select
                            id="search-provider"
                            value={searchProvider}
                            disabled={busy}
                            onChange={(event) => {
                              setSearchProvider(event.target.value);
                              setSearchKey("");
                            }}
                          >
                            {search.providers.map((item) => (
                              <option value={item.id} key={item.id}>
                                {item.name}
                                {item.configured ? t(" · 已保存 Key", " · Key saved") : ""}
                              </option>
                            ))}
                          </select>
                          <label className={css.small} htmlFor="search-api-key">
                            {t("搜索 API Key", "Search API key")}
                          </label>
                          <input
                            id="search-api-key"
                            type="password"
                            autoComplete="off"
                            value={searchKey}
                            disabled={busy}
                            placeholder={
                              selectedSearch?.configured
                                ? t("留空保留已存 Key", "Leave blank to keep saved key")
                                : t("粘贴这个搜索服务的 Key", "Paste the API key")
                            }
                            onChange={(event) => setSearchKey(event.target.value)}
                          />
                          {selectedSearch && (
                            <a
                              className={css.link}
                              href={selectedSearch.keyUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {t(
                                `去 ${selectedSearch.name} 官方申请 Key ↗`,
                                `Get a ${selectedSearch.name} API key ↗`,
                              )}
                            </a>
                          )}
                          <div className={css["dialog-foot"]}>
                            {selectedSearch?.configured && (
                              <button
                                type="button"
                                className={`${css.btn} ${css["btn-quiet"]}`}
                                disabled={busy}
                                onClick={() => void saveSearch(true)}
                              >
                                {t("移除 Key", "Remove key")}
                              </button>
                            )}
                            <button
                              type="button"
                              className={css.btn}
                              disabled={busy}
                              onClick={() => void saveSearch()}
                            >
                              {t("保存搜索设置", "Save search settings")}
                            </button>
                          </div>
                        </div>
                      </details>
                    </div>
                  </section>
                )}
              </>
            )}
            {section === "local-ai" && (
              <>
                {props.builtinAi && <AiSettings localOnly onSaved={refresh} onLoaded={setAi} />}
                <section className={css.sec} id="local-ai">
                  <div className={`${css.card} ${css.sum}`}>
                    <b>{t("接入支持 MCP 的客户端", "Connect an MCP client")}</b>
                    <details>
                      <summary className={css.link}>{t("查看接入说明", "Setup instructions")}</summary>
                      <pre className={css.detailBody}>
                        {t(
                          `命令：kaitu mcp\n工作目录：${data.storage.root}`,
                          `Command: kaitu mcp\nWorking directory: ${data.storage.root}`,
                        )}
                      </pre>
                      <textarea
                        aria-label={t("AI 接手说明", "AI handover instructions")}
                        rows={5}
                        readOnly
                        value={aiHandover(data.storage.root, "", props.locale)}
                        style={{ width: "100%" }}
                      />
                      <button
                        type="button"
                        className={css.link}
                        onClick={() =>
                          void run(
                            () =>
                              navigator.clipboard.writeText(aiHandover(data.storage.root, "", props.locale)),
                            t("接手说明已复制", "Instructions copied"),
                          )
                        }
                      >
                        {t("复制接手说明", "Copy instructions")}
                      </button>
                    </details>
                  </div>
                </section>
                <section className={css.sec}>
                  <HandoverPanel loadHandover={props.loadHandover} onAnswer={props.onHandoverAnswer} />
                </section>
                <section className={css.sec}>
                  <h2 className={css.eyebrow}>{t("Agent 读取财务", "Agent finance access")}</h2>
                  <div className={`${css.card} ${css["list-card"]}`}>
                    {(
                      [
                        ["local-mcp", t("本机 MCP", "Local MCP")],
                        ["local-ask", t("本机问问", "Local Ask")],
                        ["phone-ask", t("手机问问", "Phone Ask")],
                        ["remote-mcp", t("远程 MCP", "Remote MCP")],
                      ] as const
                    ).map(([id, label]) => (
                      <label key={id} className={css["switch-row"]}>
                        <span>{label}</span>
                        <input
                          type="checkbox"
                          checked={data.financeAccess[id]}
                          disabled={busy}
                          onChange={(event) =>
                            void run(() => props.configureFinanceAccess(id, event.target.checked))
                          }
                        />
                      </label>
                    ))}
                  </div>
                </section>
              </>
            )}
            {section === "cloud-organizer" && (
              <section className={css.sec}>
                <CloudOrganizer
                  data={data}
                  copy={(text) =>
                    run(() => navigator.clipboard.writeText(text), t("说明已复制", "Instructions copied"))
                  }
                  selectConsumer={
                    props.selectPhoneConsumer
                      ? (deviceId) =>
                          run(async () => {
                            const organizer = await props.selectPhoneConsumer?.(deviceId);
                            if (organizer)
                              setData((current) => (current ? { ...current, organizer } : current));
                          })
                      : undefined
                  }
                  seen={() =>
                    run(async () => {
                      const organizer = await props.organizerSeen?.();
                      if (organizer) setData((current) => (current ? { ...current, organizer } : current));
                    })
                  }
                  setup={() => {
                    if (props.workspaceBackup) select("backup");
                    else {
                      select("storage");
                      setMoving(true);
                    }
                  }}
                />
                <div className={`${css.card} ${css["list-card"]}`}>
                  <div className={css["switch-row"]}>
                    <span>
                      <b>{t("同步盘接力", "Synced folder relay")}</b>
                      <br />
                      <span className={css.small}>
                        {data.storage.mode === "drive"
                          ? t(
                              `已开启 · ${storageName(data.storage.provider)}${data.storage.lastInboxProcessed ? ` · 最近处理 ${data.storage.lastInboxProcessed}` : ""}`,
                              `On · ${storageName(data.storage.provider)}${data.storage.lastInboxProcessed ? ` · last processed ${data.storage.lastInboxProcessed}` : ""}`,
                            )
                          : t("还没开启", "Not on")}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={`${css.btn} ${css["btn-quiet"]}`}
                      onClick={() => {
                        select("storage");
                        setMoving(true);
                      }}
                    >
                      {t("管理存放位置", "Manage storage")}
                    </button>
                  </div>
                </div>
              </section>
            )}
            {section === "phone" && (
              <section className={css.sec}>
                <div className={`${css.card} ${css["list-card"]}`}>
                  <div className={css["switch-row"]}>
                    <span>
                      <b>
                        {t(
                          "开图 iPhone（TestFlight 邀请测试）",
                          "Kaitu for iPhone (TestFlight invite required)",
                        )}
                      </b>
                      <br />
                      <span className={css.small}>
                        {data.storage.mode === "local"
                          ? t(
                              "iPhone 需要 iCloud 云盘或 Google Drive 中的资料文件夹。",
                              "iPhone needs a workspace in iCloud Drive or Google Drive.",
                            )
                          : t(
                              `在 iPhone 的「文件」中打开 ${storageName(data.storage.provider)} 里的「${data.storage.root.split(/[\\/]/).pop()}」。`,
                              `On your iPhone, open “${data.storage.root.split(/[\\/]/).pop()}” in ${storageName(data.storage.provider)} using Files.`,
                            )}
                      </span>
                    </span>
                    {data.storage.mode === "local" && (
                      <button
                        type="button"
                        className={`${css.btn} ${css["btn-quiet"]}`}
                        onClick={() => {
                          select("storage");
                          setMoving(true);
                        }}
                      >
                        {t("管理存放位置", "Manage storage")}
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}
            {section === "phone" &&
              (props.phoneChannels && props.channelSettings ? (
                <PhoneChannels request={props.channelSettings} />
              ) : (
                <p>{t("这个宿主不提供手机连接。", "Phone connections are not available in this host.")}</p>
              ))}
            {section === "channels" && props.channelSettings && (
              <ChannelSettings
                request={props.channelSettings}
                focus={props.channelFocus}
                onFocused={props.onChannelFocused}
              />
            )}
            {section === "language" && (
              <>
                <section className={css.sec}>
                  <h2 className={css.eyebrow}>{t("语言", "Language")}</h2>
                  <div className={`${css.card} ${css["list-card"]}`}>
                    <div className={css["switch-row"]}>
                      <label htmlFor="ui-language">
                        <b>{t("界面语言", "Interface language")}</b>
                      </label>
                      <select
                        id="ui-language"
                        value={props.followSystem ? "system" : props.locale}
                        disabled={busy}
                        onChange={(event) =>
                          void run(
                            () =>
                              props.onLocale(
                                event.target.value === "system"
                                  ? null
                                  : event.target.value === "en"
                                    ? "en"
                                    : "zh-CN",
                              ),
                            "",
                          )
                        }
                      >
                        <option value="system">{t("跟随系统", "System default")}</option>
                        <option value="zh-CN">中文</option>
                        <option value="en">English</option>
                      </select>
                    </div>
                  </div>
                </section>
                <p>
                  {t("时区", "Time zone")} · {data.timeZone}
                </p>
              </>
            )}
            {section === "automation" && (
              <section className={css.sec}>
                <div className={`${css.card} ${css["list-card"]}`}>
                  {(
                    [
                      ["morning", t("早间计划", "Morning plan")],
                      ["organizer", t("每日整理", "Daily organizer")],
                      ["news", t("资讯搜索", "News search")],
                    ] as const
                  ).map(([key, label]) => (
                    <div className={`${css["switch-row"]} ${css["auto-row"]}`} key={key}>
                      <label htmlFor={`auto-${key}`}>
                        <b>{label}</b>
                      </label>
                      <span className={css["auto-ctl"]}>
                        <input
                          aria-label={t(`${label}的时间`, `${label} time`)}
                          type="time"
                          className={css.time}
                          key={`${key}:${data.automation.times[key]}`}
                          defaultValue={data.automation.times[key]}
                          disabled={busy || !data.automation.tasks[key]}
                          onBlur={(event) => {
                            const time = event.target.value;
                            if (time && time !== data.automation.times[key])
                              void saveAutomation({}, { [key]: time });
                          }}
                        />
                        <span className={css.switch}>
                          <input
                            id={`auto-${key}`}
                            type="checkbox"
                            role="switch"
                            aria-checked={data.automation.tasks[key]}
                            checked={data.automation.tasks[key]}
                            disabled={busy}
                            onChange={(event) => void saveAutomation({ [key]: event.target.checked })}
                          />
                          <i />
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {section === "calendar" && (
              <section className={css.sec}>
                <div className={`${css.card} ${css["list-card"]}`}>
                  <div className={css["switch-row"]}>
                    <label htmlFor="calendar-push">
                      <b>{t("确认日程时加入系统日历", "Add confirmed time blocks to the system calendar")}</b>
                    </label>
                    <span className={css.switch}>
                      <input
                        aria-checked={calendarPush?.enabled ?? true}
                        id="calendar-push"
                        type="checkbox"
                        role="switch"
                        checked={calendarPush?.enabled ?? true}
                        disabled={busy || !calendarPush}
                        onChange={(event) =>
                          void run(async () => {
                            setConfirmCalendarRemoval(false);
                            setCalendarPush(await props.configureCalendarPush(event.target.checked));
                          })
                        }
                      />
                      <i />
                    </span>
                  </div>
                  {calendarPush &&
                    !calendarPush.enabled &&
                    Object.values(calendarPush.entries).some(
                      (entry) => !["deleted", "removed"].includes(entry.status),
                    ) && (
                      <button
                        type="button"
                        className={css.link}
                        disabled={busy}
                        onClick={() => {
                          if (!confirmCalendarRemoval) {
                            setConfirmCalendarRemoval(true);
                            return;
                          }
                          setConfirmCalendarRemoval(false);
                          void run(
                            async () => {
                              const result = await props.removeCalendarPush();
                              setCalendarPush(result);
                              if (Object.values(result.entries).some((receipt) => receipt.status === "error"))
                                throw new Error(
                                  t(
                                    "部分事件未移除，请查看下方原因并重试",
                                    "Some events could not be removed. Check details below and retry.",
                                  ),
                                );
                            },
                            t("已处理移除请求", "Removal processed"),
                          );
                        }}
                      >
                        {confirmCalendarRemoval
                          ? t("确认移除全部事件", "Confirm removal of all events")
                          : t("移除开图已写入的日历事件", "Remove calendar events written by Kaitu")}
                      </button>
                    )}
                  {confirmCalendarRemoval && !calendarPush?.enabled && (
                    <button
                      type="button"
                      className={css.link}
                      onClick={() => setConfirmCalendarRemoval(false)}
                    >
                      {t("取消", "Cancel")}
                    </button>
                  )}
                  {calendarPush &&
                    Object.entries(calendarPush.entries)
                      .filter(
                        ([, value]) => value.status === "error" || (value.status === "removed" && value.ics),
                      )
                      .map(([id]) => (
                        <CalendarPushResult
                          key={id}
                          id={id}
                          state={calendarPush}
                          retry={async () => {
                            if (calendarPush.enabled) setCalendarPush(await props.retryCalendarPush(id));
                            else setConfirmCalendarRemoval(true);
                          }}
                        />
                      ))}
                </div>
              </section>
            )}
            {section === "plugins" && props.plugins && (
              <Plugins request={props.plugins} openLabel={props.pluginOpenLabel} />
            )}
            {section === "about" && (
              <section className={css.sec}>
                <h2 className={css.eyebrow}>{t("关于", "About")}</h2>
                {props.desktopUpdate && <FeatureUpdates request={props.desktopUpdate} />}
                {props.privacyNotice && data.dshVersion && (
                  <button
                    type="button"
                    className={css.link}
                    disabled={busy}
                    onClick={() => void run(async () => props.privacyNotice?.(), "")}
                  >
                    {t("隐私", "Privacy")}
                  </button>
                )}
                <div className={`${css.small} ${settingsCss.buildInfo}`}>
                  <span>
                    {t("安装版本", "Installed build")} {data.version ?? t("本地工作台", "local workbench")}
                  </span>
                  {data.dshVersion && (
                    <span className={settingsCss.engineCredit}>
                      <a
                        href="https://github.com/deepseek-ai/deepseek-harness"
                        target="_blank"
                        rel="noreferrer"
                      >
                        <img src={dshBadge} alt="Powered by DeepSeek Harness" width={121} height={20} />
                      </a>
                      <span>{data.dshVersion}</span>
                    </span>
                  )}
                  <span>
                    {t("时区", "Time zone")} {data.timeZone}
                  </span>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
