import { normalizeStatus } from "./doc-input.js";
import { KaituError, type ReadWarning, readIssue, readWarning } from "./errors.js";
import { parseFrontmatter, stringifyFrontmatter } from "./frontmatter.js";
import { snapshot } from "./history.js";
import { listModules } from "./modules.js";
import { type NewsFeedback, readNewsFeedback } from "./news-feedback.js";
import { type StoredRecord, readRecords, updateRecord } from "./records.js";
import { schemas } from "./schema.js";
import { displayLocalTime, isoInZone, localDate, parseTs, shiftDate } from "./time.js";
import { ulid } from "./ulid.js";
import type { Workspace } from "./workspace.js";

export type NewsVia = "rss" | "grok" | "dot" | "codex" | "agent" | "user";
export interface NewsPost {
  author?: string;
  handle?: string;
  text?: string;
  url: string;
  media?: string[];
  likes?: number;
  reposts?: number;
  replies?: number;
  posted_at?: string;
}
export interface NewsDiscussion {
  stance: string;
  quote: string;
  who: string;
}
export interface NewsContent {
  kind?: "article" | "x_post" | "paper" | "release" | "video" | "podcast" | "rss";
  author?: string;
  quote?: string;
  authors?: string[];
  venue?: string;
  repo?: string;
  version?: string;
  channel?: string;
  duration?: string;
  highlights?: { time: string; text: string }[];
  sources?: { name: string; url: string }[];
  details?: string[];
  post?: NewsPost;
  discussion?: NewsDiscussion[];
  comment?: string;
  title: string;
  url: string;
  source: string;
  via: NewsVia;
  summary?: string;
  image?: string;
  published_at?: string;
  relevance?: { module: string; ref?: string; reason: string };
  status: "new" | "tried" | "dismissed";
}
export interface NewsItem extends StoredRecord, NewsContent {}
export interface TrendContent {
  summary?: string;
  samples?: NewsPost[];
  discussion?: NewsDiscussion[];
  topic: string;
  posts?: number;
  url?: string;
  image?: string;
  via: NewsVia;
}
export interface Trend extends StoredRecord, TrendContent {}
export interface NewsData {
  warnings?: ReadWarning[];
  feedback: Record<string, NewsFeedback>;
  date: string;
  picked: NewsItem[];
  trends: Trend[];
  others: NewsItem[];
  sources: Partial<Record<NewsVia, number>>;
  keywords: string[] | null;
  feedCount: number | null;
  moduleNames: Record<string, string>;
}

function newsUrl(value: string): string {
  const url = new URL(value);
  for (const name of [...url.searchParams.keys()]) {
    if (name.toLowerCase().startsWith("utm_")) url.searchParams.delete(name);
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.search || url.hash ? url.href : url.href.replace(/\/$/, "");
}

export function mergeNewsRecord(
  type: string,
  record: StoredRecord,
  existing: StoredRecord[],
  timeZone: string,
): StoredRecord {
  if (type === "news_item") record.url = newsUrl(record.url as string);
  const urls = (row: StoredRecord) =>
    [row.url as string, ...((row.sources as NewsItem["sources"]) ?? []).map((source) => source.url)].map(
      newsUrl,
    );
  const incomingUrls = type === "news_item" ? new Set(urls(record)) : undefined;
  const current = existing.find((row) =>
    incomingUrls
      ? urls(row).some((url) => incomingUrls.has(url))
      : row.topic === record.topic &&
        localDate(parseTs(row.ts), timeZone) === localDate(parseTs(record.ts), timeZone),
  );
  if (!current) return record;
  const { id: _id, ts: _ts, by: _by, rev: _rev, ...fields } = record;
  const patch = Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        (key !== "sources" || type !== "news_item") &&
        (type === "trend" || current[key] === undefined || current[key] === null || current[key] === "") &&
        JSON.stringify(current[key]) !== JSON.stringify(value),
    ),
  );
  if (incomingUrls) {
    const known = new Set(urls(current));
    if ([...incomingUrls].some((url) => !known.has(url))) {
      const combined = [
        { name: current.source as string, url: current.url as string },
        ...((current.sources as NewsItem["sources"]) ?? []),
        { name: record.source as string, url: record.url as string },
        ...((record.sources as NewsItem["sources"]) ?? []),
      ];
      patch.sources = [...new Map(combined.map((source) => [newsUrl(source.url), source])).values()];
    }
  }
  if (!Object.keys(patch).length) return current;
  return { ...current, ...patch, by: record.by, rev: (current.rev ?? 1) + 1 };
}

function feedSettings(ws: Workspace) {
  return ws.exists("feed/feeds.json")
    ? ws.readJson<{ feeds?: unknown[]; keywords?: string[]; muted?: string[] }>("feed/feeds.json")
    : {};
}

export function normalizeNewsKeywords(input: unknown): string[] {
  if (
    !Array.isArray(input) ||
    input.length > 100 ||
    input.some((word) => typeof word !== "string" || word.trim().length > 200)
  )
    throw new KaituError("关注方向请填写最多 100 条，每条不超过 200 字", "BAD_ARGS");
  return [...new Set(input.map((word: string) => word.trim()).filter(Boolean))];
}

export async function saveNewsKeywords(ws: Workspace, input: string[]): Promise<string[]> {
  const keywords = normalizeNewsKeywords(input);
  const settings = feedSettings(ws);
  if (JSON.stringify(keywords) !== JSON.stringify(settings.keywords ?? [])) {
    ws.writeJson("feed/feeds.json", { ...settings, keywords });
    await snapshot(ws, "你更新了资讯关注方向");
  }
  return keywords;
}

// Check only shapes consumed by the reading view, not today's write schema or enum values.
// readRecords returns immutable rows; editing a source file creates new identities.
const newsShapes = {
  news_item: new WeakMap<StoredRecord, boolean>(),
  trend: new WeakMap<StoredRecord, boolean>(),
};
function readableNews(row: StoredRecord, type: "news_item" | "trend"): boolean {
  const cached = newsShapes[type].get(row);
  if (cached !== undefined) return cached;
  const valid = checkNewsShape(row, type);
  newsShapes[type].set(row, valid);
  return valid;
}

function checkNewsShape(row: StoredRecord, type: "news_item" | "trend"): boolean {
  if (type === "news_item" && row.published_at !== undefined) {
    try {
      parseTs(row.published_at as string);
    } catch {
      return false;
    }
  }
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);
  const strings = (value: Record<string, unknown>, fields: string[]) =>
    fields.every((key) => value[key] === undefined || typeof value[key] === "string");
  const list = (value: unknown, item: (value: unknown) => boolean) =>
    value === undefined || (Array.isArray(value) && value.every(item));
  const text = (value: unknown) => typeof value === "string";
  const fields = (names: string[]) => (value: unknown) =>
    object(value) && names.every((name) => text(value[name]));
  const post = (value: unknown) =>
    object(value) &&
    strings(value, ["author", "handle", "text", "url", "posted_at"]) &&
    list(value.media, text) &&
    ["likes", "reposts", "replies"].every(
      (key) => value[key] === undefined || (typeof value[key] === "number" && Number.isFinite(value[key])),
    );
  return (
    (type === "news_item" ? text(row.title) && text(row.source) : text(row.topic)) &&
    strings(row, [
      "summary",
      "url",
      "image",
      "published_at",
      "via",
      "status",
      "kind",
      "author",
      "quote",
      "venue",
      "repo",
      "version",
      "channel",
      "duration",
      "comment",
    ]) &&
    (row.posts === undefined || (typeof row.posts === "number" && Number.isFinite(row.posts))) &&
    list(row.authors, text) &&
    list(row.details, text) &&
    list(row.samples, post) &&
    list(row.discussion, fields(["stance", "quote", "who"])) &&
    list(row.highlights, fields(["time", "text"])) &&
    list(row.sources, fields(["name", "url"])) &&
    (row.post === undefined || post(row.post)) &&
    (row.relevance === undefined ||
      (object(row.relevance) && strings(row.relevance, ["module", "ref", "reason"])))
  );
}

export function readNews(ws: Workspace, now = new Date(), options: { partial?: boolean } = {}): NewsData {
  const warnings: ReadWarning[] = [];
  const onError = options.partial ? (error: KaituError) => warnings.push(readWarning(error)) : undefined;
  const readable = (type: "news_item" | "trend") => (row: StoredRecord) => {
    if (!options.partial || readableNews(row, type)) return true;
    warnings.push(readIssue("invalid_record", row.id, `${row.id} 记录格式不合法`));
    return false;
  };
  const zone = ws.timeZone();
  const date = localDate(now, zone);
  const firstDay = shiftDate(date, -2);
  // A UTC instant can fall on an adjacent local date. Only this narrow band needs
  // a timezone conversion, including days when the workspace observes a DST change.
  const earliest = Date.parse(firstDay) - 86_400_000;
  const earliestTrend = Date.parse(date) - 86_400_000;
  const latestTrend = Date.parse(date) + 2 * 86_400_000;
  const recent = (readRecords(ws, "news_item", { onError }).filter(readable("news_item")) as NewsItem[])
    .flatMap((row) => {
      const field = row.published_at == null ? "ts" : "published_at";
      const timestamp = row.published_at ?? row.ts;
      const published = parseTs(timestamp);
      if (published.getTime() < earliest || published > now) return [];
      const day = localDate(published, zone);
      if (day < firstDay) return [];
      // 页面按日期前缀分组。只换算跨日时间的展示值，存档保留原始偏移和精度。
      return timestamp.startsWith(day) ? [row] : [{ ...row, [field]: displayLocalTime(timestamp, zone) }];
    })
    .sort((a, b) => Date.parse(b.published_at ?? b.ts) - Date.parse(a.published_at ?? a.ts));
  const settings = feedSettings(ws);
  const muted = (settings.muted ?? []).map((word) => word.trim().toLowerCase()).filter(Boolean);
  const fresh = recent.filter((row) => row.status === "new");
  const picked = fresh
    .filter(
      (row) =>
        row.relevance &&
        !muted.some(
          (word) => row.source.toLowerCase().includes(word) || row.title.toLowerCase().includes(word),
        ),
    )
    .slice(0, 3);
  const chosen = new Set(picked.map((row) => row.id));
  const sources: NewsData["sources"] = {};
  for (const row of recent) sources[row.via] = (sources[row.via] ?? 0) + 1;
  return {
    date,
    feedback: readNewsFeedback(ws),
    picked,
    trends: (
      readRecords(ws, "trend", { onError })
        .filter((row) => {
          const at = parseTs(row.ts);
          return at.getTime() >= earliestTrend && at.getTime() < latestTrend && localDate(at, zone) === date;
        })
        .filter(readable("trend")) as Trend[]
    ).reverse(),
    others: fresh.filter((row) => !chosen.has(row.id)),
    sources,
    ...(warnings.length ? { warnings } : {}),
    keywords: settings.keywords ?? null,
    feedCount: settings.feeds?.length ?? null,
    moduleNames: Object.fromEntries(
      listModules(ws).flatMap(({ dir, def }) => [
        [dir, def.name],
        [def.id, def.name],
      ]),
    ),
  };
}

function findNews(ws: Workspace, id: string): NewsItem {
  const item = (readRecords(ws, "news_item") as NewsItem[]).find((row) => row.id === id);
  if (!item) throw new KaituError("找不到这条新闻", "NOT_FOUND");
  return item;
}

export async function tryNews(
  ws: Workspace,
  id: string,
  options: { by?: "user" | "agent"; actor?: string } = {},
) {
  const item = findNews(ws, id);
  const moduleId = item.relevance?.module ?? "me";
  const module = listModules(ws).find((entry) => entry.def.id === moduleId || entry.dir === moduleId);
  if (!module) throw new KaituError(`找不到模块「${moduleId}」`, "NOT_FOUND");
  const file = `${module.dir}/STATUS.md`;
  const parsed = ws.exists(file)
    ? parseFrontmatter(ws.readText(file))
    : { data: { updated: null } as Record<string, unknown>, body: "" };
  const body = parsed.body;
  const data = normalizeStatus(parsed.data);
  const validate = schemas().builtin("status.schema.json");
  if (!validate(data)) throw new KaituError("模块现状格式不合法", "BAD_STATUS");
  const next = (data.next ?? []) as { id: string; ref?: string }[];
  if (!next.some((step) => step.ref === id)) {
    data.next = [...next, { id: ulid(), title: item.title, status: "proposed", ref: id }];
    data.updated = isoInZone(new Date(), ws.timeZone());
    ws.writeText(file, stringifyFrontmatter(data, body));
  }
  const result =
    item.status === "tried"
      ? { record: item }
      : updateRecord(ws, "news_item", id, { status: "tried" }, { by: options.by ?? "user" });
  const version = await snapshot(ws, `${options.actor ?? "你"}把资讯加到下一步，等待确认：${item.title}`);
  return { ...result, version };
}

export async function dismissNews(
  ws: Workspace,
  id: string,
  options: { by?: "user" | "agent"; actor?: string } = {},
) {
  const item = findNews(ws, id);
  const result =
    item.status === "dismissed"
      ? { record: item }
      : updateRecord(ws, "news_item", id, { status: "dismissed" }, { by: options.by ?? "user" });
  const version = await snapshot(ws, `${options.actor ?? "你"}标记了不相关：${item.title}`);
  return { ...result, version };
}
