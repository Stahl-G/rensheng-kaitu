import type { OnboardingMatter as Matter, OnboardingStatus } from "@kaitu/core";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CalendarData, InboxEntry, LibraryData, MeData, OverviewData } from "../types.js";
import { KaituMark } from "./Brand.js";
import { CalendarPage, type CalendarPageProps } from "./CalendarPage.js";
import { CalendarSlotForm } from "./CalendarPush.js";
import type { ChannelRequest } from "./ChannelSettings.js";
import { type CommandLoadResult, CommandPalette, type KaituCommand } from "./CommandPalette.js";
import { DirectionMap } from "./DirectionMap.js";
import { DirectionsPage, type DirectionsPageProps } from "./DirectionsPage.js";
import type { DoingPageProps } from "./DoingPage.js";
import { ExploreModulesPage, ExploreNavigation } from "./ExploreNavigation.js";
import { ExplorePluginFrame } from "./ExplorePluginFrame.js";
import { FeatureUpdates } from "./FeatureUpdates.js";
import { FinancePage, type FinancePageProps } from "./FinancePage.js";
import { HandoverPanel } from "./Handover.js";
import { HealthPage, type HealthPageProps } from "./HealthPage.js";
import type { JobsPageProps } from "./JobsPage.js";
import { type LearningDraft, type LearningSource, emptyLearningDraft } from "./LearningPage.js";
import { LibraryFileImport } from "./LibraryFileImport.js";
import { InboxPage, LibraryPage, type LibraryProps, NotesPage } from "./LibraryPage.js";
import { HealthLibrary, ProjectsLibrary } from "./LibrarySummaries.js";
import { LifeAtlasPage, type LifeAtlasPageProps } from "./LifeAtlasPage.js";
import { MapPage, type MapPageProps } from "./MapPage.js";
import { ExhibitionEntry, type MePageProps } from "./MePage.js";
import { NavigationIcon, SettingsIcon } from "./NavigationIcon.js";
import { NewsPage, type NewsPageProps } from "./NewsPage.js";
import { OnboardingMatter, OnboardingNextCard } from "./OnboardingMatter.js";
import { type MemoryImportReceipt, OnboardingPage } from "./OnboardingPage.js";
import { PersonalPages, type PersonalServices } from "./PersonalPages.js";
import { PlansCard } from "./Plans.js";
import { Plugins } from "./Plugins.js";
import { ProgressMap } from "./ProgressMap.js";
import css from "./Prototype.module.css";
import { WarningText } from "./ReadWarnings.js";
import type { ResumeServices } from "./ResumeImport.js";
import { TodayLoadError, createTodayBoardSession } from "./TodayBoard.js";
import { LifeHome, TodayTasks } from "./TodayPage.js";
import todayCss from "./TodayPage.module.css";
import { TodayWeather } from "./Weather.js";
import { WorkPage } from "./WorkPage.js";
import { type PortraitDraft, lifePortraitPrompt } from "./ask-handoff.js";
import {
  type ExploreModule,
  defaultExploreEntries,
  exploreDestination,
  exploreModules,
  undoLifeMapFirst,
} from "./explore-modules.js";
import { type Locale, LocaleContext, browserLocale, useLocale, useT } from "./i18n.js";
import { cityKey } from "./life-map-visuals.js";
import { englishUnit } from "./next-presentation.js";
import type { OnboardingServices } from "./onboarding-services.js";
import { createOverviewRefresh } from "./overview-refresh.js";
import { type PanelNavigation, type View, usePanelNavigation } from "./panel-navigation.js";
import type { RecordTarget } from "./progress-map.js";

export interface OverviewPageProps
  extends Omit<MePageProps, "onImportMemory">,
    PersonalServices,
    JobsPageProps,
    Partial<ResumeServices>,
    OnboardingServices,
    Omit<NewsPageProps, "onPrompt" | "onLearn">,
    Omit<DoingPageProps, "onPrompt">,
    Omit<DirectionsPageProps, "onPrompt" | "goals" | "onConnect">,
    Omit<MapPageProps, "onPrompt">,
    Omit<HealthPageProps, "onPrompt" | "selectedTab" | "onSelectTab">,
    Omit<FinancePageProps, "onPrompt" | "today" | "timeZone">,
    CalendarPageProps,
    LibraryProps,
    Partial<LifeAtlasPageProps> {
  loadPlanningGoals?: () => Promise<{ root: string; goals: import("@kaitu/core").PlanGoal[] }>;
  /** 方向页「我在推进什么」：开图 App 提供；宿主没有时仍显示原来的进度图。 */
  loadDirectionMap?: (locale: Locale) => Promise<import("@kaitu/core").DirectionMapState>;
  generateDirectionMap?: (locale: Locale) => Promise<import("@kaitu/core").DirectionMapState>;
  dismissDirectionLink?: (goal: string, project: string) => Promise<import("@kaitu/core").DirectionMapState>;
  /** 今天页天气：读本机缓存、设城市；宿主没提供时不显示天气。 */
  loadWeather?: () => Promise<import("@kaitu/core").WeatherState>;
  setWeatherPlace?: (
    name: string,
    latitude?: number,
    longitude?: number,
    source?: "manual" | "footprints",
  ) => Promise<import("@kaitu/core").WeatherState>;
  initialChatDraft?: string;
  speech?: (
    action: "status" | "start" | "stop" | "cancel",
    locale?: string,
  ) => Promise<{ available: boolean; state: string; text: string }>;
  hosted?: boolean;
  sessionError?: string | null;
  navigation?: PanelNavigation;
  captureOnce?: (text: string, operationId: string) => Promise<import("@kaitu/core").CaptureReceipt>;
  resultDraft?: import("./result-session.js").DraftTransport;
  resultAction?: import("./result-session.js").ResultTransport;
  openLifePortrait?: (root: string, file: string) => Promise<{ opened: boolean }>;
  loadHome?: () => Promise<import("@kaitu/core").HomeState>;
  subscribeHome?: (update: (state: import("@kaitu/core").HomeState) => void) => () => void;
  load: () => Promise<OverviewData>;
  subscribe?: (refresh: () => void) => () => void;
  capture: (text: string) => Promise<unknown>;
  adoptTask: (id: string) => Promise<unknown>;
  cancelTask: (id: string) => Promise<unknown>;
  completeNext: (file: string, id: string) => Promise<unknown>;
  onAgent: () => void;
  onAdvanced?: () => void;
  channelSettings?: ChannelRequest;
  renderAsk?: (
    prompt: string,
    configureRequest: number,
    configureBuiltin: boolean,
    onConnections: () => void,
    promptRequest: number,
    active: boolean,
    onToday: () => void,
    onSettings: (section: "ai" | "local-ai") => void,
    newConversation: boolean,
    autoSubmit?: import("./ask-handoff.js").AskAutoSubmit,
    onOrganize?: (source: string, draft?: string) => Promise<void>,
    context?: { workspace: string; portrait?: PortraitDraft },
  ) => ReactNode;
}
const modules = [
  ["calendar", "日程", "Schedule"],
  ["projects", "在做的事", "Projects"],
  ["health", "健康", "Health"],
  ["finance", "财务", "Finance"],
  ["notes", "笔记与决策", "Notes and decisions"],
  ["inbox", "收件箱", "Inbox"],
];
function systemLocale(): Locale {
  return browserLocale().toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

/** 先读本机语言偏好（第一次打开时由服务端决定一次），再用它渲染整个应用。 */
export function OverviewPage(props: OverviewPageProps) {
  const [locale, setLocale] = useState<Locale | null>(null);
  useEffect(() => {
    if (props.hosted || !locale) return;
    document.title = locale === "en" ? "Kaitu" : "人生开图";
    document.documentElement.lang = locale;
  }, [props.hosted, locale]);
  const [followSystem, setFollowSystem] = useState(true);
  const [exploreEntries, setExploreEntries] = useState<string[] | null>(null);
  const [pluginModules, setPluginModules] = useState<ExploreModule[]>([]);
  const [preferencesFailed, setPreferencesFailed] = useState(false);
  const [preferencesAttempt, setPreferencesAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit retry starts a fresh read and cancels the previous effect.
  useEffect(() => {
    let active = true;
    // 自动语言不写入偏好，只有用户明确选定的语言才固定下来。
    const load = async () => {
      const modules = props.plugins
        ? ((await props.plugins("explore").catch(() => [])) as ExploreModule[])
        : [];
      if (!active) return null;
      setPluginModules(modules);
      const value = await props.loadPreferences(browserLocale()).catch(() => null);
      if (!active) return null;
      setLocale(value?.locale ?? systemLocale());
      setFollowSystem(value ? (value.followSystem ?? false) : true);
      if (!value) {
        setPreferencesFailed(true);
        return null;
      }
      const fresh = modules.filter(({ id }) => !value.explorePlugins?.includes(id)).map(({ id }) => id);
      const migration = undoLifeMapFirst(value);
      if (!fresh.length && !migration) return value;
      return props.savePreferences({
        locale: value.followSystem ? null : value.locale,
        exploreEntries: [
          ...(migration?.exploreEntries ?? value.exploreEntries ?? defaultExploreEntries),
          ...fresh,
        ],
        ...(migration ? { lifeMapFirstMigrated: false } : {}),
        explorePlugins: [...(value.explorePlugins ?? []), ...fresh],
      });
    };
    void load()
      .then((value) => {
        if (!active || !value) return;
        setExploreEntries(value.exploreEntries ?? [...defaultExploreEntries]);
        setPreferencesFailed(false);
      })
      .catch(() => {
        if (!active) return;
        setLocale((current) => current ?? systemLocale());
        setPreferencesFailed(true);
      });
    function retry() {
      setPreferencesAttempt((attempt) => attempt + 1);
    }
    window.addEventListener("kaitu:plugins-changed", retry);
    return () => {
      active = false;
      window.removeEventListener("kaitu:plugins-changed", retry);
    };
  }, [props.loadPreferences, props.plugins, preferencesAttempt]);
  return (
    <LocaleContext.Provider value={locale ?? systemLocale()}>
      <Overview
        {...props}
        pluginModules={pluginModules}
        locale={locale}
        setLocale={setLocale}
        followSystem={followSystem}
        setFollowSystem={setFollowSystem}
        exploreEntries={exploreEntries}
        setExploreEntries={setExploreEntries}
        retryPreferences={
          preferencesFailed && exploreEntries === null
            ? () => {
                setPreferencesFailed(false);
                setPreferencesAttempt((attempt) => attempt + 1);
              }
            : undefined
        }
      />
    </LocaleContext.Provider>
  );
}

const focusMemoryReceipt = (heading: HTMLHeadingElement | null) => heading?.focus();

function Overview({
  pluginModules,
  locale,
  setLocale,
  followSystem,
  setFollowSystem,
  exploreEntries,
  setExploreEntries,
  retryPreferences,
  ...props
}: OverviewPageProps & {
  pluginModules: ExploreModule[];
  locale: Locale | null;
  setLocale: (locale: Locale) => void;
  followSystem: boolean;
  setFollowSystem: (value: boolean) => void;
  exploreEntries: string[] | null;
  setExploreEntries: (value: string[]) => void;
  retryPreferences?: () => void;
}) {
  const t = useT();
  const uiLocale = useLocale();
  const builtinAi = !!props.renderAsk && !props.hosted;
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null);
  const [guide, setGuide] = useState<number | null>();
  const [guideKey, setGuideKey] = useState(0);
  const [guideSource, setGuideSource] = useState<string>();
  const [guideText, setGuideText] = useState("");
  const [openMoveForm, setOpenMoveForm] = useState(false);
  const storagePending =
    onboarding?.choices?.storage === false &&
    !onboarding.checklist.items.find((i) => i.id === "storage")?.done;
  const finishStorageTask = async () => {
    const result = await props.chooseOnboarding({ storage: true });
    setOnboarding(result.status);
  };
  const [adoptedTasks, setAdoptedTasks] = useState<{ day: string; ids: string[] }>({ day: "", ids: [] });
  const [calendarAdding, setCalendarAdding] = useState(false);
  const [financeImporting, setFinanceImporting] = useState(false);
  const [channelFocus, setChannelFocus] = useState(false);
  const [importFile, setImportFile] = useState<File | null>();
  const [importAttempt, setImportAttempt] = useState(0);
  const openFileImport = (file: File | null) => {
    setImportFile(file);
    setImportAttempt((value) => value + 1);
  };
  const [reviewMatter, setReviewMatter] = useState<Matter | null>(null);
  const [reviewClipboard, setReviewClipboard] = useState(false);
  const askPanel = useRef<HTMLDivElement>(null);
  const [aiKeyRequest, setAiKeyRequest] = useState(0);
  const guideVisible = guide !== undefined && guide !== null;
  const {
    view,
    setView,
    record,
    setRecord,
    explore,
    setExplore,
    healthTab,
    setHealthTab,
    connectionSection,
    setConnectionSection,
  } = usePanelNavigation(props.navigation, !!props.initialChatDraft);
  useEffect(() => {
    if (view !== "settings") setOpenMoveForm(false);
  }, [view]);
  const [openedPlugins, setOpenedPlugins] = useState<string[]>([]);
  const pluginRemoved = useCallback(
    (id: string) => {
      setExplore((current) => (current === id ? "footprints" : current));
      setOpenedPlugins((current) => current.filter((opened) => opened !== id));
      window.dispatchEvent(new Event("kaitu:plugins-changed"));
    },
    [setExplore],
  );
  useEffect(() => {
    setOpenedPlugins((current) => {
      const installed = current.filter((id) => pluginModules.some((entry) => entry.id === id));
      return view === "explore" &&
        pluginModules.some((entry) => entry.id === explore) &&
        !installed.includes(explore)
        ? [...installed, explore]
        : installed;
    });
  }, [view, explore, pluginModules]);
  const availableModules = [
    ...exploreModules.filter((entry) => entry.id !== "life-map" || props.loadLifeAtlas),
    ...pluginModules,
  ];
  const firstExplore =
    exploreEntries?.find((id) => availableModules.some((entry) => entry.id === id)) ?? "modules";
  useEffect(() => {
    if (exploreEntries)
      setExplore((current) =>
        current.startsWith("plugin:") && !pluginModules.some((entry) => entry.id === current)
          ? "footprints"
          : current === "modules" || current === "loading" || exploreEntries.includes(current)
            ? current
            : firstExplore,
      );
  }, [exploreEntries, firstExplore, pluginModules, setExplore]);
  const [data, setData] = useState<OverviewData | null>(null);
  const [homeState, setHomeState] = useState<
    (import("@kaitu/core").HomeState & { inboxCount?: number }) | null
  >(null);
  const workspaceRoot = data?.root;
  const inboxActive = !!homeState?.inboxCount;
  const [liveInboxCount, setLiveInboxCount] = useState<number | null>(null);
  useEffect(() => {
    if (!inboxActive) {
      setLiveInboxCount(null);
      return;
    }
    // 接收逐份计数时不触发首页、资料页等通用刷新。
    const stream = new EventSource("/api/events");
    stream.addEventListener("inbox", (event) => setLiveInboxCount(Number(event.data)));
    return () => stream.close();
  }, [inboxActive]);
  const inboxCount = inboxActive ? (liveInboxCount ?? homeState?.inboxCount) : 0;
  const homeRoot = homeState?.data?.portrait?.root;
  // Today can identify the workspace before the full overview. During a move,
  // wait for the two projections to agree before opening the next conversation.
  const askRoot =
    workspaceRoot && homeRoot && workspaceRoot !== homeRoot ? undefined : (workspaceRoot ?? homeRoot);
  const [memoryReceipt, setMemoryReceipt] = useState<
    ({ root?: string; view: View } & MemoryImportReceipt) | null
  >(null);
  useEffect(() => {
    setMemoryReceipt((receipt) =>
      receipt && receipt.root === workspaceRoot && receipt.view === view ? receipt : null,
    );
  }, [workspaceRoot, view]);
  const resultOwners = useRef(new Map<string, ReturnType<typeof createTodayBoardSession>>());
  const ownerRoot = workspaceRoot ?? "";
  const resultOwner =
    resultOwners.current.get(ownerRoot) ?? createTodayBoardSession(ownerRoot, undefined, props.resultDraft);
  resultOwners.current.set(ownerRoot, resultOwner);
  const todaySession = useRef({ root: workspaceRoot, board: resultOwner });
  todaySession.current = { root: workspaceRoot, board: resultOwner };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Leaving a page expires its short undo affordance.
  useEffect(() => () => resultOwner.expire(), [resultOwner, view]);
  const [exploreFacts, setExploreFacts] = useState<{
    root: string;
    hometown?: boolean;
    experiences?: number;
    newsTopics?: number;
    directions?: number;
  } | null>(null);
  const [failedExploreSummaries, setFailedExploreSummaries] = useState<string[]>([]);
  const [exploreAttempt, setExploreAttempt] = useState(0);
  // Read only on entering Explore or an explicit retry, never on unrelated workspace notifications.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit retry refreshes failed projections.
  useEffect(() => {
    let active = true;
    setExploreFacts(null);
    setFailedExploreSummaries([]);
    if (!workspaceRoot || view !== "explore") return;
    void Promise.allSettled([props.loadLifeMap(), props.loadNews(), props.loadExploration()]).then(
      ([map, news, directions]) => {
        if (!active) return;
        setExploreFacts({
          root: workspaceRoot,
          ...(map.status === "fulfilled"
            ? {
                hometown: !!map.value.hometown && map.value.hometown.status !== "missing",
                experiences: map.value.experiences.length,
              }
            : {}),
          ...(news.status === "fulfilled" ? { newsTopics: news.value.keywords?.length ?? 0 } : {}),
          ...(directions.status === "fulfilled" ? { directions: directions.value.directions.length } : {}),
        });
        setFailedExploreSummaries([
          ...(map.status === "rejected" ? ["footprints"] : []),
          ...(news.status === "rejected" ? ["news"] : []),
          ...(directions.status === "rejected" ? ["directions"] : []),
        ]);
      },
    );
    return () => {
      active = false;
    };
  }, [view, workspaceRoot, props.loadLifeMap, props.loadNews, props.loadExploration, exploreAttempt]);
  useEffect(() => {
    let active = true;
    void props
      .loadPreferences()
      .then((value) => {
        if (active)
          setAdoptedTasks(
            value.todayAdoptions && value.todayAdoptions.workspace === workspaceRoot
              ? value.todayAdoptions
              : { day: "", ids: [] },
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [workspaceRoot, props.loadPreferences]);
  const [slot, setSlot] = useState<{ file: string; id: string } | null>(null);
  const [calendar, setCalendar] = useState<CalendarData | null>(null);
  // Navigation owns unsaved input; no files, query results or whole pages are retained.
  const libraryRoot = askRoot;
  const [librarySearch, setLibrarySearch] = useState<{ root?: string; query: string }>({ query: "" });
  useLayoutEffect(() => {
    if (!libraryRoot) return;
    setLibrarySearch((current) =>
      current.root === libraryRoot
        ? current
        : { root: libraryRoot, query: current.root ? "" : current.query },
    );
  }, [libraryRoot]);
  const [learningTopics, setLearningTopics] = useState<Record<string, string>>({});
  const [learningDrafts, setLearningDrafts] = useState<Record<string, LearningDraft>>({});
  const learningSaves = useRef(new Map<string, ReturnType<LibraryProps["saveLearning"]>>());
  const learningTopic = learningTopics[workspaceRoot ?? ""] ?? "";
  const draftKey = JSON.stringify([workspaceRoot, learningTopic]);
  const setLearningTopic = (topic: string) => {
    if (workspaceRoot) setLearningTopics((current) => ({ ...current, [workspaceRoot]: topic }));
  };
  const updateLearningDraft = (key: string, draft: LearningDraft | null) => {
    setLearningDrafts((current) => {
      const next = { ...current };
      if (draft) next[key] = draft;
      else delete next[key];
      return next;
    });
  };
  const loadLearning = useCallback(
    async (topic: string) => {
      // Reopening during a save waits for that write, then reads its actual result.
      await learningSaves.current.get(JSON.stringify([workspaceRoot, topic]))?.catch(() => {});
      return props.loadLearning(topic);
    },
    [workspaceRoot, props.loadLearning],
  );
  const saveLearning: LibraryProps["saveLearning"] = (input) => {
    const key = JSON.stringify([workspaceRoot, input.topic]);
    const pending = learningSaves.current.get(key);
    if (pending) return pending;
    setLearningDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyLearningDraft), saving: true },
    }));
    const saving = Promise.resolve()
      .then(() => props.saveLearning(input))
      .then((value) => {
        setLearningDrafts((current) => {
          if (current[key]?.operationId !== input.operationId) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
        return value;
      })
      .finally(() => {
        learningSaves.current.delete(key);
        setLearningDrafts((current) =>
          current[key] ? { ...current, [key]: { ...current[key], saving: false } } : current,
        );
      });
    learningSaves.current.set(key, saving);
    return saving;
  };
  const [learningSource, setLearningSource] = useState<LearningSource>();
  const [libraryEntry, setLibraryEntry] = useState<InboxEntry>();
  const [libraryFile, setLibraryFile] = useState<string>();
  const [noteContext, setNoteContext] = useState<{ title: string; prompt: string } | null>(null);
  const [libraryGoal, setLibraryGoal] = useState<string>();
  const [projectFocus, setProjectFocus] = useState<string>();
  const [directionFocus, setDirectionFocus] = useState<string>();
  const [recordOrigin, setRecordOrigin] = useState<"overview" | "life-map" | "directions">();
  useEffect(() => {
    if (view !== "records" || record !== "projects" || !libraryGoal) return;
    const target = document.getElementById(`plan-${libraryGoal}`);
    if (!target) return;
    const details = target.closest("details");
    if (details) details.open = true;
    target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({ block: "center" });
  }, [view, record, libraryGoal]);
  const [libraryState, setLibraryState] = useState<{ root: string | undefined; data: LibraryData } | null>(
    null,
  );
  const [libraryFailure, setLibraryFailure] = useState<{ root: string | undefined; message: string } | null>(
    null,
  );
  const libraryReadError = libraryFailure?.root === workspaceRoot ? libraryFailure?.message : undefined;
  const retryLibrary = useRef<() => void>(() => {});
  const library = libraryState?.root === workspaceRoot ? (libraryState?.data ?? null) : null;
  const currentWorkspace = useRef(workspaceRoot);
  currentWorkspace.current = workspaceRoot;
  const setLibrary = useCallback(
    (value: LibraryData) => {
      if (currentWorkspace.current === workspaceRoot) setLibraryState({ root: workspaceRoot, data: value });
    },
    [workspaceRoot],
  );
  useEffect(() => {
    if (!workspaceRoot) return;
    setLearningSource(undefined);
    setLibraryFile(undefined);
    setLibraryEntry(undefined);
    setLibraryGoal(undefined);
    setProjectFocus(undefined);
    setDirectionFocus(undefined);
    setRecordOrigin(undefined);
  }, [workspaceRoot]);
  const [personal, setPersonal] = useState<MeData | null>(null);
  const exploreContent =
    data &&
    personal &&
    exploreFacts &&
    exploreFacts.root === workspaceRoot &&
    exploreFacts.hometown !== undefined &&
    exploreFacts.experiences !== undefined &&
    exploreFacts.newsTopics !== undefined &&
    exploreFacts.directions !== undefined
      ? {
          ...exploreFacts,
          hometown: exploreFacts.hometown,
          experiences: exploreFacts.experiences,
          newsTopics: exploreFacts.newsTopics,
          directions: exploreFacts.directions,
          healthRecords: data.sections.find((section) => section.id === "health")?.count ?? 0,
          goals: personal.goals.length,
        }
      : null;
  // Today already has the current workspace's goal cards before the full overview is ready.
  // Do not interpret absent, stale or failed projections as proof of an empty workspace.
  const home = homeState?.data;
  const knownGoal =
    !homeState?.loading &&
    !homeState?.error &&
    home?.portrait?.root &&
    (!workspaceRoot || home.portrait.root === workspaceRoot) &&
    home.threads.some((thread) => thread.kind === "goal");
  const exploreStart = exploreEntries
    ? (exploreDestination(
        exploreEntries,
        exploreContent ?? {
          ...(exploreFacts?.root === workspaceRoot ? exploreFacts : {}),
          healthRecords: data?.sections.find((section) => section.id === "health")?.count,
          goals: knownGoal ? 1 : undefined,
        },
        availableModules.map(({ id }) => id),
      ) ?? (failedExploreSummaries.length ? firstExplore : null))
    : null;
  useEffect(() => {
    if (exploreStart) setExplore((current) => (current === "loading" ? exploreStart : current));
  }, [exploreStart, setExplore]);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [captureOpen, setCaptureOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [commandCity, setCommandCity] = useState<string>();
  const [commandCityRequest, setCommandCityRequest] = useState(0);
  const [handoverOpen, setHandoverOpen] = useState(false);
  useEffect(() => {
    if (handoverOpen) {
      const panel = document.getElementById("home-handover");
      panel?.focus();
      panel?.scrollIntoView({ block: "start" });
    }
  }, [handoverOpen]);
  useEffect(() => {
    if (captureOpen && view === "overview") document.getElementById("capture-text")?.focus();
  }, [captureOpen, view]);
  useEffect(() => {
    const loadHome = props.loadHome;
    if (!loadHome) return;
    let live = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void loadHome()
        .then((value) => {
          if (live && revision === request) setHomeState(value);
        })
        .catch(() => {
          if (live && revision === request)
            setHomeState((current) => ({
              data: current?.data ?? null,
              loading: false,
              error: "首页读取失败",
            }));
        });
    };
    refresh();
    const unsubscribe = props.subscribeHome
      ? props.subscribeHome((value) => {
          revision++;
          if (live) setHomeState(value);
        })
      : props.subscribe?.(refresh);
    return () => {
      live = false;
      unsubscribe?.();
    };
  }, [props.loadHome, props.subscribe, props.subscribeHome]);
  const openLifePortrait = props.openLifePortrait;
  const homeReady = !props.loadHome || !!homeState?.data || !!homeState?.error;
  const homePresentation = data ?? homeState?.presentation;
  const readWarnings = data?.warnings ?? homeState?.presentation?.warnings ?? [];
  const homeOperation = useRef<{ text: string; id: string; path?: string } | null>(null);
  const homeSaving = useRef(false);
  const homeDraftVersion = useRef(0);
  const [homeSaveState, setHomeSaveState] = useState<"saving" | "saved" | null>(null);
  useEffect(() => {
    if (homeSaveState !== "saved" || view !== "overview") return;
    const timer = setTimeout(() => setHomeSaveState(null), 3000);
    return () => clearTimeout(timer);
  }, [homeSaveState, view]);
  const saveHome = async (text: string) => {
    if (!props.captureOnce || homeSaving.current || !text.trim()) return;
    homeSaving.current = true;
    const draftVersion = homeDraftVersion.current;
    setHomeSaveState("saving");
    try {
      const content = text.trim();
      if (homeOperation.current?.text !== content)
        homeOperation.current = { text: content, id: crypto.randomUUID() };
      const operation = homeOperation.current;
      const receipt = operation.path
        ? { status: "saved", path: operation.path }
        : await props.captureOnce(content, operation.id);
      if (receipt.status !== "saved" || !receipt.path)
        throw new Error(
          t(
            "保存结果不明，请保留原文并检查资料。",
            "Save status is uncertain. Keep the text and check Library.",
          ),
        );
      operation.path = receipt.path;
      if (homeDraftVersion.current === draftVersion) setHomeAskText("");
      setHomeAskError("");
      homeOperation.current = null;
      setHomeSaveState("saved");
    } catch (error) {
      setHomeSaveState(null);
      setHomeAskError(error instanceof Error ? error.message : String(error));
    } finally {
      homeSaving.current = false;
    }
  };
  const [homeAskText, setHomeAskText] = useState("");
  const [homeAskError, setHomeAskError] = useState("");
  const [promptDraft, setPromptDraft] = useState(props.initialChatDraft ?? "");
  const [promptRequest, setPromptRequest] = useState(props.initialChatDraft ? 1 : 0);
  const [promptNewConversation, setPromptNewConversation] = useState(false);
  const [askPluginOrigin, setAskPluginOrigin] = useState<string>();
  const askPlugin = pluginModules.find((entry) => entry.id === askPluginOrigin);
  const handoffPending = useRef(false);
  // Reset after the submitted prompt has been rendered in Ask.
  // biome-ignore lint/correctness/useExhaustiveDependencies: promptRequest signals each handoff.
  useEffect(() => {
    handoffPending.current = false;
  }, [promptRequest]);
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [askVisited, setAskVisited] = useState(false);
  const [portraitDraft, setPortraitDraft] = useState<PortraitDraft>();
  const [inlineAsk, setInlineAsk] = useState(false);
  const askOrigin = useRef<HTMLElement | null>(null);
  const askLauncher = useRef<HTMLButtonElement>(null);
  const restoreAskFocus = useRef(false);
  const openInlineAsk = () => {
    setPortraitDraft(undefined);
    if (!inlineAsk) askOrigin.current = document.activeElement as HTMLElement | null;
    setAskVisited(true);
    setInlineAsk(true);
  };
  useEffect(() => {
    if (inlineAsk) {
      const field = askPanel.current?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)");
      (field ?? askPanel.current)?.focus();
    } else if (restoreAskFocus.current) {
      restoreAskFocus.current = false;
      (askOrigin.current?.isConnected ? askOrigin.current : askLauncher.current)?.focus();
    }
  }, [inlineAsk]);
  const closeInlineAsk = () => {
    setPortraitDraft(undefined);
    restoreAskFocus.current = true;
    setInlineAsk(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigation dismisses the contextual panel.
  useEffect(() => {
    setInlineAsk(false);
    setPortraitDraft(undefined);
  }, [view]);
  const askWorkspace = useRef(askRoot);
  const switchingAskRoot = !!askWorkspace.current && askWorkspace.current !== askRoot;
  useLayoutEffect(() => {
    if (switchingAskRoot) {
      setPromptDraft("");
      setPromptRequest(0);
      setPromptNewConversation(false);
      setAskPluginOrigin(undefined);
      setInlineAsk(false);
      setPortraitDraft(undefined);
    }
    askWorkspace.current = askRoot;
  }, [askRoot, switchingAskRoot]);
  const [configureRequest, setConfigureRequest] = useState(0);
  const [configureBuiltin, setConfigureBuiltin] = useState(false);
  const [theme, setTheme] = useState(() =>
    document.body.hasAttribute("data-ds-dark-theme") || matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  );
  const overviewReads = useRef<ReturnType<typeof createOverviewRefresh> | null>(null);
  const writing = useRef(false);
  const refreshPending = useRef(false);
  const refresh = useCallback(() => overviewReads.current?.refresh() ?? Promise.resolve(), []);
  const refreshWorkspace = useCallback(() => {
    overviewReads.current?.invalidate();
    return refresh();
  }, [refresh]);
  // The standalone direction board only shows planning and profile data. On leaving it,
  // or when the workspace changes, refresh the full overview before reusing its other sections.
  const planningRoot =
    view === "explore" && explore === "directions" && !guideVisible && props.loadPlanningGoals
      ? workspaceRoot
      : undefined;
  useLayoutEffect(() => {
    if (!locale) return;
    // Today already has its own live projection. Don't put all secondary reads
    // ahead of a click on another tab in the standalone server's single JS thread.
    let first = !!props.loadHome;
    const reads = createOverviewRefresh(async (current) => {
      setError("");
      const update = async <T,>(load: () => Promise<T>, apply: (value: T) => void) => {
        try {
          const value = await load();
          if (current()) apply(value);
        } catch (err) {
          if (current()) setError(err instanceof Error ? err.message : String(err));
        }
      };
      if (planningRoot && props.loadPlanningGoals) {
        try {
          const board = await props.loadPlanningGoals();
          if (!current()) return;
          if (board.root === planningRoot) {
            setData((previous) =>
              previous?.root === board.root
                ? { ...previous, plans: { ...previous.plans, goals: board.goals } }
                : previous,
            );
            await update(props.loadMe, setPersonal);
            return;
          }
        } catch {
          // The full projection reports malformed rows or documents with its normal warnings.
        }
        if (!current()) return;
      }
      const overview = update(props.load, setData);
      if (first) {
        first = false;
        await overview;
        if (!current()) return;
      }
      await Promise.all([
        overview,
        update(props.loadCalendar, setCalendar),
        update(props.loadMe, setPersonal),
        update(
          () => props.loadOnboarding(locale),
          (introduction) => {
            setOnboarding(introduction);
            setGuide((current) => (current === undefined ? null : current));
          },
        ),
      ]);
    });
    overviewReads.current = reads;
    // The first screen uses its own projection; unrelated reads start after React can paint it.
    const timer = homeReady ? setTimeout(() => void reads.refresh(), 0) : undefined;
    return () => {
      clearTimeout(timer);
      reads.invalidate();
      overviewReads.current = null;
    };
  }, [
    locale,
    homeReady,
    planningRoot,
    props.loadPlanningGoals,
    props.loadHome,
    props.load,
    props.loadCalendar,
    props.loadMe,
    props.loadOnboarding,
  ]);
  useEffect(
    () =>
      homeReady
        ? props.subscribe?.(() => {
            // 本机写入的通知由 run 的写后刷新接住，不同时发起另一整组读取。
            if (writing.current) refreshPending.current = true;
            else void refresh();
          })
        : undefined,
    [props.subscribe, refresh, homeReady],
  );
  // 资料只在进入资料页时读；今天页不等待归档原文、财务和全部笔记。
  useEffect(() => {
    if (view !== "records" || !workspaceRoot) return;
    let sequence = 0;
    const load = async () => {
      const seq = ++sequence;
      try {
        const value = await props.loadLibrary({
          section: record === "notes" || record === "health" ? record : record ? "summary" : undefined,
        });
        if (seq === sequence) {
          setLibrary(value);
          setLibraryFailure(null);
        }
      } catch (err) {
        if (seq === sequence)
          setLibraryFailure({
            root: workspaceRoot,
            message: err instanceof Error ? err.message : String(err),
          });
      }
    };
    retryLibrary.current = () => void load();
    void load();
    const off = props.subscribe?.(() => void load());
    return () => {
      sequence++;
      off?.();
    };
  }, [view, record, workspaceRoot, props.loadLibrary, props.subscribe, setLibrary]);
  useEffect(() => {
    if (view === "ask") setAskVisited(true);
  }, [view]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () =>
      setTheme(document.body.hasAttribute("data-ds-dark-theme") || media.matches ? "dark" : "light");
    update();
    media.addEventListener("change", update);
    const observer = new MutationObserver(update);
    observer.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
    return () => {
      media.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    // The DSH plugin leaves the host's Settings shortcut untouched.
    if (props.hosted || !props.renderAsk) return;
    const openSettings = () => {
      setConnectionSection("overview");
      setView("settings");
    };
    const shortcut = (event: KeyboardEvent) => {
      if (event.metaKey && !event.ctrlKey && !event.altKey && event.key === ",") {
        event.preventDefault();
        openSettings();
      }
    };
    document.addEventListener("keydown", shortcut);
    window.addEventListener("kaitu:settings", openSettings);
    return () => {
      document.removeEventListener("keydown", shortcut);
      window.removeEventListener("kaitu:settings", openSettings);
    };
  }, [props.hosted, props.renderAsk, setConnectionSection, setView]);
  const run = async (operation: () => Promise<unknown>) => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      // 到这里之前的通知已被本次读取覆盖；读取期间的新变化仍要补读，不能丢外部编辑。
      refreshPending.current = false;
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      writing.current = false;
      setBusy(false);
      if (refreshPending.current) {
        refreshPending.current = false;
        void refresh();
      }
    }
  };
  const openRecord = (id: string) => {
    setLibraryEntry(undefined);
    setLibraryFile(undefined);
    setLibraryGoal(undefined);
    setProjectFocus(undefined);
    setDirectionFocus(undefined);
    setRecordOrigin(undefined);
    setCalendarAdding(false);
    setFinanceImporting(false);
    setRecord(modules.some(([key]) => key === id) ? id : "");
    setView("records");
  };
  const openTarget = (target: RecordTarget, origin?: "overview" | "life-map" | "directions") => {
    if (target.kind === "direction") {
      setDirectionFocus(target.id);
      setExplore("directions");
      setView("explore");
    } else {
      openRecord("projects");
      if (target.kind === "project") setProjectFocus(target.id);
      else setLibraryGoal(target.id);
    }
    setRecordOrigin(origin);
  };
  const recordBackLabel =
    recordOrigin === "overview"
      ? t("← 今天", "← Today")
      : recordOrigin === "life-map"
        ? t("← 人生地图", "← Life map")
        : t("← 方向", "← Directions");
  const returnToRecordOrigin = () => {
    setDirectionFocus(undefined);
    setRecordOrigin(undefined);
    if (recordOrigin === "overview") setView("overview");
    else {
      setExplore(recordOrigin ?? "directions");
      setView("explore");
    }
  };
  const prompt = (text: string, newConversation = false) => {
    setAskPluginOrigin(undefined);
    setPromptNewConversation(newConversation);
    setPromptDraft(text);
    setPromptRequest((id) => id + 1);
    if (props.renderAsk) {
      if (view !== "ask") {
        openInlineAsk();
      }
    } else props.onPrompt(text);
  };
  const handoffAsk = (text: string, pluginId?: string) => {
    if (handoffPending.current || !props.renderAsk) return false;
    const event = new Event("kaitu:before-ask-draft", { cancelable: true });
    if (!window.dispatchEvent(event)) return false;
    handoffPending.current = true;
    prompt(text, true);
    setAskPluginOrigin(pluginId);
    return true;
  };
  const askNext = (item: { title: string; module: string }) =>
    prompt(
      t(
        `帮我完成「${item.title}」（来自${item.module}）。先看开图里相关的已有资料，缺少的信息一次问我一个问题。根据我的回答补全并写回对应资料，最后简短告诉我更新了什么。`,
        `Help me with “${item.title}” from ${item.module}. Read the related Kaitu notes first. Ask one question at a time for missing information, update the relevant notes from my answers, then briefly tell me what changed.`,
      ),
    );
  const openSection = (id: string) => {
    if (id === "me") setView("profile");
    else if (["explore", "health", "feed", "directions"].includes(id)) {
      setExplore(
        id === "feed"
          ? "news"
          : id === "directions"
            ? "directions"
            : id === "explore"
              ? (exploreStart ?? "loading")
              : "health",
      );
      setView("explore");
    } else openRecord(["learning", "decisions"].includes(id) ? "notes" : id);
  };
  const manageAi = (builtin = false) => {
    if (props.hosted) {
      setView("ask");
      return;
    }
    if (props.renderAsk) {
      setConfigureBuiltin(builtin);
      setConfigureRequest((n) => n + 1);
      setView("ask");
    } else setView("connections");
  };
  const openAskSettings = (section: "ai" | "local-ai") => {
    setConnectionSection(section);
    if (section === "ai") setAiKeyRequest((n) => n + 1);
    setView("settings");
  };
  const openSource = (source: string) => {
    if (source === "calendar" || source === "finance") {
      openRecord(source);
      setCalendarAdding(source === "calendar");
      setFinanceImporting(source === "finance");
    } else if (source === "mail") {
      setConnectionSection("channels");
      setChannelFocus(true);
      setView("connections");
    }
  };
  const startGuide = (step = 0, source?: string) => {
    setMemoryReceipt(null);
    setGuideKey((current) => current + 1);
    setGuideSource(source);
    setGuide(step);
    setView("overview");
    if (source) openSource(source);
  };
  /** 「在原来的 AI 里继续」贴回的回答：先存原文，再读成待核对草稿，打开核对页。 */
  const handoverAnswer = async (answer: string) => {
    const matter = await props.saveOnboardingMatter(answer);
    await props.pasteOnboardingMatter(matter.source, answer, uiLocale);
    await refresh();
    startGuide(1);
  };
  const changeLocale = async (next: Locale | null) => {
    const saved = await props.savePreferences({ locale: next });
    const resolved = await props.loadPreferences(browserLocale()).catch(() => ({
      ...saved,
      locale: next ?? systemLocale(),
      followSystem: next === null,
    }));
    setLocale(resolved.locale ?? systemLocale());
    setFollowSystem(resolved.followSystem ?? false);
    setExploreEntries(resolved.exploreEntries ?? [...defaultExploreEntries]);
  };
  const child = {
    ...props,
    onPrompt: prompt,
    setAvatar: async (base64: string) => {
      const avatar = await props.setAvatar(base64);
      setPersonal((me) => (me ? { ...me, avatar } : me));
      return avatar;
    },
    removeAvatar: async () => {
      await props.removeAvatar();
      setPersonal((me) => (me ? { ...me, avatar: null } : me));
    },
  };
  const closeCapture = () => {
    setCaptureOpen(false);
    requestAnimationFrame(() => document.getElementById("life-capture-start")?.focus());
  };
  const capture = (
    <section
      className={todayCss.capture}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
          event.preventDefault();
          closeCapture();
        }
      }}
    >
      <h2>{t("随手记", "Quick note")}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim() || writing.current) return;
          void run(async () => {
            await props.capture(draft.trim());
            setDraft("");
            setReceipt(
              data?.sync.organizer
                ? t("原文已保存，待每日整理", "Note saved. Daily review pending.")
                : t("原文已保存", "Note saved"),
            );
          });
        }}
      >
        <label className={css.sr} htmlFor="capture-text">
          {t("随手记一句", "Quick note")}
        </label>
        <textarea
          rows={3}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          id="capture-text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={100000}
          disabled={busy}
        />
        <button
          type="submit"
          className={`${css.btn} ${captureOpen ? css["btn-strong"] : ""}`}
          disabled={busy || !draft.trim()}
        >
          {busy ? t("正在保存…", "Saving…") : t("记下", "Add note")}
        </button>
        {captureOpen && (
          <button type="button" className={css.link} disabled={busy} onClick={closeCapture}>
            {t("收起，保留草稿", "Close, keep draft")}
          </button>
        )}
        <button
          type="button"
          className={css.link}
          onClick={() => {
            document.getElementById("capture-text")?.focus();
            setReceipt(t("请开启系统听写。", "Start system dictation."));
          }}
        >
          {t("系统听写", "System dictation")}
        </button>
      </form>
      {receipt && (
        <output className={css.saved}>
          {receipt}
          <button type="button" className={css.link} onClick={() => openRecord("inbox")}>
            {t("去收件箱看", "Open inbox")}
          </button>
        </output>
      )}
    </section>
  );
  const startMatter = (text: string) => {
    setGuideText(text);
    startGuide(1);
  };
  const adoptedCard = onboarding?.next && (
    <OnboardingNextCard
      {...props}
      key={`${onboarding.next.id}-${onboarding.next.rev}`}
      next={onboarding.next}
      onPrompt={() => askNext({ title: onboarding.next?.next ?? "", module: onboarding.next?.goal ?? "" })}
      onSchedule={() => setSlot({ file: "task", id: onboarding.next?.id ?? "" })}
      refresh={refresh}
    />
  );
  const renderTasks = (showAll = false) =>
    data && (
      <TodayTasks
        data={data}
        showAll={showAll}
        busy={busy}
        complete={(item) => void run(() => props.completeNext(item.file, item.id))}
        ask={askNext}
        schedule={(item) => setSlot({ file: item.file, id: item.id })}
        review={() => startGuide(1)}
        focusCard={adoptedCard}
        focusTaskId={onboarding?.next?.id}
        adopted={adoptedTasks.day === data.today ? adoptedTasks.ids : []}
        all={() => openRecord("projects")}
      />
    );
  // 所有目标与结果仍可展开查看，首屏只突出当前的一步。
  const resultAction: import("./result-session.js").ResultTransport = async (root, request) => {
    if (!props.resultAction)
      throw new Error(t("结果保存不可用，请重新打开", "Result saving unavailable; reopen the app"));
    const response = await props.resultAction(root, request);
    if (todaySession.current.root === root) void refresh();
    return response;
  };
  const planActions = {
    resultSession: todaySession.current.board,
    resultAction,
    addGoalNext: props.addGoalNext,
    changeNext: props.changeOnboardingNext,
    readOriginal: props.readOnboardingMatter,
    refresh,
  };
  const plansCard = data?.plans && (
    <PlansCard
      {...planActions}
      plans={data.plans}
      goalId={view === "records" && record === "projects" ? libraryGoal : undefined}
      open={(section) => (section === "projects" ? openRecord("projects") : openSection("directions"))}
    />
  );
  const currentCommandStep = () => {
    const board = todaySession.current.board;
    const state = board.read();
    return (
      state.receipt?.step ??
      (!state.showLatest ? board.operation.current?.step : undefined) ??
      homeState?.data?.steps?.find((step) => step.key === state.selected) ??
      homeState?.data?.steps?.[0] ??
      homeState?.data?.threads.find((thread) => thread.next)?.next
    );
  };
  const commandCurrent = currentCommandStep();
  const askContext = view === "records" && record === "notes" ? noteContext : null;
  const askTitle =
    askContext?.title ??
    (view === "overview"
      ? commandCurrent?.title
      : view === "records"
        ? (data?.plans.goals.find((goal) => goal.id === libraryGoal)?.title ??
          homeState?.data?.threads.find((thread) => thread.kind === "project" && thread.id === projectFocus)
            ?.title)
        : view === "explore"
          ? homeState?.data?.threads.find((thread) => thread.id === directionFocus)?.title
          : undefined);
  const commandActions: KaituCommand[] = [
    {
      id: "capture",
      label: t("记一条", "Quick note"),
      icon: "✎",
      shortcut: "⌘N",
      run: () => {
        setInlineAsk(false);
        setView("overview");
        setGuide(null);
        if (!props.loadHome) setCaptureOpen(true);
        requestAnimationFrame(() => {
          const field = document.getElementById(props.loadHome ? "today-ask" : "capture-text");
          field?.focus();
          field?.scrollIntoView({ block: "center" });
        });
      },
    },
    ...(props.renderAsk
      ? [
          {
            id: "ask",
            label: askTitle ? t(`问问「${askTitle}」`, `Ask about “${askTitle}”`) : t("问问", "Ask"),
            icon: "○",
            shortcut: "⌘J",
            run: () => {
              if (inlineAsk && view !== "ask" && !askContext) {
                closeInlineAsk();
                return;
              }
              if (askContext) prompt(askContext.prompt);
              else {
                const title = view === "overview" ? currentCommandStep()?.title : askTitle;
                if (title)
                  askNext({
                    title,
                    module:
                      view === "overview"
                        ? t("今天", "Today")
                        : view === "records"
                          ? t("资料", "Library")
                          : t("开图", "Explore"),
                  });
                else openInlineAsk();
              }
            },
          },
        ]
      : []),
    ...(props.resultAction &&
    !todaySession.current.board.read().receipt &&
    commandCurrent?.file &&
    commandCurrent.precondition
      ? [
          {
            id: "complete",
            label: t(`完成「${commandCurrent.title}」`, `Complete “${commandCurrent.title}”`),
            icon: "✓",
            shortcut: "⌘↩",
            run: () => {
              setView("overview");
              setGuide(null);
              requestAnimationFrame(() => window.dispatchEvent(new Event("kaitu:complete-current")));
            },
          },
        ]
      : []),
  ];
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setCommandsOpen((open) => !open);
        return;
      }
      const action = commandActions.find(
        (item) => item.id === (key === "n" ? "capture" : key === "j" ? "ask" : ""),
      );
      if (action) {
        event.preventDefault();
        setCommandsOpen(false);
        action.run();
        return;
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const readCommandSources = useCallback(
    (prepareSearch = false) =>
      Promise.allSettled([
        Promise.resolve().then(() => props.loadLifeMap?.()),
        Promise.resolve().then(() => props.loadExploration?.()),
        Promise.resolve().then(() =>
          props.loadLibrary({ section: "notes", ...(prepareSearch ? { prepareSearch } : {}) }),
        ),
      ] as const),
    [props.loadLifeMap, props.loadExploration, props.loadLibrary],
  );
  const commandSources = useRef<{ root: string; pending: ReturnType<typeof readCommandSources> } | undefined>(
    undefined,
  );
  const firstScreenVisible =
    view !== "overview" ||
    guideVisible ||
    (!!homePresentation && (guide !== undefined || !!homeState?.data || !!homeState?.error));
  const searchRoot = firstScreenVisible ? workspaceRoot : undefined;
  useEffect(() => {
    if (!searchRoot || typeof requestAnimationFrame !== "function") return;
    // Two animation frames leave a paint between committing the screen and starting background reads.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        commandSources.current = { root: searchRoot, pending: readCommandSources(true) };
      });
    });
    const clear = () => {
      commandSources.current = undefined;
    };
    const unsubscribe = props.subscribe?.(clear);
    return () => {
      cancelAnimationFrame(frame);
      clear();
      unsubscribe?.();
    };
  }, [searchRoot, readCommandSources, props.subscribe]);
  const loadCommands = async (): Promise<CommandLoadResult> => {
    const values: KaituCommand[] = (homeState?.data?.threads ?? []).map((thread) => ({
      id: thread.key,
      label: thread.title,
      detail:
        thread.kind === "project"
          ? t("项目", "Project")
          : thread.kind === "goal"
            ? t("目标", "Goal")
            : t("笔记", "Note"),
      run: () =>
        thread.kind === "learning"
          ? openCommandNote(thread.file)
          : openTarget({ kind: thread.kind, id: thread.id }, "overview"),
    }));
    const prefetched = commandSources.current;
    commandSources.current = undefined;
    const [map, exploration, notes] = await (prefetched && prefetched.root === workspaceRoot
      ? prefetched.pending
      : readCommandSources());
    if (map.status === "fulfilled" && map.value) {
      const places = new Map(
        map.value.features.map((feature) => [cityKey(feature.properties.place), feature.properties.place]),
      );
      for (const [id, place] of places)
        values.push({
          id: `city:${id}`,
          label: place.name,
          detail: t("足迹", "Places"),
          icon: "●",
          run: () => {
            setCommandCity(id);
            setCommandCityRequest((request) => request + 1);
            setExplore("footprints");
            setView("explore");
          },
        });
    }
    if (exploration.status === "fulfilled" && exploration.value)
      for (const item of exploration.value.directions)
        values.push({
          id: `direction:${item.id}`,
          label: item.title,
          detail: t("方向", "Direction"),
          run: () => openTarget({ kind: "direction", id: item.id }),
        });
    if (notes.status === "fulfilled" && notes.value)
      for (const item of notes.value.notes ?? [])
        values.push({
          id: `note:${item.file}`,
          label: item.title,
          detail: item.kind === "决定" ? t("决策", "Decision") : t("笔记", "Note"),
          run: () => openCommandNote(item.file),
        });
    return {
      items: values,
      failedSources: [
        ...(map.status === "rejected" || map.value?.warnings?.length ? [t("足迹", "Places")] : []),
        ...(exploration.status === "rejected" || exploration.value?.warnings?.length
          ? [t("方向", "Directions")]
          : []),
        ...(notes.status === "rejected" || notes.value?.warnings?.length
          ? [t("笔记与决策", "Notes and decisions")]
          : []),
      ],
    };
  };
  function openCommandNote(file: string) {
    openRecord("notes");
    setLearningTopic(file.startsWith("learning/") ? (file.split("/")[1] ?? "") : "");
    setLibraryFile(file.startsWith("learning/") ? undefined : file);
  }
  const selectedExplore = availableModules.find((entry) => entry.id === explore);
  const explorePages: Record<ExploreModule["id"], ReactNode> = {
    "life-map":
      props.loadLifeAtlas && props.generateLifeAtlas && props.changeLifeAtlas ? (
        <LifeAtlasPage
          key={workspaceRoot}
          loadLifeAtlas={props.loadLifeAtlas}
          loadLifeAtlasProgress={props.loadLifeAtlasProgress}
          generateLifeAtlas={props.generateLifeAtlas}
          changeLifeAtlas={props.changeLifeAtlas}
          subscribe={props.subscribe}
          openRecord={(target) => openTarget(target, "life-map")}
        />
      ) : null,
    health: (
      <HealthPage
        {...child}
        {...(props.navigation ? { selectedTab: healthTab, onSelectTab: setHealthTab } : {})}
      />
    ),
    jobs: (
      <WorkPage
        {...child}
        openProjects={(slug) => {
          openRecord("projects");
          if (slug) setProjectFocus(slug);
        }}
      />
    ),
    footprints: (
      <MapPage
        {...child}
        {...(commandCity ? { initialCity: commandCity, initialCityRequest: commandCityRequest } : {})}
      />
    ),
    news: (
      <NewsPage
        {...child}
        onLearn={(item) => {
          setLearningSource({
            title: item.title,
            ...(item.url ? { url: item.url } : {}),
            ...(item.summary ? { summary: item.summary } : {}),
          });
          openRecord("notes");
        }}
      />
    ),
    directions: (
      <DirectionsPage
        {...child}
        key={directionFocus ?? "directions"}
        initialDirection={directionFocus}
        onBack={
          directionFocus
            ? recordOrigin
              ? returnToRecordOrigin
              : () => setDirectionFocus(undefined)
            : undefined
        }
        backLabel={recordOrigin ? recordBackLabel : undefined}
        goals={personal?.goals}
        onConnect={() => openAskSettings("ai")}
        planningContent={
          <>
            {props.loadDirectionMap && props.generateDirectionMap && props.dismissDirectionLink ? (
              <DirectionMap
                key={workspaceRoot}
                planGoals={data?.plans.goals}
                planActions={planActions}
                load={props.loadDirectionMap}
                generate={props.generateDirectionMap}
                dismiss={props.dismissDirectionLink}
                onConnect={() => openAskSettings("ai")}
                openProject={(slug) => {
                  openTarget({ kind: "project", id: slug }, "directions");
                }}
                openGoal={(id) => openTarget({ kind: "goal", id }, "directions")}
                openDirection={(id) => openTarget({ kind: "direction", id }, "directions")}
              />
            ) : (
              <>
                {plansCard}
                <ProgressMap
                  plans={data?.plans}
                  projects={data?.projects ?? []}
                  loadExploration={props.loadExploration}
                  subscribe={props.subscribe}
                  open={(target) => openTarget(target, "directions")}
                />
              </>
            )}
            {!data?.plans.goals.length && (
              <button type="button" className={css.btn} onClick={() => startMatter("")}>
                {t("写下想做成的事", "Write down a goal")}
              </button>
            )}
          </>
        }
      />
    ),
  };

  const importReceipt = memoryReceipt &&
    memoryReceipt.root === workspaceRoot &&
    memoryReceipt.view === view &&
    !guideVisible && (
      <section className={`${css.card} ${css.memoryReceipt}`} aria-labelledby="memory-import-receipt">
        <h2 id="memory-import-receipt" tabIndex={-1} ref={focusMemoryReceipt}>
          {t(
            `已记下 ${memoryReceipt.rows.length} 条`,
            `Saved ${memoryReceipt.rows.length} ${memoryReceipt.rows.length === 1 ? "item" : "items"}`,
          )}
        </h2>
        {memoryReceipt.rows.length > 0 && (
          <ul>
            {memoryReceipt.rows.map((row) => (
              <li key={row.id}>{row.text}</li>
            ))}
          </ul>
        )}
        {memoryReceipt.choicesError && (
          <p role="alert" className={css.error}>
            {t("未能保存引导选项", "Could not save setup preferences")}: {memoryReceipt.choicesError}
          </p>
        )}
      </section>
    );

  return (
    <div
      className={`${css.app} ${props.loadHome ? css.referenceApp : ""}`}
      data-theme={theme}
      lang={t("zh-CN", "en")}
    >
      <header className={css.top}>
        <div className={css.brand}>
          <KaituMark size={26} />
          <span className={css.brandName}>{t("开图", "Kaitu")}</span>
        </div>
        <nav className={css.tabs} aria-label={t("主要导航", "Main navigation")}>
          {[
            ...[
              ["overview", t("今天", "Today")],
              ["explore", t("开图", "Explore")],
              ["records", t("资料", "Library")],
            ],
            ...(props.renderAsk ? [["ask", t("问问", "Ask")]] : []),
          ].map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-current={view === id ? "page" : undefined}
              onClick={() => {
                setView(id as View);
                setRecordOrigin(undefined);
                setDirectionFocus(undefined);
                if (id === "overview") void refresh();
                if (id === "explore") setExplore(exploreStart ?? "loading");
                setRecord("");
              }}
            >
              <NavigationIcon page={id} />
              <span>{label}</span>
              {id === "records" && !!data?.inboxNotes && (
                <span
                  className={css.reviewBadge}
                  aria-label={t(`${data.inboxNotes} 条要你核对`, `${data.inboxNotes} to review`)}
                >
                  {data.inboxNotes}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className={css.tools}>
          <button
            type="button"
            className={todayCss.commandTrigger}
            aria-label={t("搜索或输入动作", "Search or enter an action")}
            onClick={() => setCommandsOpen(true)}
          >
            <span aria-hidden="true">⌕</span>
            <span>{t("搜索", "Search")}</span>
            <kbd>{/Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘K" : "Ctrl+K"}</kbd>
          </button>
          <button
            type="button"
            className={css.settingsButton}
            aria-label={t("设置", "Settings")}
            aria-current={view === "settings" ? "page" : undefined}
            onClick={() => {
              setConnectionSection("overview");
              setView("settings");
            }}
          >
            <SettingsIcon />
            <span className={css.settingsLabel}>{t("设置", "Settings")}</span>
          </button>
          <button
            type="button"
            className={css.avatar}
            aria-label={t("个人档案", "Profile")}
            onClick={() => setView("profile")}
          >
            {personal?.avatar ? (
              <img src={personal.avatar} alt="" />
            ) : (
              Array.from(personal?.name || t("我", "Me"))[0]
            )}
          </button>
        </div>
      </header>
      {commandsOpen && (
        <CommandPalette
          key={workspaceRoot}
          actions={commandActions}
          load={loadCommands}
          close={() => setCommandsOpen(false)}
        />
      )}
      <main
        className={`${css.content} ${view === "ask" ? css.askContent : ""} ${view === "explore" ? css.exploreContent : ""} ${view === "overview" ? `${todayCss.page} ${props.loadHome ? css.todayContent : ""}` : ""}`}
      >
        {view !== "profile" && importReceipt}
        {props.desktopUpdate && view !== "settings" && (
          <FeatureUpdates request={props.desktopUpdate} compact />
        )}
        {(props.sessionError || error) && (
          <p className={css.error} role="alert">
            {props.sessionError
              ? t(
                  `打开开图会话失败：${props.sessionError}`,
                  `Could not open Kaitu session: ${props.sessionError}`,
                )
              : error}
          </p>
        )}
        {readWarnings.length ? (
          <details className={css.small}>
            <summary>
              {t(`${readWarnings.length} 项资料需要检查`, `${readWarnings.length} items need checking`)}
            </summary>
            {readWarnings.map((warning) => (
              <p key={JSON.stringify(warning)}>
                <WarningText warning={warning} />
              </p>
            ))}
          </details>
        ) : null}
        {inboxCount ? (
          <output className={css.small}>
            {t(`正在收进 ${inboxCount} 份`, `Receiving ${inboxCount} files`)}
          </output>
        ) : (
          guide === undefined &&
          !homeState?.data &&
          !error &&
          (view !== "overview" || !homeState?.error) && (
            <output className={css.small}>{t("正在读取开图…", "Loading Kaitu…")}</output>
          )
        )}
        {guideVisible && view !== "overview" && (
          <div className={css["sec-head"]}>
            <button
              type="button"
              className={css.link}
              onClick={() => {
                setGuide(null);
                setView("overview");
                void refresh();
              }}
            >
              {t("← 回到今天", "← Back to Today")}
            </button>
          </div>
        )}
        {onboarding && guideVisible && (
          <div hidden={!guideVisible || view !== "overview"}>
            <OnboardingPage
              {...props}
              key={guideKey}
              active={view === "overview"}
              status={onboarding}
              step={guide ?? 0}
              builtin={builtinAi}
              initialSource={guideSource}
              initialText={guideText}
              workspaceRoot={workspaceRoot}
              setStep={setGuide}
              onStatus={setOnboarding}
              refresh={refresh}
              openSource={openSource}
              onPrompt={prompt}
              onComplete={(destination, receipt) => {
                if (currentWorkspace.current !== workspaceRoot) return;
                const target = destination === "today" ? "overview" : destination;
                if (receipt) setMemoryReceipt({ root: workspaceRoot, view: target, ...receipt });
                setGuide(null);
                if (destination === "ask") manageAi(true);
                else setView(target);
                void refresh();
              }}
            />
          </div>
        )}
        {view === "overview" && slot && (
          <CalendarSlotForm
            date={calendar?.planDate ?? calendar?.today ?? t("今天", "Today")}
            close={() => setSlot(null)}
            save={async (start, end) => {
              await props.scheduleNext(slot.file, slot.id, start, end);
              await refresh();
            }}
          />
        )}
        {view === "overview" && !guideVisible && !homePresentation && homeState?.error && (
          <TodayLoadError error={homeState.error} library={() => openRecord("")} />
        )}
        {view === "overview" &&
          !guideVisible &&
          (guide !== undefined || homeState?.data || homeState?.error) &&
          homePresentation && (
            <>
              <LifeHome
                home={homeState}
                session={todaySession.current.board}
                readOriginal={props.readOnboardingMatter}
                storageTask={
                  storagePending && (
                    <section className={todayCss.storageTask} aria-label={t("存放位置", "Storage location")}>
                      <button
                        type="button"
                        className={css.link}
                        onClick={() => {
                          setOpenMoveForm(true);
                          setConnectionSection("storage");
                          setView("settings");
                        }}
                      >
                        {t("换存放位置", "Change storage location")}
                      </button>
                      {props.workspaceBackup && (
                        <>
                          <span aria-hidden="true">/</span>
                          <button
                            type="button"
                            className={css.link}
                            onClick={() => {
                              setConnectionSection("backup");
                              setView("settings");
                            }}
                          >
                            {t("从 GitHub 恢复", "Restore from GitHub")}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className={css.link}
                        aria-label={t("关闭存放位置提醒", "Dismiss storage reminder")}
                        disabled={busy}
                        onClick={() => void run(finishStorageTask)}
                      >
                        {t("关闭", "Dismiss")}
                      </button>
                    </section>
                  )
                }
                resultAction={workspaceRoot && props.resultAction ? resultAction : undefined}
                schedule={
                  data?.blocks.length ? (
                    <section
                      className={todayCss.scheduleCard}
                      aria-label={t("今天的日程", "Today’s schedule")}
                    >
                      {data.blocks.map((block) => (
                        <div key={block.id}>
                          <time>{block.start?.slice(11, 16) || block.start}</time>
                          <span>{block.title}</span>
                          {block.status === "pending" && (
                            <button
                              type="button"
                              className={css.btn}
                              disabled={busy}
                              onClick={() => void run(() => props.decideProposal(block.id, "confirmed"))}
                            >
                              {t("加入日历", "Add to calendar")}
                            </button>
                          )}
                        </div>
                      ))}
                    </section>
                  ) : undefined
                }
                reviewLinks={
                  data && (data.inboxNotes > 0 || data.sync.mapNeedsReview > 0) ? (
                    <section className={todayCss.scheduleCard}>
                      {data.inboxNotes > 0 && (
                        <button type="button" className={css.link} onClick={() => openRecord("inbox")}>
                          {t(
                            `${data.inboxNotes} 条原文`,
                            `${data.inboxNotes} ${englishUnit(data.inboxNotes, "original")}`,
                          )}{" "}
                          →
                        </button>
                      )}
                      {data.sync.mapNeedsReview > 0 && (
                        <button
                          type="button"
                          className={css.link}
                          onClick={() => {
                            setExplore("footprints");
                            setView("explore");
                          }}
                        >
                          {t(
                            `足迹待确认 ${data.sync.mapNeedsReview}`,
                            `${data.sync.mapNeedsReview} ${englishUnit(data.sync.mapNeedsReview, "place")} to review`,
                          )}{" "}
                          →
                        </button>
                      )}
                    </section>
                  ) : undefined
                }
                data={homePresentation}
                firstVisit={!!data?.empty && !onboarding?.hasUserData}
                writing={captureOpen}
                capture={capture}
                start={() => setCaptureOpen(true)}
                library={() => openRecord(!homeState?.error && data?.notes.length ? "inbox" : "")}
                busy={busy}
                loadProjects={props.loadProjects}
                openProject={(slug) => {
                  openTarget({ kind: "project", id: slug }, "overview");
                }}
                openGoal={(id) => {
                  openTarget({ kind: "goal", id }, "overview");
                }}
                begin={() => startGuide(0)}
                loadLibrary={props.loadLibrary}
                weather={
                  props.loadWeather && props.setWeatherPlace ? (
                    <TodayWeather
                      load={props.loadWeather}
                      setPlace={props.setWeatherPlace}
                      loadLifeMap={props.loadLifeMap}
                      subscribe={props.subscribe}
                    />
                  ) : undefined
                }
                save={
                  props.captureOnce
                    ? (text) => {
                        void saveHome(text);
                      }
                    : undefined
                }
                ask={(text) => prompt(text)}
                canAsk={!!props.renderAsk}
                askError={homeAskError}
                saveStatus={
                  homeSaveState === "saving"
                    ? t("正在记下…", "Saving…")
                    : homeSaveState === "saved"
                      ? homeAskText.trim()
                        ? t("上一条已记下", "Previous entry saved")
                        : t("已记下", "Saved")
                      : ""
                }
                askText={homeAskText}
                setAskText={(text) => {
                  homeDraftVersion.current++;
                  setHomeAskText(text);
                }}
                speech={props.speech}
                insertSpeech={(text) => {
                  homeDraftVersion.current++;
                  setHomeAskText((current) => (current ? `${current}\n${text}` : text));
                }}
                loadAtlas={props.loadLifeAtlas}
                openAtlas={() => {
                  setExplore("life-map");
                  setView("explore");
                }}
                adopt={(id) => void run(() => props.adoptTask(id))}
                dismiss={(id) => void run(() => props.cancelTask(id))}
                handover={() => setHandoverOpen(true)}
                memory={() => startGuide(5)}
              />
              {handoverOpen && (
                <section id="home-handover" tabIndex={-1} className={css.sec}>
                  <button
                    type="button"
                    className={css.link}
                    onClick={() => {
                      setHandoverOpen(false);
                      requestAnimationFrame(() => document.getElementById("life-handover-start")?.focus());
                    }}
                  >
                    {t("← 返回首页", "← Back to home")}
                  </button>
                  <HandoverPanel loadHandover={props.loadHandover} onAnswer={handoverAnswer} />
                </section>
              )}
            </>
          )}

        {view === "records" && (
          <>
            <div className={css.sec}>
              {record && !projectFocus && !libraryGoal && (
                <button type="button" className={css.link} onClick={() => setRecord("")}>
                  {t("← 资料", "← Library")}
                </button>
              )}
              <div className={css.head}>
                <h1>
                  {(() => {
                    const item = modules.find(([id]) => id === record);
                    return item ? t(item[1] as string, item[2] as string) : t("资料", "Library");
                  })()}
                </h1>
              </div>
            </div>
            {!record && importFile !== undefined && (
              <LibraryFileImport
                key={importAttempt}
                {...props}
                initialFile={importFile ?? undefined}
                onDone={async () => {
                  setLibrary(await props.loadLibrary({}));
                  await refresh();
                  setImportFile(undefined);
                }}
                onClose={() => setImportFile(undefined)}
              />
            )}
            {record === "inbox" && reviewMatter && onboarding && (
              <section className={css.sec} aria-label={t("核对这条原文", "Review this original")}>
                <button
                  type="button"
                  className={css.link}
                  disabled={busy}
                  onClick={() => setReviewMatter(null)}
                >
                  {t("回到收件箱", "Back to inbox")}
                </button>
                <OnboardingMatter
                  {...props}
                  key={reviewMatter.source}
                  initial={reviewMatter}
                  clipboard={reviewClipboard}
                  content={onboarding.content.matter}
                  builtin={builtinAi}
                  onPrompt={prompt}
                  onBusy={setBusy}
                  onDone={async () => {
                    setReviewMatter(null);
                    await refresh();
                  }}
                />
              </section>
            )}
            {!record ? (
              <LibraryPage
                key={libraryRoot}
                canSearch={!!libraryRoot}
                query={!librarySearch.root || librarySearch.root === libraryRoot ? librarySearch.query : ""}
                onQuery={(query) =>
                  setLibrarySearch((current) => ({ root: libraryRoot ?? current.root, query }))
                }
                searchLibraryNotes={props.searchLibraryNotes}
                data={library}
                readError={libraryReadError}
                retry={() => retryLibrary.current()}
                open={openRecord}
                onOpenOriginal={(entry) => {
                  openRecord("inbox");
                  setLibraryEntry(entry);
                }}
                onOpenGoal={(id) => {
                  openRecord("projects");
                  setLibraryGoal(id);
                }}
                onOpenNote={(file) => {
                  openRecord("notes");
                  setLearningTopic(file.startsWith("learning/") ? (file.split("/")[1] ?? "") : "");
                  setLibraryFile(file.startsWith("learning/") ? undefined : file);
                }}
                overview={data}
                capture={async (text) => {
                  await props.capture(text);
                  const value = await props.loadLibrary({});
                  setLibrary(value);
                  await refresh();
                }}
                organize={async (text) => {
                  const matter = await props.saveOnboardingMatter(text);
                  openRecord("inbox");
                  setReviewClipboard(true);
                  setReviewMatter(matter);
                }}
                onFile={openFileImport}
                onAdd={(kind) => {
                  if (kind === "file") openFileImport(null);
                  else if (kind === "category") {
                    setExplore("modules");
                    setView("explore");
                  } else {
                    setConnectionSection(kind === "organizer" ? "cloud-organizer" : "phone");
                    setChannelFocus(false);
                    setView("connections");
                  }
                }}
              />
            ) : record === "calendar" ? (
              <CalendarPage {...props} initialAdding={calendarAdding} />
            ) : record === "projects" ? (
              <>
                {libraryGoal && (
                  <button
                    type="button"
                    className={css.link}
                    onClick={recordOrigin ? returnToRecordOrigin : () => setLibraryGoal(undefined)}
                  >
                    {recordOrigin ? recordBackLabel : t("← 全部规划", "← All plans")}
                  </button>
                )}
                {libraryGoal && data && !data.plans.goals.some((goal) => goal.id === libraryGoal) && (
                  <output>{t("未找到这个目标", "Goal not found")}</output>
                )}
                {!projectFocus && plansCard}
                {!libraryGoal && (
                  <>
                    {!projectFocus && renderTasks(true)}
                    <ProjectsLibrary
                      key={projectFocus ?? "all-projects"}
                      {...child}
                      timeZone={data?.timeZone}
                      initialProject={projectFocus}
                      onBack={
                        projectFocus
                          ? recordOrigin
                            ? returnToRecordOrigin
                            : () => setProjectFocus(undefined)
                          : undefined
                      }
                      backLabel={recordOrigin ? recordBackLabel : undefined}
                    />
                  </>
                )}
              </>
            ) : record === "health" ? (
              <HealthLibrary
                {...child}
                sources={library?.sections.find((s) => s.id === "health")?.sources ?? []}
              />
            ) : record === "finance" ? (
              <FinancePage
                {...child}
                initialImport={financeImporting}
                today={data?.today}
                timeZone={data?.timeZone}
              />
            ) : record === "inbox" ? (
              reviewMatter ? null : (
                <InboxPage
                  loadMediaImage={props.loadMediaImage}
                  initialEntry={libraryEntry}
                  overview={data}
                  review={{
                    readOnboardingMatter: props.readOnboardingMatter,
                    adoptOnboardingMatter: async (...args) => {
                      const result = await props.adoptOnboardingMatter(...args);
                      setLibraryEntry(undefined);
                      await refresh();
                      return result;
                    },
                    keepOnboardingMatter: async (file) => {
                      const result = await props.keepOnboardingMatter(file);
                      setLibraryEntry(undefined);
                      await refresh();
                      return result;
                    },
                  }}
                  onReview={(file) => {
                    setReviewClipboard(false);
                    void props
                      .readOnboardingMatter(file)
                      .then(setReviewMatter)
                      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                  }}
                  sources={data?.plans.sources}
                  openNext={(id, goalId) => {
                    setGuide(null);
                    if (goalId) openSection("directions");
                    else setView("overview");
                    setTimeout(
                      () =>
                        (
                          document.getElementById(`next-${id}`) ?? document.getElementById(`plan-${goalId}`)
                        )?.scrollIntoView({ block: "center" }),
                      0,
                    );
                  }}
                  loadLibrary={props.loadLibrary}
                  subscribe={props.subscribe}
                  channelSettings={props.channelSettings}
                  connect={() => {
                    setConnectionSection("channels");
                    setView("settings");
                    setChannelFocus(true);
                  }}
                />
              )
            ) : (
              <NotesPage
                loadMediaImage={props.loadMediaImage}
                key={workspaceRoot}
                draft={learningDrafts[draftKey] ?? emptyLearningDraft}
                onDraft={(draft) => updateLearningDraft(draftKey, draft)}
                initialFile={libraryFile}
                onAskContext={setNoteContext}
                data={library}
                loadLibraryDocument={props.loadLibraryDocument}
                loadLearning={loadLearning}
                startLearning={props.startLearning}
                saveLearning={saveLearning}
                topic={learningTopic}
                onTopic={setLearningTopic}
                source={learningSource}
                onSourceConsumed={() => setLearningSource(undefined)}
                onPrompt={prompt}
                onSaved={() => {
                  void props
                    .loadLibrary({})
                    .then(setLibrary)
                    .catch((err) => setError(String(err)));
                }}
              />
            )}
          </>
        )}
        {view === "explore" && (
          <>
            <section className={css.sec} aria-label={t("开图", "Explore")}>
              <h1 className={css.sr}>{t("开图", "Explore")}</h1>
              {retryPreferences && (
                <div className={css.exploreManage} role="alert">
                  <span>{t("入口布局读取失败。", "Could not load your entry layout.")}</span>
                  <button type="button" onClick={retryPreferences}>
                    {t("重试读取", "Retry loading")}
                  </button>
                </div>
              )}
              <ExploreNavigation
                modules={availableModules}
                entries={exploreEntries}
                current={explore}
                open={setExplore}
              />
            </section>
            <div className={css.child}>
              {explore === "modules" ? (
                <ExploreModulesPage
                  modules={availableModules}
                  entries={exploreEntries}
                  current={explore}
                  open={setExplore}
                  summaries={
                    // 有资料时才显示数量。
                    exploreContent
                      ? {
                          footprints: [
                            exploreContent.hometown ? t("已有家乡", "Hometown recorded") : "",
                            exploreContent.experiences
                              ? t(
                                  `${exploreContent.experiences} 段经历`,
                                  `${exploreContent.experiences} experience${exploreContent.experiences === 1 ? "" : "s"}`,
                                )
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          health: exploreContent.healthRecords
                            ? t(
                                `${exploreContent.healthRecords} 条记录`,
                                `${exploreContent.healthRecords} record${exploreContent.healthRecords === 1 ? "" : "s"}`,
                              )
                            : "",
                          news: exploreContent.newsTopics
                            ? t(
                                `${exploreContent.newsTopics} 个关注话题`,
                                `${exploreContent.newsTopics} interest${exploreContent.newsTopics === 1 ? "" : "s"}`,
                              )
                            : "",
                          directions: [
                            exploreContent.goals
                              ? t(
                                  `${exploreContent.goals} 个目标`,
                                  `${exploreContent.goals} goal${exploreContent.goals === 1 ? "" : "s"}`,
                                )
                              : "",
                            exploreContent.directions
                              ? t(
                                  `${exploreContent.directions} 个方向`,
                                  `${exploreContent.directions} direction${exploreContent.directions === 1 ? "" : "s"}`,
                                )
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                        }
                      : {}
                  }
                  save={async (entries) => {
                    const saved = await props.savePreferences({
                      locale: followSystem ? null : locale,
                      exploreEntries: entries,
                    });
                    setExploreEntries(saved.exploreEntries ?? [...defaultExploreEntries]);
                  }}
                />
              ) : selectedExplore ? (
                (explorePages[selectedExplore.id] ?? null)
              ) : (
                <output>{t("正在读取模块…", "Loading modules…")}</output>
              )}
              {explore === "modules" && props.plugins && (
                <Plugins request={props.plugins} openLabel={props.pluginOpenLabel} />
              )}
              {failedExploreSummaries.length > 0 && (
                <p role="alert">
                  {t("未能读取模块摘要：", "Could not load module summaries: ")}
                  {exploreModules
                    .filter((entry) => failedExploreSummaries.includes(entry.id))
                    .map((entry) => t(entry.title[0], entry.title[1]))
                    .join(t("、", ", "))}{" "}
                  <button type="button" className={css.link} onClick={() => setExploreAttempt((n) => n + 1)}>
                    {t("重试读取", "Retry loading")}
                  </button>
                </p>
              )}
            </div>
          </>
        )}
        {pluginModules
          .filter((entry) => openedPlugins.includes(entry.id))
          .map((entry) => (
            <div key={entry.id} className={css.child} hidden={view !== "explore" || explore !== entry.id}>
              <ExplorePluginFrame
                id={entry.id}
                title={t(entry.title[0] ?? "", entry.title[1] ?? "")}
                plugins={props.plugins}
                onRemoved={pluginRemoved}
                active={view === "explore" && explore === entry.id}
                onDraft={(text) => handoffAsk(text, entry.id)}
              />
            </div>
          ))}
        {props.renderAsk && view !== "ask" && !inlineAsk && (
          <button
            type="button"
            className={css.askLauncher}
            ref={askLauncher}
            onClick={openInlineAsk}
            aria-label={t("就地问问", "Ask in context")}
          >
            {t("问问", "Ask")}
          </button>
        )}
        {(view === "ask" || inlineAsk) && props.renderAsk && !askRoot && (
          <output>{t("正在读取工作区…", "Loading workspace…")}</output>
        )}
        {(view === "ask" || askVisited) && props.renderAsk && askRoot && (
          <div
            ref={askPanel}
            tabIndex={-1}
            className={`${css.askPanel} ${view !== "ask" ? css.inlineAsk : ""}`}
            hidden={view !== "ask" && !inlineAsk}
            role={inlineAsk ? "complementary" : undefined}
            aria-label={inlineAsk ? t("就地问问", "Ask in context") : undefined}
            onKeyDown={(event) => {
              if (
                inlineAsk &&
                event.key === "Escape" &&
                !event.nativeEvent.isComposing &&
                !event.defaultPrevented &&
                !(event.target as HTMLElement).closest("dialog, [role=menu]")
              ) {
                event.preventDefault();
                closeInlineAsk();
              }
            }}
          >
            {view !== "ask" && (
              <div className={css.inlineAskHeader}>
                <strong>{t("问问", "Ask")}</strong>
                <button
                  type="button"
                  className={css.btn}
                  onClick={() => {
                    setInlineAsk(false);
                    setView("ask");
                    askPanel.current?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)")?.focus();
                  }}
                >
                  {t("展开", "Expand")}
                </button>
                <button
                  type="button"
                  className={css.btn}
                  onClick={closeInlineAsk}
                  aria-label={t("关闭问问", "Close Ask")}
                >
                  ×
                </button>
              </div>
            )}
            {askPlugin && (
              <nav aria-label={t("返回来源页", "Return to source")}>
                <button
                  type="button"
                  className={css.link}
                  onClick={() => {
                    closeInlineAsk();
                    setExplore(askPlugin.id);
                    setView("explore");
                  }}
                >
                  {t(`← 返回${askPlugin.title[0]}`, `← Back to ${askPlugin.title[1]}`)}
                </button>
              </nav>
            )}
            {props.renderAsk(
              switchingAskRoot ? "" : promptDraft,
              configureRequest,
              configureBuiltin,
              () => setView("connections"),
              promptRequest,
              view === "ask" || inlineAsk,
              () => {
                setGuide(null);
                setView("overview");
              },
              openAskSettings,
              promptNewConversation,
              undefined,
              async (source, draft) => {
                let savedSource = source;
                if (!savedSource && props.captureOnce) {
                  const text = draft?.trim() ?? "";
                  if (homeOperation.current?.text !== text)
                    homeOperation.current = { text, id: crypto.randomUUID() };
                  const operation = homeOperation.current;
                  const receipt = operation.path
                    ? { status: "saved", path: operation.path }
                    : await props.captureOnce(text, operation.id);
                  if (receipt.status !== "saved" || !receipt.path)
                    throw new Error(t("保存未完成，请重试", "Save incomplete. Retry."));
                  operation.path = receipt.path;
                  savedSource = receipt.path;
                }
                const matter = savedSource
                  ? await props.readOnboardingMatter(savedSource)
                  : await props.saveOnboardingMatter(draft ?? "");
                openRecord("inbox");
                setReviewClipboard(true);
                setReviewMatter(matter);
              },
              {
                workspace: askRoot,
                portrait: inlineAsk && portraitDraft?.root === askRoot ? portraitDraft : undefined,
              },
            )}
          </div>
        )}
        {["profile", "connections", "settings"].includes(view) && (
          <PersonalPages
            {...child}
            builtinAi={builtinAi}
            view={view as "profile" | "connections" | "settings"}
            navigate={setView}
            restartGuide={() => startGuide()}
            importReceipt={importReceipt}
            onImportMemory={() => startGuide(5, "profile")}
            exhibition={
              openLifePortrait &&
              props.renderAsk &&
              workspaceRoot &&
              homeState?.data?.portrait?.root === workspaceRoot ? (
                <ExhibitionEntry
                  key={JSON.stringify([workspaceRoot, homeState.data.portrait.file])}
                  file={homeState.data.portrait.file}
                  open={(file) => openLifePortrait(workspaceRoot, file)}
                  generate={() => {
                    openInlineAsk();
                    setPortraitDraft({ root: workspaceRoot, text: lifePortraitPrompt(t) });
                  }}
                />
              ) : undefined
            }
            refreshWorkspace={refreshWorkspace}
            openMoveForm={openMoveForm}
            onStorageConfirmed={storagePending ? finishStorageTask : undefined}
            onWorkspaceCreated={async () => {
              await props.chooseOnboarding({ storage: true });
              await refreshWorkspace();
              startGuide();
            }}
            channelSettings={props.channelSettings}
            section={connectionSection}
            selectSection={(section) => {
              setConnectionSection(section);
              setView("settings");
            }}
            channelFocus={channelFocus}
            onChannelFocused={() => setChannelFocus(false)}
            manageAi={props.renderAsk ? manageAi : props.onAgent}
            aiKeyRequest={aiKeyRequest}
            onHandoverAnswer={handoverAnswer}
            locale={uiLocale}
            followSystem={followSystem}
            onLocale={changeLocale}
          />
        )}
        {guideVisible && view !== "overview" && (
          <div className={css["sec-head"]}>
            <span />
            <button
              type="button"
              className={`${css.btn} ${css["btn-primary"]}`}
              onClick={() => {
                setGuide(null);
                setView("overview");
                void refresh();
              }}
            >
              {t("完成", "Done")}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
