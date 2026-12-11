import { rmSync } from "node:fs";
import type { Context } from "@deepseek-ai/cordis";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import type { CollectorService } from "@kaitu/channels/collectors";
import {
  type AgentConnectionId,
  type AutomationKey,
  type AutomationSettings,
  type CalendarData,
  CalendarPush,
  type CalendarPushResult,
  type CalendarPushSettings,
  type City,
  type DeferredSnapshot,
  type FinanceAccess,
  type HandoverPack,
  type HomeState,
  type Hometown,
  type ImportSource,
  type JobsData,
  KaituError,
  type LearningCheckinInput,
  type LearningTopic,
  type LibraryData,
  type MemoryExpectation,
  type MemoryInput,
  type NewsFeedback,
  type OnboardingAi,
  type OnboardingChoiceResult,
  type OnboardingChoices,
  type OnboardingImportPreview,
  type OnboardingImportResult,
  type OnboardingMatter,
  type OnboardingMatterDraft,
  type OnboardingMatterSuggestion,
  type OnboardingMemoryPreview,
  type OnboardingMemoryResult,
  type OnboardingNext,
  type OnboardingPath,
  type OnboardingSetupInput,
  type OnboardingSetupPreview,
  type OnboardingSetupResult,
  type OnboardingStatus,
  type OnboardingTarget,
  type OrganizerStatus,
  type Preferences,
  type ProjectGoal,
  type ResumeReceipt,
  type ResumeUpload,
  type SettingsData,
  type StartLearningInput,
  type SyncProvider,
  type TaskInput,
  type WeatherState,
  Workspace,
  addCalendarSubscription,
  addGoalNext,
  adoptOnboardingMatter,
  adoptTask,
  applyResultAction,
  archiveMemory,
  bindGithub,
  calendarPushEntries,
  calendarPushStore,
  cancelOnboardingPreview,
  cancelTask,
  captureNote,
  captureNoteOnce,
  changeExperienceBatch,
  changeOnboardingNext,
  completeNext,
  configureAutomation,
  confirmOnboardingImport,
  confirmOnboardingMemory,
  confirmOnboardingSetup,
  createHomeCache,
  createProject,
  decideProposal,
  decodeHomeResultDraft,
  decodeHomeResultRequest,
  defaultRoot,
  deferSnapshots,
  directionsPrompt,
  dismissNews,
  disposeNoteIndex,
  draftOnboardingMatter,
  dshFiles,
  editCalendarBlock,
  editExperience,
  exportWorkspace,
  handoverPack,
  hideExperience,
  importResume,
  installProjectMemory,
  keepOnboardingMatter,
  lifeMap,
  listLearning,
  markOrganizerSeen,
  matterPrompt,
  mediaLibraryLocation,
  moveWorkspace,
  normalizeLocale,
  onboardingStatus,
  organizerStatus,
  pasteDirections,
  pasteOnboardingMatter,
  prepareLibraryLanding,
  prepareNoteIndex,
  previewExperienceBatch,
  previewOnboardingImport,
  previewOnboardingMemory,
  previewOnboardingSetup,
  projectArchitecturePrompt,
  projectMemoryPrompt,
  proposeTask,
  readAutomation,
  readAvatar,
  readCalendar,
  readCaptureReceipt,
  readDoing,
  readExperienceImports,
  readExperienceSource,
  readExploration,
  readExplorationSource,
  readHealthPage,
  readJobs,
  readLearning,
  readLibrary,
  readLibraryDocument,
  readMediaImage,
  readNews,
  readOnboardingMatter,
  readOverviewPage,
  readPhoto,
  readPlanningGoals,
  readProjectArchitecture,
  readProjectPage,
  readProjectsPage,
  readResume,
  readSettings,
  readWeather,
  recoverExperienceImports,
  refreshWeather,
  removeAvatar,
  replaceMemory,
  resolveExperience,
  resolvePlace,
  resolvePreferences,
  restore,
  resultDraft,
  resumePrompt,
  saveAvatar,
  saveHometown,
  saveLearningCheckin,
  saveNewsKeywords,
  saveOnboardingChoices,
  saveOnboardingMatter,
  savePreferences,
  saveProjectGoal,
  scheduleNext,
  searchLibraryNotes,
  selectMediaLibrary,
  selectPhoneConsumer,
  setExperienceSource,
  setFinanceAccess,
  setNewsFeedback,
  setWeatherPlace,
  snapshotNow,
  startLearning,
  syncProject,
  tryNews,
  unhideExperience,
  uploadResume,
  workspaceBackupRequest,
  writeExploration,
} from "@kaitu/core";
import type { MutationQueue } from "./dsh.js";
import { throwHomeCompletionError } from "./home-completion-error.js";
import { readMe } from "./me-data.js";
import type { Config } from "./tools.js";
import type {
  DoingData,
  DoingProject,
  ExperienceBatchPreview,
  ExperienceChanges,
  ExperienceImportsData,
  ExperienceSource,
  ExplorationCommand,
  ExplorationData,
  HealthData,
  LibraryQuery,
  LifeMapData,
  MeData,
  NewsAction,
  NewsData,
  OverviewData,
  ProjectDetailData,
} from "./types.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    kaitu: KaituOverviewService;
  }
}

/**
 * 宿主已经在管的东西，交进来共用，服务不再另建一份。
 * DSH 插件不传；独立 Kaitu.app 的本机服务传入自己的首页缓存、文件索引和系统日历。
 */
export interface KaituServiceHost {
  /** null：这个宿主不显示首页（命令行、测试），不建缓存。 */
  home?: ReturnType<typeof createHomeCache> | null;
  files?: ReturnType<typeof dshFiles>;
  calendarPush?: CalendarPush;
  /** 改了今天计划之后由宿主在后台同步系统日历；不传则写入时当场同步。 */
  syncCalendar?: () => void;
  /** 宿主自己调度版本记录（已对工作区调用 deferSnapshots）；不传则写入返回后由服务接着存。 */
  savesVersions?: boolean;
  /** 一次写入结束后通知宿主界面。 */
  changed?: () => void;
}

/** 工作区页面数据、资讯与地点核对、本机头像。 */
export class KaituOverviewService extends TypertRemoteService {
  private readonly getWorkspace: () => Workspace;
  private get workspace(): Workspace {
    return this.getWorkspace();
  }
  private readonly getFiles: () => ReturnType<typeof dshFiles>;
  private get files() {
    return this.getFiles();
  }
  private readonly getHomeCache: () => ReturnType<typeof createHomeCache> | null;
  private get homeCache() {
    return this.getHomeCache();
  }
  private readonly homeListeners = new Set<() => void>();
  private librarySnapshot?: { root: string; state: HomeState; pending: Promise<LibraryData> };
  private disposed = false;
  private slots: Promise<void> = Promise.resolve();

  constructor(
    ctx: Context,
    private readonly config: Config = {},
    workspace?: Workspace | (() => Workspace),
    private readonly write: MutationQueue = (run) => run(),
    private readonly collectors?: CollectorService | (() => CollectorService),
    private readonly host: KaituServiceHost = {},
    private readonly startupState?: () => HomeState | undefined,
  ) {
    super(ctx, "kaitu");
    const selected = workspace ?? new Workspace(config.workspace ?? defaultRoot());
    this.getWorkspace = typeof selected === "function" ? selected : () => selected;
    let ownHome: ReturnType<typeof createHomeCache> | undefined;
    this.getHomeCache = () => {
      if (host.home !== undefined) return host.home;
      if (!ownHome && !this.disposed) {
        ownHome = createHomeCache(this.workspace, () => this.notifyHome(), {
          write,
          report: (error) => ctx.logger.warn(String(error)),
        });
        const cache = ownHome;
        setImmediate(() => cache.refreshDerived());
      }
      return ownHome ?? null;
    };
    if (!startupState) this.getHomeCache();
    let ownFiles: ReturnType<typeof dshFiles> | undefined;
    this.getFiles = () => {
      if (host.files) return host.files;
      ownFiles ??= dshFiles(this.workspace);
      return ownFiles;
    };
    const performWrite = this.write;
    const invalidate = () => {
      this.librarySnapshot = undefined;
      this.files.invalidate();
      this.homeCache?.invalidate();
      host.changed?.();
    };
    // 文件写完就把结果交回界面；存版本留在同一个队列位置里接着做，后面的写入照旧排在它之后。
    this.write = <T>(operation: () => Promise<T>) => {
      if (this.disposed) return Promise.reject(new Error("工作区服务已关闭"));
      return new Promise<T>((resolve, reject) => {
        const slot = this.slots.then(() =>
          performWrite(async () => {
            const messages: (string | DeferredSnapshot)[] = [];
            const resume = host.savesVersions
              ? () => {}
              : deferSnapshots(this.workspace, (message, snapshot) => messages.push(snapshot ?? message));
            try {
              resolve(await operation());
            } catch (error) {
              reject(error);
            } finally {
              resume();
              invalidate();
            }
            if (!messages.length) return;
            // 先把响应交给调用方，再开始版本的同步扫描；等待仍属于当前槽，关闭会一起排空。
            await new Promise<void>((resolve) => setImmediate(resolve));
            try {
              for (const message of messages) {
                if (typeof message === "string") await snapshotNow(this.workspace, message);
                else await message.save();
              }
            } catch (error) {
              ctx.logger.warn(`资料已保存，后台版本记录未完成：${String(error)}`);
            } finally {
              invalidate();
            }
          }),
        );
        this.slots = slot.catch(reject);
      });
    };
    // 只用一个关闭步骤：Cordis 会并行执行各个 effect，分开登记会在版本还没存完时先关掉缓存和索引。
    ctx.effect(() => async () => {
      this.disposed = true;
      for (const notify of this.homeListeners) notify();
      try {
        await this.settled();
      } finally {
        ownFiles?.dispose();
        await Promise.all([
          ownHome?.close(),
          !host.files && !this.startupState?.() && disposeNoteIndex(this.workspace),
        ]);
      }
    });
  }

  /** 已交回界面的写入，其版本记录全部做完后兑现。 */
  settled(): Promise<void> {
    return this.slots;
  }

  notifyHome(): void {
    for (const notify of this.homeListeners) notify();
  }

  @Remote("home")
  async home(): Promise<HomeState> {
    return this.startupState?.() ?? this.homeCache?.read() ?? { data: null, loading: true, error: null };
  }

  @Remote({ name: "homeUpdates", mode: "stream" })
  async *homeUpdates(): AsyncIterable<HomeState> {
    const signal = this.ctx.invocation?.signal;
    let dirty = true;
    let wake: (() => void) | undefined;
    const notify = () => {
      dirty = true;
      wake?.();
    };
    this.homeListeners.add(notify);
    signal?.addEventListener("abort", notify, { once: true });
    try {
      while (!this.disposed && !signal?.aborted) {
        if (!dirty)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        wake = undefined;
        if (this.disposed || signal?.aborted) return;
        dirty = false;
        yield await this.home();
      }
    } finally {
      this.homeListeners.delete(notify);
      signal?.removeEventListener("abort", notify);
    }
  }

  @Remote("resultDraft")
  async resultDraft(root: string, value: string, expected: string): Promise<string> {
    try {
      return JSON.stringify(
        resultDraft(this.workspace, root, decodeHomeResultDraft(value), decodeHomeResultDraft(expected)),
      );
    } catch (error) {
      return throwHomeCompletionError(error);
    }
  }

  @Remote("resultAction")
  async resultAction(root: string, payload: string): Promise<string> {
    try {
      return JSON.stringify(
        await this.write(() => {
          if (root !== this.workspace.root)
            throw new KaituError("工作区已切换 / Workspace changed", "CONFLICT");
          return applyResultAction(this.workspace, decodeHomeResultRequest(payload));
        }),
      );
    } catch (error) {
      return throwHomeCompletionError(error);
    }
  }

  @Remote("findWorkspaceFiles")
  async findWorkspaceFiles(query: string): Promise<{ path: string; kind: "file" | "directory" }[]> {
    if (!query) this.files.invalidate();
    return this.files.find(query);
  }

  @Remote("openLifePortrait")
  async openLifePortrait(root: string, file: string): Promise<{ opened: boolean }> {
    const result = await this.files.openPortrait(root, file);
    if (!result.opened) this.homeCache?.invalidate();
    return result;
  }

  @Remote("openWorkspacePath")
  async openWorkspacePath(path: string, action: "open" | "reveal"): Promise<{ opened: boolean }> {
    return this.files.open(path, action);
  }

  @Remote("channelSettings")
  async channelSettings(operation: string, input: string): Promise<string> {
    if (!this.collectors) throw new Error("采集服务未启动");
    const parsed: unknown = JSON.parse(input);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("采集参数必须是对象");
    return JSON.stringify(
      await (typeof this.collectors === "function" ? this.collectors() : this.collectors).request(
        operation,
        parsed as Record<string, unknown>,
      ),
    );
  }

  @Remote("onboardingMatterKeep")
  async onboardingMatterKeep(source: string): Promise<OnboardingMatter> {
    return this.write(() => keepOnboardingMatter(this.workspace, source));
  }
  @Remote("onboardingMatterSave")
  async onboardingMatterSave(text: string): Promise<OnboardingMatter> {
    return this.write(() => saveOnboardingMatter(this.workspace, text));
  }
  @Remote("onboardingMatterRead")
  async onboardingMatterRead(source: string): Promise<OnboardingMatter> {
    return readOnboardingMatter(this.workspace, source);
  }
  @Remote("onboardingMatterOrganize")
  async onboardingMatterOrganize(source: string): Promise<OnboardingMatter> {
    return readOnboardingMatter(this.workspace, source);
  }
  @Remote("onboardingMatterPrompt")
  async onboardingMatterPrompt(source: string, locale?: string): Promise<string> {
    return matterPrompt(readOnboardingMatter(this.workspace, source).text, normalizeLocale(locale));
  }
  @Remote("onboardingMatterPaste")
  async onboardingMatterPaste(source: string, answer: string, locale?: string): Promise<OnboardingMatter> {
    return this.write(() =>
      pasteOnboardingMatter(this.workspace, source, answer, { locale: normalizeLocale(locale) }),
    );
  }
  @Remote("goalNextAdd")
  async goalNextAdd(goalId: string, title: string): Promise<OnboardingNext> {
    return this.write(() => addGoalNext(this.workspace, goalId, title));
  }
  @Remote("handoverPack")
  async handoverPack(locale?: string, includeFinance?: boolean): Promise<HandoverPack> {
    return handoverPack(this.workspace, normalizeLocale(locale), undefined, includeFinance === true);
  }
  @Remote("directionsPrompt")
  async directionsPrompt(locale?: string): Promise<string> {
    return directionsPrompt(this.workspace, normalizeLocale(locale));
  }
  @Remote("directionsPaste")
  async directionsPaste(answer: string, locale?: string): Promise<{ ids: string[]; skipped: number }> {
    return this.write(() => pasteDirections(this.workspace, answer, { locale: normalizeLocale(locale) }));
  }
  @Remote("preferences")
  async preferences(hint?: string): Promise<Preferences> {
    return resolvePreferences(this.workspace, hint);
  }
  @Remote("savePreferences")
  async savePreferences(input: Preferences): Promise<Preferences> {
    return savePreferences(input);
  }
  @Remote("onboardingMatterDraft")
  async onboardingMatterDraft(source: string, input: OnboardingMatterSuggestion): Promise<OnboardingMatter> {
    return this.write(() => draftOnboardingMatter(this.workspace, source, input));
  }
  @Remote("onboardingMatterAdopt")
  async onboardingMatterAdopt(
    source: string,
    input: OnboardingMatterDraft,
    path: OnboardingPath | null,
  ): Promise<OnboardingNext> {
    return this.write(() => adoptOnboardingMatter(this.workspace, source, input, path));
  }
  @Remote("onboardingNextChange")
  async onboardingNextChange(
    id: string,
    rev: number,
    action: string,
    value: string,
  ): Promise<OnboardingNext> {
    return this.write(() => changeOnboardingNext(this.workspace, id, rev, action, value));
  }

  @Remote("onboarding")
  async onboarding(locale?: string): Promise<OnboardingStatus> {
    return onboardingStatus(this.workspace, { locale: normalizeLocale(locale) });
  }

  @Remote("onboardingMemoryPreview")
  async onboardingMemoryPreview(
    text: string,
    ai: OnboardingAi,
    locale?: string,
  ): Promise<OnboardingMemoryPreview> {
    return this.write(async () =>
      previewOnboardingMemory(this.workspace, text, ai, { locale: normalizeLocale(locale) }),
    );
  }

  @Remote("onboardingMemoryConfirm")
  async onboardingMemoryConfirm(
    token: string,
    selected: string[],
    targets?: Record<string, OnboardingTarget>,
  ): Promise<OnboardingMemoryResult> {
    return this.write(() => confirmOnboardingMemory(this.workspace, token, selected, { targets }));
  }

  @Remote("onboardingCancel")
  async onboardingCancel(token: string): Promise<void> {
    await this.write(async () => cancelOnboardingPreview(this.workspace, token));
  }

  @Remote("onboardingSetupPreview")
  async onboardingSetupPreview(input: OnboardingSetupInput): Promise<OnboardingSetupPreview> {
    return this.write(async () => previewOnboardingSetup(this.workspace, input));
  }

  @Remote("onboardingSetupConfirm")
  async onboardingSetupConfirm(token: string): Promise<OnboardingSetupResult> {
    return this.write(() => confirmOnboardingSetup(this.workspace, token));
  }

  @Remote("onboardingChoose")
  async onboardingChoose(choices: OnboardingChoices): Promise<OnboardingChoiceResult> {
    return this.write(() => saveOnboardingChoices(this.workspace, choices));
  }

  @Remote("onboardingImportPreview")
  async onboardingImportPreview(
    source: ImportSource,
    name: string,
    base64: string,
  ): Promise<OnboardingImportPreview> {
    if (
      typeof base64 !== "string" ||
      base64.length > 48 * 1024 * 1024 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
    )
      throw new KaituError("文件过大或格式不合法", "BAD_ARGS");
    return this.write(() =>
      previewOnboardingImport(this.workspace, source, name, Buffer.from(base64, "base64")),
    );
  }

  @Remote("onboardingImportConfirm")
  async onboardingImportConfirm(token: string): Promise<OnboardingImportResult> {
    return this.write(() => confirmOnboardingImport(this.workspace, token));
  }

  @Remote("brand")
  async brand(): Promise<boolean> {
    return this.config.brand === true;
  }

  /** Desktop passes its installed release version to the running Host (apps/desktop/src/main.ts). */
  @Remote("dshVersion")
  async dshVersion(): Promise<string | null> {
    return process.env.DSH_CLIENT_VERSION?.trim() || null;
  }

  private readLibraryLanding(): Promise<LibraryData> {
    const state = this.homeCache?.read();
    if (!state) return Promise.resolve(readLibrary(this.workspace));
    const root = this.workspace.root;
    const snapshot = this.librarySnapshot;
    if (snapshot?.root === root && snapshot.state === state) return snapshot.pending;
    const pending = prepareLibraryLanding(
      this.workspace,
      () => !this.disposed && this.workspace.root === root,
    );
    this.librarySnapshot = { root, state, pending };
    void pending.catch(() => {
      if (this.librarySnapshot?.pending === pending) this.librarySnapshot = undefined;
    });
    return pending;
  }

  @Remote("library")
  async library(query?: LibraryQuery): Promise<LibraryData> {
    if (query?.prepareSearch && this.homeCache && !this.disposed) {
      void prepareNoteIndex(this.workspace).catch((error) => this.ctx.logger.warn(String(error)));
      void this.readLibraryLanding().catch((error) => this.ctx.logger.warn(String(error)));
    }
    if (query?.section) return readLibrary(this.workspace, query);
    return this.readLibraryLanding();
  }

  @Remote("libraryDocument")
  async libraryDocument(file: string): Promise<string> {
    return readLibraryDocument(this.workspace, file);
  }

  @Remote("searchLibraryNotes")
  async searchLibraryNotes(query: string): Promise<import("@kaitu/core").NoteSearchResult[]> {
    return searchLibraryNotes(this.workspace, query);
  }

  @Remote("learningList")
  async learningList(): Promise<{ topic: string; title: string; next: string | null }[]> {
    return listLearning(this.workspace);
  }

  @Remote("learningRead")
  async learningRead(topic: string): Promise<LearningTopic> {
    return readLearning(this.workspace, topic);
  }

  @Remote("learningStart")
  async learningStart(
    input: StartLearningInput,
  ): Promise<LearningTopic & { version: string | null; versionError?: string }> {
    return this.write(() => startLearning(this.workspace, input));
  }

  @Remote("learningSave")
  async learningSave(
    input: LearningCheckinInput,
  ): Promise<LearningTopic & { version: string | null; versionError?: string; replayed?: boolean }> {
    return this.write(() => saveLearningCheckin(this.workspace, input));
  }

  @Remote("calendar")
  async calendar(): Promise<CalendarData> {
    return readCalendar(this.workspace);
  }

  @Remote("addCalendarSubscription")
  async addCalendarSubscription(url: string, name: string): Promise<CalendarData> {
    return addCalendarSubscription(this.workspace, url, name, this.write);
  }

  @Remote("proposeTask")
  async proposeTask(input: TaskInput): Promise<{ id: string }> {
    return this.write(async () => ({ id: (await proposeTask(this.workspace, input)).record.id }));
  }

  @Remote("adoptTask")
  async adoptTask(id: string): Promise<{ version: string | null }> {
    return this.write(() => adoptTask(this.workspace, id));
  }

  @Remote("cancelTask")
  async cancelTask(id: string): Promise<{ version: string | null }> {
    return this.write(() => cancelTask(this.workspace, id, { by: "user" }));
  }

  @Remote("completeNext")
  async completeNext(file: string, id: string): Promise<{ version: string | null }> {
    return this.write(() => completeNext(this.workspace, file, id));
  }

  @Remote("workspaceBackup")
  async workspaceBackup(operation: string, input: string): Promise<string> {
    return JSON.stringify(await workspaceBackupRequest(this.workspace, operation, JSON.parse(input)));
  }

  @Remote("settings")
  async settings(limit?: number, before?: string): Promise<SettingsData> {
    return readSettings(this.workspace, limit, before);
  }

  @Remote("setFinanceAccess")
  async setFinanceAccess(id: AgentConnectionId, allowed: boolean): Promise<FinanceAccess> {
    return this.write(() => Promise.resolve(setFinanceAccess(this.workspace, id, allowed)));
  }

  @Remote("selectPhoneConsumer")
  async selectPhoneConsumer(deviceId: string): Promise<OrganizerStatus> {
    return this.write(async () => {
      selectPhoneConsumer(this.workspace, deviceId);
      return organizerStatus(this.workspace);
    });
  }

  @Remote("organizerSeen")
  async organizerSeen(): Promise<OrganizerStatus> {
    return this.write(async () => markOrganizerSeen(this.workspace));
  }

  @Remote("exportWorkspace")
  async exportWorkspace(): Promise<{ name: string; base64: string }> {
    return exportWorkspace(this.workspace);
  }

  @Remote("restoreVersion")
  async restoreVersion(oid: string): Promise<{ oid: string | null; changed: number }> {
    return this.write(() => restore(this.workspace, oid));
  }

  @Remote("moveStorage")
  async moveStorage(path: string, drive: boolean, provider?: SyncProvider): Promise<SettingsData["storage"]> {
    return this.write(() => moveWorkspace(this.workspace, path, drive, provider));
  }

  @Remote("automation")
  async automation(): Promise<AutomationSettings> {
    return readAutomation(this.workspace);
  }

  @Remote("configureAutomation")
  async configureAutomation(
    tasks: Partial<Record<AutomationKey, boolean>>,
    times?: Partial<Record<AutomationKey, string>>,
  ): Promise<AutomationSettings> {
    return this.write(async () => configureAutomation(this.workspace, tasks, times));
  }

  @Remote("workspacePath")
  async workspacePath(): Promise<string> {
    return this.workspace.root;
  }

  @Remote("aiDraft")
  async aiDraft(id?: string): Promise<{ id: string; text: string } | null> {
    const file = ".kaitu/cache/ai-draft.json";
    if (!this.workspace.exists(file)) return null;
    const draft = this.workspace.readJson<{ id?: string; text?: unknown }>(file);
    if (id ? draft.id !== id : !process.env.DSH_CLIENT_VERSION) return null;
    const value = draft.text;
    if (typeof draft.id !== "string" || typeof value !== "string" || value.length > 100000)
      throw new KaituError("会话草稿不合法", "BAD_ARGS");
    return { id: draft.id, text: value };
  }

  @Remote("ackAiDraft")
  async ackAiDraft(id: string): Promise<void> {
    await this.write(async () => {
      const file = ".kaitu/cache/ai-draft.json";
      if (this.workspace.exists(file) && this.workspace.readJson<{ id?: string }>(file).id === id)
        rmSync(this.workspace.resolve(file, { internal: true }));
    });
  }

  private get calendarWriter() {
    return this.host.calendarPush ?? new CalendarPush(calendarPushStore(this.workspace));
  }

  /** 计划改动后的系统日历状态：宿主在后台同步时先回当前状态，否则当场同步。 */
  private async calendarAfterPlanChange(): Promise<CalendarPushSettings> {
    if (!this.host.syncCalendar) return this.calendarWriter.sync(calendarPushEntries(this.workspace));
    this.host.syncCalendar();
    return this.calendarWriter.settings();
  }

  @Remote("calendarPush")
  async calendarPush(): Promise<CalendarPushSettings> {
    return this.calendarWriter.settings();
  }

  @Remote("configureCalendarPush")
  async configureCalendarPush(enabled: boolean): Promise<CalendarPushSettings> {
    if (typeof enabled !== "boolean") throw new KaituError("缺少开关状态", "BAD_ARGS");
    return this.write(async () => this.calendarWriter.configure(enabled));
  }

  @Remote("retryCalendarPush")
  async retryCalendarPush(id: string): Promise<CalendarPushSettings> {
    return this.write(() => this.calendarWriter.sync(calendarPushEntries(this.workspace), id));
  }

  @Remote("removeCalendarPush")
  async removeCalendarPush(): Promise<CalendarPushSettings> {
    return this.write(() => this.calendarWriter.removeAll());
  }

  @Remote("editCalendarBlock")
  async editCalendarBlock(id: string, start: string, end: string): Promise<CalendarPushResult> {
    return this.write(async () => {
      const result = await editCalendarBlock(this.workspace, id, start, end, this.calendarWriter.located(id));
      return { ...result, calendarPush: await this.calendarAfterPlanChange() };
    });
  }

  @Remote("scheduleNext")
  async scheduleNext(file: string, id: string, start: string, end: string): Promise<CalendarPushResult> {
    return this.write(async () => {
      const result = await scheduleNext(this.workspace, file, id, start, end);
      return { ...result, calendarPush: await this.calendarAfterPlanChange() };
    });
  }

  @Remote("decideProposal")
  async decideProposal(id: string, decision: "confirmed" | "rejected"): Promise<CalendarPushResult> {
    return this.write(async () => {
      const result = await decideProposal(this.workspace, id, decision);
      return { ...result, calendarPush: await this.calendarAfterPlanChange() };
    });
  }

  @Remote("capture")
  async capture(text: string): Promise<{ path: string; version: string | null }> {
    return this.write(() => captureNote(this.workspace, text));
  }

  @Remote("captureOnce")
  async captureOnce(text: string, operationId: string): Promise<Awaited<ReturnType<typeof captureNoteOnce>>> {
    return this.write(() => captureNoteOnce(this.workspace, text, operationId));
  }

  @Remote("captureReceipt")
  async captureReceipt(operationId: string): Promise<ReturnType<typeof readCaptureReceipt>> {
    return readCaptureReceipt(this.workspace, operationId);
  }

  @Remote("archiveMemory")
  async archiveMemory(file: string, expected: MemoryExpectation): Promise<void> {
    await this.write(() => archiveMemory(this.workspace, file, { by: "user", expected }));
  }

  @Remote("replaceMemory")
  async replaceMemory(file: string, candidate: MemoryInput, expected: MemoryExpectation): Promise<void> {
    await this.write(() => replaceMemory(this.workspace, file, candidate, { by: "user", expected }));
  }

  @Remote("jobs")
  async jobs(): Promise<JobsData> {
    return readJobs(this.workspace);
  }

  @Remote("news")
  async news(): Promise<NewsData> {
    return readNews(this.workspace, new Date(), { partial: true });
  }

  @Remote("saveNewsKeywords")
  async saveNewsKeywords(keywords: string[]): Promise<string[]> {
    return this.write(() => saveNewsKeywords(this.workspace, keywords));
  }

  @Remote("feedbackNews")
  async feedbackNews(id: string, value: NewsFeedback | null): Promise<Record<string, NewsFeedback>> {
    return this.write(() => setNewsFeedback(this.workspace, id, value));
  }

  @Remote("tryNews")
  async tryNews(id: string): Promise<NewsAction> {
    const result = await this.write(() => tryNews(this.workspace, id));
    return { id: result.record.id, status: "tried", version: result.version };
  }

  @Remote("dismissNews")
  async dismissNews(id: string): Promise<NewsAction> {
    const result = await this.write(() => dismissNews(this.workspace, id));
    return { id: result.record.id, status: "dismissed", version: result.version };
  }

  @Remote("exploration")
  async exploration(): Promise<ExplorationData> {
    return readExploration(this.workspace, { partial: true });
  }
  @Remote("explorationWrite")
  async explorationWrite(command: ExplorationCommand): Promise<{ id: string; version: string | null }> {
    return this.write(async () => {
      const { id, version } = await writeExploration(this.workspace, command, "user");
      return { id, version };
    });
  }
  @Remote("explorationSource")
  async explorationSource(
    owner: "direction" | "direction_note" | "exploration_experiment",
    id: string,
    reference?: number,
  ): Promise<ExperienceSource> {
    return readExplorationSource(this.workspace, owner, id, reference);
  }

  @Remote("experienceSource")
  async experienceSource(id: string): Promise<ExperienceSource> {
    return readExperienceSource(this.workspace, id);
  }

  @Remote("hometownCities")
  async hometownCities(name: string): Promise<City[]> {
    return resolvePlace(name);
  }

  @Remote("saveHometown")
  async saveHometown(name: string, geonameid: number): Promise<Hometown> {
    return this.write(() => saveHometown(this.workspace, name, geonameid));
  }

  @Remote("lifeMap")
  async lifeMap(): Promise<LifeMapData> {
    return lifeMap(this.workspace);
  }

  @Remote("experienceImports")
  async experienceImports(): Promise<ExperienceImportsData> {
    return readExperienceImports(this.workspace);
  }
  @Remote("experienceBatchPreview")
  async experienceBatchPreview(
    id: string,
    operation: "confirm" | "undo" | "restore",
  ): Promise<ExperienceBatchPreview> {
    return previewExperienceBatch(this.workspace, id, operation);
  }
  @Remote("setExperienceSource")
  async setExperienceSource(locator: string, excluded: boolean, revision: number): Promise<void> {
    await this.write(() => setExperienceSource(this.workspace, locator, excluded, revision));
  }
  @Remote("changeExperienceBatch")
  async changeExperienceBatch(
    id: string,
    operation: "confirm" | "undo" | "restore",
    revision: number,
  ): Promise<{ affected: number; preserved: number; version: string | null }> {
    return this.write(() => changeExperienceBatch(this.workspace, id, operation, revision));
  }
  @Remote("recoverExperienceImports")
  async recoverExperienceImports(): Promise<{ recovered: number }> {
    return this.write(async () => ({ recovered: (await recoverExperienceImports(this.workspace)).length }));
  }

  @Remote("resolveExperience")
  async resolveExperience(id: string, geonameid: number): Promise<{ id: string; version: string | null }> {
    const result = await this.write(() => resolveExperience(this.workspace, id, geonameid));
    return { id: result.record.id, version: result.version };
  }

  @Remote("editExperience")
  async editExperience(id: string, changes: ExperienceChanges, revision: number): Promise<void> {
    await this.write(() => editExperience(this.workspace, id, changes, revision));
  }

  @Remote("hideExperience")
  async hideExperience(id: string, revision: number): Promise<number> {
    const result = await this.write(() => hideExperience(this.workspace, id, revision));
    return result.record.rev as number;
  }

  @Remote("unhideExperience")
  async unhideExperience(id: string, revision: number): Promise<void> {
    await this.write(() => unhideExperience(this.workspace, id, revision));
  }

  @Remote("me")
  async me(): Promise<MeData> {
    return readMe(this.workspace);
  }

  @Remote("resumeUpload")
  async resumeUpload(name: string, base64: string): Promise<ResumeUpload> {
    return this.write(() => uploadResume(this.workspace, name, base64));
  }

  @Remote("resumePrompt")
  async resumePrompt(file: string): Promise<string> {
    const source = readResume(this.workspace, file);
    return resumePrompt(
      source.mime === "application/pdf"
        ? await uploadResume(this.workspace, source.name, source.data)
        : source,
    );
  }

  @Remote("resumeImport")
  async resumeImport(file: string, answer: string): Promise<ResumeReceipt> {
    return this.write(() => importResume(this.workspace, file, answer));
  }

  @Remote("health")
  async health(): Promise<HealthData> {
    return readHealthPage(this.workspace);
  }

  @Remote("mediaLibraryLocation")
  async mediaLibraryLocation(): Promise<string> {
    return mediaLibraryLocation(this.workspace);
  }

  @Remote("selectMediaLibrary")
  async selectMediaLibrary(folder: string): Promise<string> {
    return selectMediaLibrary(this.workspace, folder);
  }

  @Remote("mediaImage")
  async mediaImage(reference: string): Promise<string | null> {
    const image = await readMediaImage(this.workspace, reference);
    return image ? `data:${image.contentType};base64,${image.bytes.toString("base64")}` : null;
  }

  @Remote("healthPhoto")
  async healthPhoto(id: string): Promise<string> {
    const photo = readPhoto(this.workspace, id);
    return `data:${photo.contentType};base64,${photo.bytes.toString("base64")}`;
  }

  @Remote("setAvatar")
  async setAvatar(base64: string): Promise<string | null> {
    if (
      base64.length > Math.ceil((2 * 1024 * 1024) / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
    )
      throw new KaituError("头像数据不合法或超过 2MB", "INVALID_AVATAR");
    return this.write(async () => {
      saveAvatar(this.workspace, Buffer.from(base64, "base64"));
      return readAvatar(this.workspace);
    });
  }

  @Remote("removeAvatar")
  async removeAvatar(): Promise<void> {
    await this.write(async () => removeAvatar(this.workspace));
  }

  @Remote("projects")
  async projects(): Promise<DoingProject[]> {
    return readProjectsPage(this.workspace, { partial: true });
  }

  @Remote("projectDetail")
  async projectDetail(slug: string): Promise<ProjectDetailData> {
    return readProjectPage(this.workspace, slug, { partial: true });
  }

  @Remote("projectCreate")
  async projectCreate(title: string): Promise<{ slug: string }> {
    return this.write(() => createProject(this.workspace, { title, kind: "personal" }));
  }

  @Remote("projectGoalSave")
  async projectGoalSave(slug: string, goal: ProjectGoal): Promise<ProjectDetailData> {
    return this.write(() => saveProjectGoal(this.workspace, slug, goal));
  }

  @Remote("projectBindGithub")
  async projectBindGithub(slug: string, repo: string): Promise<ProjectDetailData> {
    await bindGithub(this.workspace, slug, repo, { write: this.write });
    return this.write(async () => readProjectPage(this.workspace, slug));
  }

  @Remote("projectMemoryPrompt")
  async projectMemoryPrompt(slug: string, locale: string): Promise<string> {
    return projectMemoryPrompt(this.workspace, slug, locale === "en" ? "en" : "zh-CN");
  }

  @Remote("weather")
  async weather(): Promise<WeatherState> {
    return readWeather();
  }

  @Remote("weatherPlace")
  async weatherPlace(
    name: string,
    latitude?: number,
    longitude?: number,
    source?: "manual" | "footprints",
  ): Promise<WeatherState> {
    const state = setWeatherPlace({ name, latitude, longitude, source });
    void refreshWeather().catch(() => {});
    return state;
  }

  @Remote("projectArchitecturePrompt")
  async projectArchitecturePrompt(slug: string, locale: string): Promise<string> {
    return projectArchitecturePrompt(this.workspace, slug, locale === "en" ? "en" : "zh-CN");
  }

  @Remote("projectArchitecture")
  async projectArchitecture(slug: string): Promise<string | null> {
    return readProjectArchitecture(this.workspace, slug);
  }

  @Remote("projectMemoryInstall")
  async projectMemoryInstall(slug: string, directory: string): Promise<{ files: string[]; project: string }> {
    return installProjectMemory(this.workspace, directory, slug);
  }

  @Remote("projectSync")
  async projectSync(slug: string): Promise<void> {
    await syncProject(this.workspace, slug, { write: this.write });
  }

  @Remote("doing")
  async doing(): Promise<DoingData> {
    return readDoing(this.workspace);
  }

  @Remote("planningGoals")
  async planningGoals(): Promise<{ root: string; goals: import("@kaitu/core").PlanGoal[] }> {
    return readPlanningGoals(this.workspace);
  }

  /** 返回当前工作区的计划、历史、项目与带记录覆盖信息的指标。 */
  @Remote("overview")
  async overview(): Promise<OverviewData> {
    return readOverviewPage(this.workspace);
  }
}
