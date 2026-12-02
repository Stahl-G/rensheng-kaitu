import { directionText } from "@kaitu/core/direction-copy";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { NewsAction, NewsData, NewsFeedback, NewsItem, NewsVia } from "../types.js";
import { NewsExtra, TrendDetails } from "./NewsContent.js";
import css from "./NewsPage.module.css";
import { NewsRules } from "./NewsRules.js";
import { ReadWarnings } from "./ReadWarnings.js";
import { useLocale, useT } from "./i18n.js";

export interface NewsPageProps {
  /** Curated archives can expose original dates and full cards together. */
  showEarlierDetails?: boolean;
  loadNews: () => Promise<NewsData>;
  subscribe?: (refresh: () => void) => () => void;
  tryNews: (id: string) => Promise<NewsAction>;
  dismissNews: (id: string) => Promise<NewsAction>;
  feedbackNews: (id: string, value: NewsFeedback | null) => Promise<Record<string, NewsFeedback>>;
  saveNewsKeywords: (keywords: string[]) => Promise<string[]>;
  suggestNewsKeywords?: () => Promise<string[]>;
  onPrompt: (text: string) => void;
  onLearn?: (item: NewsItem) => void;
}

const viaNames: Record<NewsVia, string> = {
  rss: "RSS",
  grok: "Grok",
  dot: "Dot",
  codex: "Codex",
  agent: "AI",
  user: "你",
};

function safeLink(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function dayOf(item: NewsItem) {
  const raw = item.published_at ?? (item as { ts?: string }).ts ?? "";
  return raw.slice(0, 10);
}

function Source({ item }: { item: NewsItem }) {
  const locale = useLocale();
  return (
    <span className={css.source}>
      <span className={css.initial} data-via={item.via} aria-hidden="true">
        {Array.from(item.source)[0]?.toUpperCase() ?? "?"}
      </span>
      {item.source}
      {item.via === "user" ? "" : ` · ${viaNames[item.via]}`}
      {item.published_at ? ` · ${new Date(item.published_at).toLocaleDateString(locale)}` : ""}
    </span>
  );
}

export function NewsPage(props: NewsPageProps) {
  const t = useT();
  const locale = useLocale();
  const sentences = useMemo(() => new Intl.Segmenter(locale, { granularity: "sentence" }), [locale]);
  const [data, setData] = useState<NewsData | null>(null);
  const [error, setError] = useState<"load" | "feedback" | "suggestion" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rules, setRules] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const refresh = useCallback(async () => {
    try {
      setData(await props.loadNews());
      setError(null);
    } catch {
      setError("load");
    }
  }, [props.loadNews]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => props.subscribe?.(() => void refresh()), [props.subscribe, refresh]);

  const feedback = async (id: string, value: NewsFeedback | null) => {
    setBusy(id);
    setError(null);
    try {
      const next = await props.feedbackNews(id, value);
      setData((current) => (current ? { ...current, feedback: next } : current));
    } catch {
      setError("feedback");
    } finally {
      setBusy(null);
    }
  };

  const tryItem = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await props.tryNews(id);
      setAdded((list) => [...list, id]);
    } catch {
      setError("suggestion");
    } finally {
      setBusy(null);
    }
  };

  const pickedCard = (item: NewsItem) => {
    const vote = data?.feedback[item.id];
    const related = directionText(item.relevance?.reason || item.relevance?.ref, 180);
    const summary = item.summary && sentences.segment(item.summary.trim()).containing(0)?.segment.trim();
    return (
      <article key={item.id} className={css.card}>
        <div className={css.body}>
          <h3>
            <a href={safeLink(item.url)} target="_blank" rel="noreferrer">
              {item.title}
            </a>
          </h3>
          {summary && <p className={css.reason}>{summary}</p>}
          <Source item={item} />
          <div className={css.cardFooter}>
            {related && <span className={css.meta}>{related}</span>}
            <span className={css.actions}>
              {props.onLearn && (
                <button type="button" className={css.button} onClick={() => props.onLearn?.(item)}>
                  {t("开始学习", "Start learning")}
                </button>
              )}
              <button
                type="button"
                className={css.button}
                disabled={busy !== null || added.includes(item.id)}
                onClick={() => void tryItem(item.id)}
              >
                {added.includes(item.id)
                  ? t("已加入 AI 建议", "Added as an AI suggestion")
                  : t("加为 AI 建议", "Add as an AI suggestion")}
              </button>
              {vote ? (
                <button
                  type="button"
                  className={css.link}
                  disabled={busy !== null}
                  onClick={() => void feedback(item.id, null)}
                >
                  {vote === "useful" ? t("撤销有用", "Undo useful") : t("撤销不相关", "Undo not relevant")}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className={css.button}
                    disabled={busy !== null}
                    onClick={() => void feedback(item.id, "useful")}
                  >
                    {t("有用", "Useful")}
                  </button>
                  <button
                    type="button"
                    className={css.button}
                    disabled={busy !== null}
                    onClick={() => void feedback(item.id, "irrelevant")}
                  >
                    {t("不相关", "Not relevant")}
                  </button>
                </>
              )}
            </span>
          </div>
          <NewsExtra item={item} />
        </div>
      </article>
    );
  };

  const row = (item: NewsItem) => (
    <article key={item.id} className={css.other}>
      <div>
        <h3>
          <a href={safeLink(item.url)} target="_blank" rel="noreferrer">
            {item.title}
          </a>
        </h3>
        <Source item={item} />
        {item.image && <NewsExtra item={item} />}
        {props.onLearn && (
          <button type="button" className={css.button} onClick={() => props.onLearn?.(item)}>
            {t("开始学习", "Start learning")}
          </button>
        )}
      </div>
    </article>
  );

  const sources = data ? (Object.entries(data.sources) as [NewsVia, number][]) : [];
  const todayItems = data
    ? [...data.picked, ...data.others].filter((item) => {
        const day = dayOf(item);
        return !day || day >= data.date;
      })
    : [];
  const earlierItems = data
    ? [...data.picked, ...data.others].filter((item) => {
        const day = dayOf(item);
        return day && day < data.date;
      })
    : [];
  const todayPicked = todayItems.filter((item) => data?.picked.some((row) => row.id === item.id));
  const todayOthers = todayItems.filter((item) => !data?.picked.some((row) => row.id === item.id));
  const keywords = data?.keywords ?? [];
  const todayCount = todayItems.length + (data?.trends.length ?? 0);
  const hasNews = todayCount > 0 || earlierItems.length > 0;
  const subtitle =
    data &&
    (hasNews
      ? [
          new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }).format(
            new Date(`${data.date}T12:00:00Z`),
          ),
          t(`今日 ${todayCount} 条`, `${todayCount} today`),
        ].join(" · ")
      : t("暂无资讯", "No news yet"));
  const interests = (
    <section className={css.sideCard} aria-label={t("关注话题", "Interests")}>
      <div className={css.heading}>
        <h2>{t("关注话题", "Interests")}</h2>
        <button
          type="button"
          className={css.link}
          aria-expanded={rules}
          onClick={() => setRules((value) => !value)}
        >
          {rules ? t("收起", "Close") : keywords.length ? t("编辑", "Edit") : t("添加", "Add")}
        </button>
      </div>
      {rules && data ? (
        <NewsRules
          keywords={keywords}
          save={props.saveNewsKeywords}
          suggest={props.suggestNewsKeywords}
          onPrompt={props.onPrompt}
          onSaved={(keywords) => setData((current) => (current ? { ...current, keywords } : current))}
        />
      ) : (
        keywords.length > 0 && (
          <div className={css.tags}>
            {keywords.map((word) => (
              <span key={word} className={css.tag}>
                {word}
              </span>
            ))}
          </div>
        )
      )}
    </section>
  );

  return (
    <div className={css.page} aria-label={t("资讯", "News")}>
      <header className={css.header}>
        <div>
          <h1>
            <span className={css.dot} aria-hidden="true" />
            {t("资讯", "News")}
          </h1>
          {subtitle && <p className={css.subtitle}>{subtitle}</p>}
        </div>
      </header>
      {error && (
        <p className={css.notice} role="alert">
          {error === "load" && (
            <>
              {t("资讯读取失败。", "Couldn’t load news.")}
              <button type="button" className={css.link} onClick={() => void refresh()}>
                {t("重新读取", "Reload")}
              </button>
            </>
          )}
          {error === "feedback" && t("反馈未保存，请重试。", "Couldn’t save your feedback. Try again.")}
          {error === "suggestion" &&
            t("未能加入 AI 建议，请重试。", "Couldn’t add the AI suggestion. Try again.")}
        </p>
      )}
      <ReadWarnings warnings={data?.warnings} />
      {added.length > 0 && (
        <output className={css.saved}>{t("已加入今天的 AI 建议", "Added to AI suggestions in Today")}</output>
      )}
      {!data ? (
        !error && <p className={css.empty}>{t("正在读取资讯…", "Loading news…")}</p>
      ) : !hasNews ? (
        interests
      ) : (
        <div className={css.columns}>
          <div className={css.main}>
            {!!todayPicked.length && (
              <section aria-label={t("和你有关", "Relevant to you")}>
                <div className={css.heading}>
                  <h2>
                    {t(`和你有关的 ${todayPicked.length} 条`, `Relevant to you · ${todayPicked.length}`)}
                  </h2>
                </div>
                <div className={css.picked}>{todayPicked.map(pickedCard)}</div>
              </section>
            )}
            {!!data.trends.length && (
              <section aria-label={t("讨论与热门", "Discussions and trends")}>
                <div className={css.heading}>
                  <h2>{t("讨论与热门", "Discussions and trends")}</h2>
                </div>
                <div className={css.trends}>
                  {data.trends.map((trend) => (
                    <div className={css.trend} key={trend.id}>
                      <TrendDetails trend={trend} />
                    </div>
                  ))}
                </div>
              </section>
            )}
            {!!todayOthers.length && (
              <section aria-label={t("今日其他", "More today")}>
                <div className={css.heading}>
                  <h2>{t("今日其他", "More today")}</h2>
                </div>
                {todayOthers.map(row)}
              </section>
            )}
            {!!earlierItems.length && (
              <details open={props.showEarlierDetails || undefined}>
                <summary className={css.link}>
                  {t("昨日及更早", "Yesterday and earlier")} · {earlierItems.length}
                </summary>
                {earlierItems.map(props.showEarlierDetails ? pickedCard : row)}
              </details>
            )}
          </div>
          <aside className={css.aside}>
            {interests}
            {sources.length > 0 && (
              <details className={css.sideCard} open={props.showEarlierDetails || undefined}>
                <summary className={css.link}>{t("资讯来源", "News sources")}</summary>
                <dl className={css.sources}>
                  {data.feedCount !== null && (
                    <div>
                      <dt>{t("订阅源", "Subscriptions")}</dt>
                      <dd>{t(`${data.feedCount} 个`, String(data.feedCount))}</dd>
                    </div>
                  )}
                  {sources.map(([via, count]) => (
                    <div key={via}>
                      <dt>{via === "user" ? t("你保存的内容", "Your saved items") : viaNames[via]}</dt>
                      <dd>{t(`${count} 条`, String(count))}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
