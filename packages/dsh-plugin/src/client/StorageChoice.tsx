import type { SyncProvider } from "@kaitu/core";
import { useState } from "react";
import css from "./Prototype.module.css";
import type { WorkspaceBackupRequest } from "./WorkspaceBackup.js";
import { useT } from "./i18n.js";

// GitHub 不是同步盘：资料放在这台电脑，再接上私有仓库同步。
type Choice = SyncProvider | "github";
export const PROVIDERS: {
  id: Choice;
  zh: string;
  en: string;
  key?: "icloud" | "drive" | "nutstore";
}[] = [
  { id: "github", zh: "这台电脑 + 私有 GitHub 仓库", en: "This computer + a private GitHub repo" },
  { id: "local", zh: "仅存这台电脑", en: "This computer only" },
  { id: "icloud", zh: "iCloud 云盘", en: "iCloud Drive", key: "icloud" },
  { id: "google-drive", zh: "Google Drive", en: "Google Drive", key: "drive" },
  { id: "nutstore", zh: "坚果云", en: "Nutstore", key: "nutstore" },
  { id: "folder", zh: "其他同步盘的文件夹", en: "Other synced folder" },
];

export interface StorageInfo {
  provider?: SyncProvider;
  root: string;
  /** 已接上 GitHub 同步。 */
  github?: boolean;
  suggested?: { icloud: string | null; drive: string | null; nutstore: string | null; home: string };
  /** 各同步盘根目录下已有的另一份开图资料。 */
  existing?: string[];
}

const samePath = (a: string, b: string) =>
  a.trim().replaceAll("\\", "/").replace(/\/+$/, "") === b.replaceAll("\\", "/").replace(/\/+$/, "");

/** 选资料放哪：本机或某个云盘。引导第一步和设置里的「换一个存放位置」共用。 */
export function StorageChoice({
  storage,
  moveStorage,
  workspaceBackup,
  pickStorageFolder,
  onDone,
  submitLabel,
}: {
  storage: StorageInfo;
  moveStorage: (path: string, drive: boolean, provider?: SyncProvider) => Promise<unknown>;
  /** 用来换用已有的资料文件夹，不搬现在这份。 */
  workspaceBackup?: WorkspaceBackupRequest;
  pickStorageFolder: () => Promise<string | null>;
  onDone: (moved: boolean, github: boolean, opened: boolean) => Promise<void> | void;
  submitLabel: string;
}) {
  const t = useT();
  const current: Choice =
    storage.github && (storage.provider ?? "local") === "local" ? "github" : (storage.provider ?? "local");
  const cloud = (id: Choice) => {
    const key = PROVIDERS.find((entry) => entry.id === id)?.key;
    const folder = key ? storage.suggested?.[key] : null;
    return folder ? `${folder}/kaitu-ai-memory` : "";
  };
  const existingFolders = storage.existing ?? [];
  const otherFolders = existingFolders.filter(
    (existing) => !PROVIDERS.some((item) => item.key && samePath(cloud(item.id), existing)),
  );
  const suggestion = (id: Choice) => {
    if (id === current) return storage.root;
    if (id === "github" || id === "local")
      return current === "local" || current === "github"
        ? storage.root
        : storage.suggested
          ? `${storage.suggested.home}/kaitu`
          : "";
    if (id !== "folder") return cloud(id);
    return otherFolders.length === 1 ? (otherFolders[0] ?? "") : "";
  };
  const [provider, setProvider] = useState<Choice>(current);
  const [path, setPath] = useState(storage.root);
  const [pending, setPending] = useState("");
  const busy = !!pending;
  const [error, setError] = useState("");
  // 用「选择文件夹…」选到的、已有开图资料的文件夹。
  const [found, setFound] = useState<string[]>([]);
  const opening =
    !!workspaceBackup && [...(storage.existing ?? []), ...found].some((existing) => samePath(path, existing));
  const inspect = async (root: string) => {
    if (!workspaceBackup || root === storage.root) return false;
    try {
      return ((await workspaceBackup("inspect", { root })) as { kaitu?: boolean }).kaitu === true;
    } catch {
      // 选的是磁盘根目录（去掉末尾分隔符后成了「D:」或空）时不算完整路径，照旧在下面建 kaitu-ai-memory。
      return false;
    }
  };
  const choose = (next: Choice) => {
    setProvider(next);
    if (
      !path.trim() ||
      path === storage.root ||
      existingFolders.some((existing) => samePath(path, existing)) ||
      PROVIDERS.some((item) => suggestion(item.id) === path)
    )
      setPath(suggestion(next));
  };
  const run = async (label: string, work: () => Promise<void>) => {
    setPending(label);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending("");
    }
  };
  return (
    <form
      aria-busy={busy}
      className={`${css.card} ${css["sub-form"]}`}
      onSubmit={(event) => {
        event.preventDefault();
        const moved = path.trim() !== storage.root;
        const label = opening
          ? t("正在打开…", "Opening…")
          : moved
            ? t("正在迁移资料…", "Moving notes…")
            : t("处理中…", "Working…");
        void run(label, async () => {
          if (opening && workspaceBackup) {
            await workspaceBackup("activate", { root: path.trim() });
            await onDone(true, false, true);
            return;
          }
          const github = provider === "github";
          const target = github ? "local" : provider;
          if (moved) await moveStorage(path.trim(), target !== "local", target);
          await onDone(moved, github, false);
        });
      }}
    >
      <fieldset className={css.storageProviders}>
        <legend className={css.small}>{t("资料放在", "Storage location")}</legend>
        {PROVIDERS.map((item) => {
          const found = item.key ? Boolean(storage.suggested?.[item.key]) : true;
          return (
            <label key={item.id} className={css.storageOption}>
              <input
                type="radio"
                name="storage-provider"
                checked={provider === item.id}
                disabled={busy}
                onChange={() => choose(item.id)}
              />
              <span className={css.storageLabel}>
                <span>{t(item.zh, item.en)}</span>
                {item.key && (
                  <span className={css.small}>
                    {found ? t("已在这台电脑上找到", "found on this computer") : t("没找到", "not found")}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      {provider !== "local" && provider !== "github" && workspaceBackup && existingFolders.length > 1 && (
        <label>
          {t(
            "多个同步文件夹里已有开图资料。选择要打开的文件夹。",
            "Several synced folders contain notes. Choose one to open.",
          )}
          <select
            value={existingFolders.includes(path) ? path : ""}
            disabled={busy}
            onChange={(event) => {
              const selected = event.target.value;
              setPath(selected);
              if (selected) {
                const choice = PROVIDERS.find((item) => item.key && samePath(cloud(item.id), selected));
                setProvider(choice?.id ?? "folder");
              }
            }}
          >
            <option value="">{t("选择文件夹…", "Choose folder…")}</option>
            {existingFolders.map((folder) => (
              <option key={folder} value={folder}>
                {folder}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {t("文件夹位置", "Folder")}
        <input
          required
          value={path}
          disabled={busy}
          placeholder={t("填写文件夹的完整路径", "Full path of the folder")}
          onChange={(event) => setPath(event.target.value)}
        />
      </label>
      <button
        type="button"
        className={`${css.btn} ${css["btn-quiet"]}`}
        disabled={busy}
        onClick={() =>
          void run(t("正在选择文件夹…", "Choosing a folder…"), async () => {
            const folder = await pickStorageFolder();
            if (folder) {
              const separator = folder.includes("\\") ? "\\" : "/";
              const selected = folder.replace(/[\\/]+$/, "");
              const normalized = selected.replaceAll("\\", "/").toLowerCase();
              const detected = PROVIDERS.find((item) => {
                const base = item.key
                  ? storage.suggested?.[item.key]?.replaceAll("\\", "/").toLowerCase()
                  : undefined;
                return base && (normalized === base || normalized.startsWith(`${base}/`));
              });
              const name = "kaitu-ai-memory";
              const leaf = selected.split(/[\\/]/).at(-1)?.toLowerCase();
              const own = await inspect(selected);
              const next =
                own || selected === storage.root || leaf === "kaitu" || leaf === name
                  ? selected
                  : `${selected}${separator}${name}`;
              if (own || (next !== selected && (await inspect(next)))) setFound((list) => [...list, next]);
              setPath(next);
              if (detected) setProvider(detected.id);
            }
          })
        }
      >
        {t("选择文件夹…", "Choose folder…")}
      </button>
      {error && (
        <p className={css.error} role="alert">
          {error}
        </p>
      )}
      <button type="submit" className={`${css.btn} ${css["btn-primary"]}`} disabled={busy || !path.trim()}>
        {pending || (opening ? t("打开这个文件夹", "Open this folder") : submitLabel)}
      </button>
    </form>
  );
}
