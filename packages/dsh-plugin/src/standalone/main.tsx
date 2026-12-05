import { createRoot } from "react-dom/client";
import { AskPage } from "../client/AskPage.js";
import { OverviewPage, type OverviewPageProps } from "../client/OverviewPage.js";
import { createEventSubscription } from "./event-source.js";

async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const response = await fetch(`/api/product/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Kaitu": "1" },
    body: JSON.stringify(args),
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error ?? "操作失败，请重试"), { code: value.code });
  return value;
}
// 原生模块回到问问时，片段只携带待用户编辑的草稿，不发起模型调用。
const route = new URLSearchParams(window.location.hash.slice(1));
const initialChatDraft = route.get("kaitu-chat-draft") ?? "";
if (initialChatDraft)
  window.history.replaceState(null, "", window.location.pathname + window.location.search);

const props: OverviewPageProps = {
  speech: (action, locale) => call("speech", action, locale),
  initialChatDraft,
  phoneChannels: true,
  loadCalendarPush: () => call("calendarPush"),
  retryCalendarPush: (id) => call("retryCalendarPush", id),
  configureCalendarPush: (enabled) => call("configureCalendarPush", enabled),
  removeCalendarPush: () => call("removeCalendarPush"),
  scheduleNext: (file, id, start, end) => call("scheduleNext", file, id, start, end),
  editCalendarBlock: (id, start, end) => call("editCalendarBlock", id, start, end),
  keepOnboardingMatter: (source) => call("onboardingMatterKeep", source),
  saveOnboardingMatter: (text) => call("onboardingMatterSave", text),
  readOnboardingMatter: (source) => call("onboardingMatterRead", source),
  organizeOnboardingMatter: (source, locale, warmupId) =>
    call("onboardingMatterOrganize", source, locale, warmupId),
  onboardingWarmup: document.documentElement.hasAttribute("data-plugins")
    ? (action, id) =>
        fetch("/api/product/askSupport", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kaitu": "1" },
          body: JSON.stringify(["onboardingWarmup", { action, id }]),
          keepalive: action === "close",
        })
    : undefined,
  promptOnboardingMatter: (source, locale) => call("onboardingMatterPrompt", source, locale),
  pasteOnboardingMatter: (source, answer, locale) => call("onboardingMatterPaste", source, answer, locale),
  addGoalNext: (goalId, title) => call("goalNextAdd", goalId, title),
  loadHandover: (locale, includeFinance) => call("handoverPack", locale, includeFinance),
  configureFinanceAccess: (id, allowed) => call("setFinanceAccess", id, allowed),
  loadPreferences: (hint) => call("preferences", hint),
  savePreferences: (input) => call("savePreferences", input),
  directionsPrompt: (locale) => call("directionsPrompt", locale),
  pasteDirections: (answer, locale) => call("directionsPaste", answer, locale),
  adoptOnboardingMatter: (source, draft, path = null) => call("onboardingMatterAdopt", source, draft, path),
  changeOnboardingNext: (id, rev, action, value) => call("onboardingNextChange", id, rev, action, value),
  loadOnboarding: (locale) => call("onboarding", locale),
  chooseOnboarding: (choices) => call("onboardingChoose", choices),
  previewOnboardingMemory: (text, ai, locale) => call("onboardingMemoryPreview", text, ai, locale),
  confirmOnboardingMemory: (token, selected, targets) =>
    call("onboardingMemoryConfirm", token, selected, targets),
  cancelOnboarding: (token) => call("onboardingCancel", token),
  previewOnboardingImport: (source, name, base64) => call("onboardingImportPreview", source, name, base64),
  confirmOnboardingImport: (token) => call("onboardingImportConfirm", token),
  previewOnboardingSetup: (input) => call("onboardingSetupPreview", input),
  confirmOnboardingSetup: (token) => call("onboardingSetupConfirm", token),
  channelSettings: async (operation, input = {}) => {
    const response = await fetch(`/api/channels/${operation}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Kaitu": "1" },
      body: JSON.stringify(input),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "采集设置失败");
    return value;
  },
  renderAsk: (
    prompt,
    configureRequest,
    configureBuiltin,
    onConnections,
    promptRequest,
    active,
    onToday,
    onSettings,
    newConversation,
    autoSubmit,
    onOrganize,
    context,
  ) => (
    <AskPage
      key={context?.workspace}
      workspace={context?.workspace ?? ""}
      portraitDraft={context?.portrait}
      active={active}
      autoSubmit={autoSubmit}
      onOrganize={onOrganize}
      initialPrompt={prompt}
      initialPromptRequest={promptRequest}
      initialPromptNewConversation={newConversation}
      configureRequest={configureRequest}
      configureBuiltin={configureBuiltin}
      onConnections={onConnections}
      onToday={onToday}
      onSettings={onSettings}
    />
  ),
  subscribe: createEventSubscription("/api/events"),
  load: () => call("overview"),
  loadSettings: (...args) => call("settings", ...args),
  selectPhoneConsumer: (deviceId) => call("selectPhoneConsumer", deviceId),
  organizerSeen: () => call("organizerSeen"),
  workspaceBackup: (operation, input = {}) => call("workspaceBackup", operation, input),
  desktopUpdate: (action) => call("desktopUpdate", action),
  privacyNotice: () => call("privacyNotice"),
  plugins: document.documentElement.hasAttribute("data-plugins")
    ? (action, input) => call("plugins", action, input)
    : undefined,
  configureAutomation: (tasks, times) => call("configureAutomation", tasks, times),
  exportWorkspace: () => call("exportWorkspace"),
  restoreVersion: (oid) => call("restoreVersion", oid),
  moveStorage: (path, drive, provider) => call("moveStorage", path, drive, provider),
  pickStorageFolder: () => call("pickStorageFolder"),
  loadCalendar: () => call("calendar"),
  addCalendar: (url, name) => call("addCalendarSubscription", url, name),
  loadLibrary: (query) => call("library", query ?? {}),
  loadLearning: (topic) => call("learningRead", topic),
  startLearning: (input) => call("learningStart", input),
  saveLearning: (input) => call("learningSave", input),
  loadLibraryDocument: (file) => call("libraryDocument", file),
  loadMediaImage: (reference) => call("mediaImage", reference),
  loadMediaLocation: () => call("mediaLibraryLocation"),
  selectMediaLibrary: (folder) => call("selectMediaLibrary", folder),
  searchLibraryNotes: (query) => call("searchLibraryNotes", query),
  adoptTask: (id) => call("adoptTask", id),
  cancelTask: (id) => call("cancelTask", id),
  completeNext: (file, id) => call("completeNext", file, id),
  decideProposal: (id, decision) => call("decideProposal", id, decision),
  capture: (text) => call("capture", text),
  loadMe: () => call("me"),
  uploadResume: (name, base64) => call("resumeUpload", name, base64),
  resumePrompt: (file) => call("resumePrompt", file),
  extractResume: (file) => call("resumeExtract", file),
  importResume: (file, answer) => call("resumeImport", file, answer),
  resumeConnection: () => call("resumeConnection"),
  archiveMemory: (file, expected) => call("archiveMemory", file, expected),
  replaceMemory: (file, candidate, expected) => call("replaceMemory", file, candidate, expected),
  setAvatar: (data) => call("setAvatar", data),
  removeAvatar: () => call("removeAvatar"),
  loadHealth: () => call("health"),
  loadHealthPhoto: (id) => call("healthPhoto", id),
  loadProjects: () => call("projects"),
  loadProject: (slug) => call("projectDetail", slug),
  createProject: (title) => call("projectCreate", title),
  bindProjectGithub: (slug, repo) => call("projectBindGithub", slug, repo),
  projectMemoryPrompt: (slug, locale) => call("projectMemoryPrompt", slug, locale),
  installProjectMemory: (slug, directory) => call("projectMemoryInstall", slug, directory),
  projectArchitecturePrompt: (slug, locale) => call("projectArchitecturePrompt", slug, locale),
  loadProjectArchitecture: (slug) => call("projectArchitecture", slug),
  saveProjectGoal: (slug, goal) => call("projectGoalSave", slug, goal),
  suggestProjectGoal: (slug) => call("projectGoalSuggest", slug),
  syncProject: (slug) => call("projectSync", slug),
  loadDoing: () => call("doing"),
  loadExperienceSource: (id) => call("experienceSource", id),
  generateDirections: (start) => call("directionGeneration", start),
  loadExploration: () => call("exploration"),
  writeExploration: (command) => call("explorationWrite", command),
  loadExplorationSource: (owner, id, reference) => call("explorationSource", owner, id, reference),
  loadLifeMap: () => call("lifeMap"),
  loadLifeAtlas: (id, refresh, knownResourceId) => call("lifeAtlas", id, refresh, knownResourceId),
  loadLifeAtlasProgress: () => call("lifeAtlasProgress"),
  generateLifeAtlas: (input) => call("lifeAtlasGenerate", input),
  changeLifeAtlas: (id, action) => call("lifeAtlasChange", id, action),
  loadPlanningGoals: () => call("planningGoals"),
  loadDirectionMap: (locale) => call("directionMap", locale),
  generateDirectionMap: (locale) => call("directionMapGenerate", locale),
  dismissDirectionLink: (goal, project) => call("directionMapDismiss", goal, project),
  loadHome: () => call("home"),
  openLifePortrait: (root, file) => call("openLifePortrait", root, file),
  // 服务端签名和插件一样收发 JSON 字符串。
  resultDraft: async (root, value, expected) =>
    JSON.parse(await call<string>("resultDraft", root, JSON.stringify(value), JSON.stringify(expected))),
  resultAction: async (root, request) =>
    JSON.parse(await call<string>("resultAction", root, JSON.stringify(request))),
  captureOnce: (text, operationId) => call("captureOnce", text, operationId),
  loadWeather: () => call("weather"),
  setWeatherPlace: (name, latitude, longitude, source) =>
    call("weatherPlace", name, latitude, longitude, source),
  hometownCities: (name) => call("hometownCities", name),
  saveHometown: (name, id) => call("saveHometown", name, id),
  loadExperienceImports: () => call("experienceImports"),
  previewExperienceBatch: (id, operation) => call("experienceBatchPreview", id, operation),
  setExperienceSource: (locator, excluded, revision) =>
    call("setExperienceSource", locator, excluded, revision),
  changeExperienceBatch: (id, operation, revision) => call("changeExperienceBatch", id, operation, revision),
  recoverExperienceImports: () => call("recoverExperienceImports"),
  resolveExperience: (id, city) => call("resolveExperience", id, city),
  editExperience: (id, changes, revision) => call("editExperience", id, changes, revision),
  hideExperience: (id, revision) => call("hideExperience", id, revision),
  unhideExperience: (id, revision) => call("unhideExperience", id, revision),
  loadJobs: () => call("jobs"),
  loadNews: () => call("news"),
  saveNewsKeywords: (keywords) => call("saveNewsKeywords", keywords),
  suggestNewsKeywords: () => call("suggestNewsKeywords"),
  feedbackNews: (id, value) => call("feedbackNews", id, value),
  tryNews: (id) => call("tryNews", id),
  dismissNews: (id) => call("dismissNews", id),
  loadFinanceOverview: (options) => call("financeOverview", options),
  loadFinanceCashflow: (from, to, options) => call("financeCashflow", from, to, options),
  loadFinanceInvestments: (options) => call("financeInvestments", options),
  loadFinanceAccounts: (options) => call("financeAccounts", options),
  previewFinanceImport: (name, base64, options) => call("financeImportPreview", name, base64, options),
  commitFinanceImport: (file, options) => call("financeImportCommit", file, options),
  discardFinanceImport: (file) => call("financeImportDiscard", file),
  onAgent: () => {},
  onPrompt: () => {},
};
createRoot(document.getElementById("root") as HTMLElement).render(<OverviewPage {...props} />);
