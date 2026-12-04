import { rmSync } from "node:fs";
import { expect, it } from "vitest";
import {
  type StoredRecord,
  addRecord,
  addRecords,
  dismissNews,
  history,
  parseFrontmatter,
  processInbox,
  readNews,
  readRecords,
  tryNews,
  writeAgentRecord,
} from "../src/index.js";
import { freshWorkspace } from "./helpers.js";

it("不同 Agent 重复投递带 utm 的新闻只保留一条并补全缺失信息，热门按天修订", async () => {
  const ws = await freshWorkspace();
  try {
    const first = addRecord(ws, "news_item", {
      title: "Lean 标准库更新",
      url: "https://example.com/lean/?lang=zh&utm_source=rss",
      source: "Lean 官方博客",
      via: "rss",
      ts: "2026-10-31T23:00:00+08:00",
    });
    ws.writeText(
      "inbox/agents/grok.records.jsonl",
      `${JSON.stringify({
        type: "news_item",
        agent: "grok",
        title: "另一个标题",
        url: "https://example.com/lean?lang=zh&utm_campaign=grok",
        source: "Grok",
        via: "grok",
        summary: "证明自动化更强",
        details: ["改进证明搜索", "支持库更新", "有发布说明"],
        comment: "可以试用新版本。",
        published_at: "2026-11-01T09:00:00+08:00",
        ts: "2026-11-01T10:00:00+08:00",
        relevance: { module: "learning", reason: "正在学 Lean" },
      })}\n`,
    );
    const imported = await processInbox(ws, { stableMs: 0 });
    expect(imported.processed).toEqual(["inbox/agents/grok.records.jsonl"]);
    const repeated = await writeAgentRecord(ws, "add", "news_item", "Codex", {
      title: "再次投递",
      url: "https://example.com/lean/?lang=zh&utm_medium=codex",
      source: "Codex",
      via: "codex",
      summary: "不覆盖已有摘要",
      details: ["改进证明搜索", "支持库更新", "有发布说明"],
      comment: "可以试用新版本。",
      published_at: "2026-11-01T09:00:00+08:00",
      image: "https://example.com/lean.png",
    });
    expect(repeated.record.id).toBe(first.record.id);
    expect(readRecords(ws, "news_item")).toEqual([
      expect.objectContaining({
        id: first.record.id,
        title: "Lean 标准库更新",
        source: "Lean 官方博客",
        via: "rss",
        status: "new",
        summary: "证明自动化更强",
        image: "https://example.com/lean.png",
        relevance: { module: "learning", reason: "正在学 Lean" },
      }),
    ]);
    addRecords(ws, "trend", [
      { topic: "#Lean4", posts: 8900, via: "grok", ts: "2026-11-01T00:30:00+08:00" },
      { topic: "#Lean4", posts: 9900, via: "grok", ts: "2026-10-31T20:30:00Z" },
      { topic: "#Lean4", posts: 100, via: "dot", ts: "2026-11-02T00:30:00+08:00" },
    ]);
    expect(readRecords(ws, "trend")).toHaveLength(2);
    const news = readNews(ws, new Date("2026-11-01T12:00:00+08:00"));
    expect(news.trends.map((row) => row.posts)).toEqual([9900]);
    expect(news.sources).toEqual({ rss: 1 });
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("试一下生成待确认的下一步，不相关只影响该条新闻并保留来源设置", async () => {
  const ws = await freshWorkspace();
  try {
    const now = new Date("2026-10-15T12:00:00+08:00");
    const items = addRecords(
      ws,
      "news_item",
      [
        {
          title: "训练动作参考",
          url: "https://example.com/workout",
          source: "训练周刊",
          via: "rss",
          relevance: { module: "health", reason: "配合当前训练目标" },
          published_at: "2026-10-15T10:00:00+08:00",
        },
        {
          title: "训练恢复参考",
          url: "https://example.com/rest",
          source: "训练周刊",
          via: "rss",
          relevance: { module: "health", reason: "安排恢复日" },
          published_at: "2026-10-14T10:00:00+08:00",
        },
        {
          title: "其他新闻",
          url: "https://example.com/other",
          source: "其他来源",
          via: "codex",
          summary: "其他来源的新消息",
          details: ["要点一", "要点二", "要点三"],
          comment: "可持续关注。",
          published_at: "2026-10-15T10:00:00+08:00",
        },
      ],
      { now },
    );
    const [first, second, third] = items.map((item) => item.record) as [
      StoredRecord,
      StoredRecord,
      StoredRecord,
    ];
    expect(readNews(ws, now).picked.map((row) => row.id)).toEqual([first.id, second.id]);
    const before = await history(ws);
    const tried = await tryNews(ws, first.id);
    expect(tried.version).toBeTruthy();
    expect(await history(ws)).toHaveLength(before.length + 1);
    const steps = () => parseFrontmatter<{ next: unknown[] }>(ws.readText("health/STATUS.md")).data.next;
    expect(steps()).toEqual([
      expect.objectContaining({ title: first.title, status: "proposed", ref: first.id }),
    ]);
    await tryNews(ws, first.id);
    expect(steps()).toHaveLength(1);
    expect(readNews(ws, now).picked.map((row) => row.id)).toEqual([second.id]);
    const settings = { feeds: [], keywords: ["训练"], muted: ["广告"] };
    ws.writeJson("feed/feeds.json", settings);
    const dismissed = await dismissNews(ws, first.id);
    expect(dismissed.version).toBeTruthy();
    expect(readRecords(ws, "news_item").find((row) => row.id === first.id)?.status).toBe("dismissed");
    expect(readNews(ws, now).picked.map((row) => row.id)).toEqual([second.id]);
    expect(readNews(ws, now).others.map((row) => row.id)).not.toContain(first.id);
    await dismissNews(ws, first.id);
    expect(ws.readJson("feed/feeds.json")).toEqual(settings);
    await tryNews(ws, third.id);
    expect(parseFrontmatter<{ next: unknown[] }>(ws.readText("me/STATUS.md")).data.next).toEqual([
      expect.objectContaining({ title: "其他新闻", status: "proposed", ref: third.id }),
    ]);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("Agent 新闻只交标题和链接也收下：发布方按网址补，via 记成交来的 Agent", async () => {
  const ws = await freshWorkspace();
  try {
    ws.writeText(
      "inbox/agents/grok-bot-20261017T0647.news.jsonl",
      `${JSON.stringify({
        type: "news_item",
        agent: "grok-bot",
        title: "合成新闻：本地人生档案 App 上架",
        url: "https://www.example.com/life-archive",
        summary: "免费，全部在手机本地处理。",
      })}\n`,
    );
    const result = await processInbox(ws, { stableMs: 0 });
    expect(result.notes).toEqual([]);
    expect(readRecords(ws, "news_item")).toMatchObject([
      {
        source: "example.com",
        via: "grok",
        kind: "article",
        status: "new",
        summary: "免费，全部在手机本地处理。",
      },
    ]);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("查询参数和片段尾部的斜线属于链接，带备用来源的原样重投不追加修订", async () => {
  const ws = await freshWorkspace();
  try {
    const original = {
      title: "两种路线索引",
      url: "https://example.com/routes?view=city/",
      sources: [{ name: "社区镜像", url: "https://mirror.example.com/routes" }],
    };
    const first = addRecord(ws, "news_item", original);
    expect(first.record.url).toBe(original.url);
    expect(addRecord(ws, "news_item", original).record).toEqual(first.record);
    const other = addRecord(ws, "news_item", {
      title: "另一种索引",
      url: original.url.slice(0, -1),
    });
    expect(other.record.id).not.toBe(first.record.id);
    const fragment = "https://example.com/routes#section/";
    expect(addRecord(ws, "news_item", { title: "片段", url: fragment }).record.url).toBe(fragment);
    const extra = {
      name: "项目镜像",
      url: "https://project.example.com/routes",
    };
    const updated = addRecord(ws, "news_item", {
      ...original,
      sources: [...original.sources, extra],
    });
    expect(updated.record).toMatchObject({
      id: first.record.id,
      rev: 2,
      sources: expect.arrayContaining([extra]),
    });
    expect(addRecord(ws, "news_item", original).record).toEqual(updated.record);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("资讯页以工作区日期展示 跨日的原文时间，保留存档时区和精度", async () => {
  const ws = await freshWorkspace();
  try {
    const timestamp = "2026-12-01T16:02:00.123Z";
    const { record } = addRecord(ws, "news_item", {
      title: "午夜步行记录",
      url: "https://example.com/midnight",
      published_at: timestamp,
    });
    addRecord(ws, "news_item", {
      title: "未标出版时间",
      url: "https://example.com/late",
      ts: timestamp,
    });
    const news = readNews(ws, new Date("2026-12-02T01:00:00+08:00"));
    expect(news.others.map((row) => row.published_at ?? row.ts)).toEqual([
      "2026-12-02T00:02:00.123+08:00",
      "2026-12-02T00:02:00.123+08:00",
    ]);
    expect(readRecords(ws, "news_item").find((row) => row.id === record.id)?.published_at).toBe(timestamp);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("资讯窗口按发布时间和工作区日期筛选，跨月投递的记录保留原有顺序", async () => {
  const ws = await freshWorkspace("America/Los_Angeles");
  try {
    const rows = [
      ["early", "2026-12-01T01:00:00Z", "2026-11-28T07:59:59Z"],
      ["boundary", "2026-12-01T02:00:00Z", "2026-11-28T08:00:00Z"],
      ["future", "2026-11-01T12:00:00Z", "2026-12-01T07:31:00Z"],
      ["scheduled", "2026-10-01T12:00:00Z", "2026-12-01T07:00:00Z"],
    ] as const;
    for (const [title, ts, published_at] of rows) {
      addRecord(ws, "news_item", {
        title,
        url: `https://example.com/${title}`,
        ts,
        published_at,
        via: "rss",
      });
    }
    const now = new Date("2026-12-01T07:30:00Z");
    for (const partial of [true, false]) {
      const news = readNews(ws, now, { partial });
      expect(news.others.map((row) => row.title)).toEqual(["scheduled", "boundary"]);
      expect(news.sources).toEqual({ rss: 2 });
    }
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});
