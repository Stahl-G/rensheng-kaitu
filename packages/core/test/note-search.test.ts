import { renameSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { expect, it, vi } from "vitest";
import { deferSnapshots, readLearning, restore, saveLearningCheckin, startLearning } from "../src/index.js";
import { disposeNoteIndex, searchLibraryNotes } from "../src/note-search.js";
import { Workspace } from "../src/workspace.js";
import { tmp } from "./helpers.js";

// Observe the real index listener after its own callback. The event deadline covers
// delivery, not a synchronous SQLite rebuild on a busy disk.
const events = vi.hoisted(() => ({ observed: undefined as ((path: string | null) => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    watch: (...args: Parameters<typeof fs.watch>) => {
      const watcher = fs.watch(...args);
      const dir = basename(String(args[0]));
      watcher.on("change", (_event, file) => {
        const name = file ? String(file).replaceAll("\\", "/") : null;
        events.observed?.(name && ["learning", "decisions"].includes(dir) ? `${dir}/${name}` : name);
      });
      return watcher;
    },
  };
});

async function externalChange(paths: string[], change: () => void) {
  let delivered = false;
  events.observed = (path) => {
    if (path === null || paths.some((file) => path === file || file.startsWith(`${path}/`))) delivered = true;
  };
  try {
    change();
    await vi.waitFor(() => expect(delivered, `No filesystem event for ${paths.join(" / ")}`).toBe(true));
  } finally {
    events.observed = undefined;
  }
}

function lifecycle(context: { onTestFailed: (callback: () => void) => void }) {
  const started = performance.now();
  const stages: { stage: string; elapsedMs: number }[] = [];
  context.onTestFailed(() => console.error("Synthetic filesystem lifecycle:", JSON.stringify(stages)));
  return (stage: string) => {
    const entry = { stage, elapsedMs: Math.round(performance.now() - started) };
    stages.push(entry);
    if (process.env.KAITU_CI_DIAGNOSTICS === "1") console.error("Synthetic filesystem stage:", entry);
  };
}

it("正常保存的学习正文可搜索并打开所属主题，后续保存和仅正文更新会刷新索引", async (context) => {
  const mark = lifecycle(context);
  mark("setup.begin");
  const ws = new Workspace(tmp());
  mark("workspace.ready");
  const failures: unknown[] = [];
  deferSnapshots(ws, () => {});
  try {
    mark("learning.create");
    const topic = await startLearning(ws, { title: "合成植物学习" });
    const file = `learning/${topic.topic}/STATUS.md`;
    const notes = `learning/${topic.topic}/notes.md`;
    mark("learning.save");
    await saveLearningCheckin(ws, {
      topic: topic.topic,
      operationId: "body-search-first",
      understanding: "银杏气孔调节蒸腾。 Only the learning body contains 50%_value.",
      questions: "叶脉如何运输？",
      next: "",
    });
    expect(ws.readText(file)).not.toContain("银杏气孔");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "银杏气孔")).toEqual([
      expect.objectContaining({ file, title: topic.title, snippet: expect.stringContaining("银杏气孔") }),
    ]);
    const result = (await searchLibraryNotes(ws, "ONLY THE LEARNING BODY"))[0];
    expect(readLearning(ws, result?.file.split("/")[1] ?? "").notes).toContain("银杏气孔");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "%_")).toHaveLength(1);
    mark("learning.save");
    await saveLearningCheckin(ws, {
      topic: topic.topic,
      operationId: "body-search-second",
      understanding: "梧桐叶片也会蒸腾。",
      questions: "",
      next: "",
    });
    mark("index.search");
    expect(await searchLibraryNotes(ws, "梧桐叶片")).toHaveLength(1);
    ws.writeText(notes, "只保留枫树叶绿素的学习记录。");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "银杏气孔")).toEqual([]);
    mark("index.search");
    expect(await searchLibraryNotes(ws, "枫树叶绿素")).toHaveLength(1);
    const read = vi.spyOn(ws, "readText");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "枫树")).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
  } catch (error) {
    failures.push(error);
  } finally {
    mark("cleanup.begin");
    try {
      await disposeNoteIndex(ws);
      mark("cleanup.index-closed");
      rmSync(ws.root, { recursive: true, force: true });
      mark("cleanup.files-removed");
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, "Note search body and cleanup failed");
  if (failures.length) throw failures[0];
});

it("学习正文外部修改、删除和版本恢复保持一致，索引与摘要去掉密钥和本机路径", async (context) => {
  const mark = lifecycle(context);
  mark("setup.begin");
  const ws = new Workspace(tmp());
  mark("workspace.ready");
  const failures: unknown[] = [];
  try {
    mark("learning.create");
    const topic = await startLearning(ws, { title: "合成版本学习" });
    const file = `learning/${topic.topic}/STATUS.md`;
    const notes = `learning/${topic.topic}/notes.md`;
    const secret = "sk-syntheticSearchFixture000000000000";
    mark("learning.save");
    const saved = await saveLearningCheckin(ws, {
      topic: topic.topic,
      operationId: "body-search-restore",
      understanding: `合成恢复正文 ${secret} /Users/synthetic/private-body.txt`,
      questions: "",
      next: "",
    });
    mark("index.search");
    const found = await searchLibraryNotes(ws, "合成恢复正文");
    expect(found).toHaveLength(1);
    expect(found[0]?.snippet).not.toContain(secret);
    expect(found[0]?.snippet).not.toContain("/Users/");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "syntheticSearchFixture")).toEqual([]);
    mark("index.search");
    expect(await searchLibraryNotes(ws, "private-body.txt")).toEqual([]);
    mark("index.observe-change");
    await externalChange([notes], () => writeFileSync(ws.resolve(notes), "外部改为合成雨林正文。"));
    expect(await searchLibraryNotes(ws, "合成雨林正文")).toHaveLength(1);
    expect(await searchLibraryNotes(ws, "合成恢复正文")).toEqual([]);
    mark("index.observe-change");
    await externalChange([notes], () => rmSync(ws.resolve(notes)));
    expect(await searchLibraryNotes(ws, "合成雨林正文")).toEqual([]);
    mark("history.restore");
    await restore(ws, saved.version as string, { path: notes });
    expect((await searchLibraryNotes(ws, "合成恢复正文"))[0]?.file).toBe(file);
    mark("index.observe-change");
    const dir = `learning/${topic.topic}`;
    await externalChange([dir, file, notes], () => rmSync(ws.resolve(dir), { recursive: true }));
    expect(await searchLibraryNotes(ws, "合成恢复正文")).toEqual([]);
    mark("history.restore");
    await restore(ws, saved.version as string, { path: `learning/${topic.topic}` });
    expect((await searchLibraryNotes(ws, "合成恢复正文"))[0]?.file).toBe(file);
  } catch (error) {
    failures.push(error);
  } finally {
    mark("cleanup.begin");
    try {
      await disposeNoteIndex(ws);
      mark("cleanup.index-closed");
      rmSync(ws.root, { recursive: true, force: true });
      mark("cleanup.files-removed");
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, "Note search body and cleanup failed");
  if (failures.length) throw failures[0];
});

it("正文索引支持中英文、转义、修改、重命名和删除，热搜索不读资料文件", async (context) => {
  const mark = lifecycle(context);
  mark("setup.begin");
  const ws = new Workspace(tmp());
  mark("workspace.ready");
  const failures: unknown[] = [];
  const file = "decisions/synthetic/STATUS.md";
  try {
    ws.writeText(file, "---\ntitle: 合成决定\n---\n\nOnly the body contains 海边散步 and 50%_value.");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "海边")).toEqual([
      expect.objectContaining({ file, title: "合成决定" }),
    ]);
    const read = vi.spyOn(ws, "readText");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "ONLY THE BODY")).toHaveLength(1);
    mark("index.search");
    expect(await searchLibraryNotes(ws, "%_")).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
    ws.writeText(file, "---\ntitle: 合成决定\n---\n\nChanged to 山间散步.");
    mark("index.search");
    expect(await searchLibraryNotes(ws, "海边")).toEqual([]);
    mark("index.search");
    expect(await searchLibraryNotes(ws, "山间")).toHaveLength(1);
    const oldDir = "decisions/synthetic";
    const newDir = "decisions/renamed";
    mark("index.observe-change");
    await externalChange([oldDir, newDir], () => renameSync(ws.resolve(oldDir), ws.resolve(newDir)));
    expect((await searchLibraryNotes(ws, "山间"))[0]?.file).toBe(`${newDir}/STATUS.md`);
    mark("index.observe-change");
    await externalChange([newDir, `${newDir}/STATUS.md`], () =>
      rmSync(ws.resolve(newDir), { recursive: true }),
    );
    expect(await searchLibraryNotes(ws, "山间")).toEqual([]);
  } catch (error) {
    failures.push(error);
  } finally {
    mark("cleanup.begin");
    try {
      await disposeNoteIndex(ws);
      mark("cleanup.index-closed");
      rmSync(ws.root, { recursive: true, force: true });
      mark("cleanup.files-removed");
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, "Note search body and cleanup failed");
  if (failures.length) throw failures[0];
});

it("短中文词在截断前按相关度排序，同一主题的分词命中只出现一次", async () => {
  const ws = new Workspace(tmp());
  const file = "learning/z/STATUS.md";
  try {
    for (let i = 0; i < 50; i++) {
      ws.writeText(`learning/a-${i}/STATUS.md`, "# 夜间观察\n\n星图。");
    }
    ws.writeText(file, "# 星图\n\n天文观测心得。");
    ws.writeText("learning/z/notes.md", "月面记录与星图。");
    const matches = await searchLibraryNotes(ws, "星图");
    expect(matches).toHaveLength(50);
    expect(matches[0]?.file).toBe(file);
    for (const query of ["天文 月面", "天文观测 月面记录", "观测天文"]) {
      expect((await searchLibraryNotes(ws, query)).map((result) => result.file)).toEqual([file]);
    }
  } finally {
    await disposeNoteIndex(ws);
  }
});
