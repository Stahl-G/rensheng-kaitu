import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Workspace, doctor, renderAgentsMd, validateWorkspace } from "../src/index.js";
import { freshWorkspace, tmp } from "./helpers.js";

describe("init / doctor / validate", () => {
  it("新建的工作区 doctor 全部通过", async () => {
    const ws = await freshWorkspace();
    const checks = await doctor(ws);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  it("指定时区写进 rules.md", async () => {
    const ws = await freshWorkspace("Europe/Berlin");
    expect(ws.timeZone()).toBe("Europe/Berlin");
    expect(validateWorkspace(ws)).toEqual([]);
  });

  it("下次打开隔离收件箱中新建和原地改写的银行邮件，保留工作区外的邮件", async () => {
    const ws = await freshWorkspace();
    const name = `channel-${"a".repeat(64)}.note.md`;
    const changed = `inbox/notes/2026-10-15/${name}`;
    const added = `inbox/processed/deeper/${name}`;
    const syntheticMail = "来源：imap\n发件人：fixture@cmbchina.com\n标题：合成交易提醒\n";
    ws.writeText(changed, syntheticMail.replace("imap", "file"));
    new Workspace(ws.root, { deferOverview: true });
    expect(ws.exists(changed)).toBe(true);

    writeFileSync(ws.resolve(changed), syntheticMail);
    ws.writeText(added, syntheticMail);
    const outside = tmp();
    writeFileSync(join(outside, name), syntheticMail);
    mkdirSync(ws.resolve("inbox/agents"), { recursive: true });
    symlinkSync(outside, ws.resolve("inbox/agents/outside"), "junction");

    const reopened = new Workspace(ws.root, { deferOverview: true });
    for (const path of [changed, added]) {
      expect(reopened.exists(path)).toBe(false);
      const hash = createHash("sha256").update(path).update(syntheticMail).digest("hex");
      expect(reopened.readText(`.kaitu/bank-mail-archive/${hash}.note.md`)).toBe(syntheticMail);
    }
    expect(reopened.readText(`inbox/agents/outside/${name}`)).toBe(syntheticMail);

    const outsideNotes = join(outside, "notes");
    mkdirSync(outsideNotes);
    writeFileSync(join(outsideNotes, name), syntheticMail);
    renameSync(ws.resolve("inbox"), ws.resolve("inbox-original"));
    symlinkSync(outside, ws.resolve("inbox"), "junction");
    const redirected = new Workspace(ws.root, { deferOverview: true });
    expect(redirected.readText(`inbox/notes/${name}`)).toBe(syntheticMail);
  });

  it("旧待办定义在其他模块时保留，确实缺少时补回", async () => {
    const ws = await freshWorkspace();
    const me = ws.readJson<{ records: Record<string, unknown> }>("me/module.json");
    const { task, ...records } = me.records;
    ws.writeJson("me/module.json", { ...me, records });
    ws.writeJson("custom/module.json", {
      id: "custom",
      name: "合成模块",
      version: 1,
      visibility: "agent",
      records: { task },
    });
    const reopened = new Workspace(ws.root, { deferOverview: true });
    expect(reopened.readJson<typeof me>("me/module.json").records.task).toBeUndefined();

    ws.writeJson("custom/module.json", { id: "custom", name: "合成模块", version: 1, visibility: "agent" });
    const upgraded = new Workspace(ws.root, { deferOverview: true });
    expect(upgraded.readJson<typeof me>("me/module.json").records.task).toEqual(task);
  });

  it("重新打开读取更新过的时区，并照常校验别名与无效值", async () => {
    const ws = await freshWorkspace("Asia/Shanghai");
    expect(ws.timeZone()).toBe("Asia/Shanghai");
    ws.writeText("me/rules.md", "---\ntimezone: US/Eastern\n---\n");
    expect(new Workspace(ws.root, { deferOverview: true }).timeZone()).toBe("US/Eastern");
    ws.writeText("me/rules.md", "---\ntimezone: Invalid/Zone\n---\n");
    expect(() => new Workspace(ws.root, { deferOverview: true }).timeZone()).toThrow(/无效的时区/);
  });

  it("validate 报出损坏的行、放错月份的记录和不合法的 frontmatter，并带行号", async () => {
    const ws = await freshWorkspace();
    const base = { by: "agent", exercise: "深蹲", sets: 3, reps: 12, weight_kg: 60, session_id: "s" };
    const file = join(ws.root, "health/data/workouts/2026-10.jsonl");
    ws.writeText("health/data/workouts/2026-10.jsonl", "");
    appendFileSync(
      file,
      `${JSON.stringify({ id: "01J9Z8Y7X6W5V4T3S2R1Q0P9N8", ts: "2026-10-15T20:00:00+08:00", ...base })}\n`,
    );
    appendFileSync(file, "{broken\n");
    appendFileSync(
      file,
      `${JSON.stringify({ id: "01J9Z8Y7X6W5V4T3S2R1Q0P9N9", ts: "2026-11-02T20:00:00+08:00", ...base })}\n`,
    );
    ws.writeText(
      "health/STATUS.md",
      // 状态写成 doing 这类会自动认成待办；YAML 本身写坏了才报告。
      "---\nupdated: 2026-10-15T21:00:00+08:00\nnext: [ { id: a, title: b\n---\n",
    );

    const issues = validateWorkspace(ws);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "health/data/workouts/2026-10.jsonl", line: 2 }),
        expect.objectContaining({
          file: "health/data/workouts/2026-10.jsonl",
          line: 3,
          message: expect.stringMatching(/2026-11/),
        }),
        expect.objectContaining({ file: "health/STATUS.md" }),
      ]),
    );
    expect(issues).toHaveLength(3);
    for (const path of ["health", "health/STATUS.md", "health/data/workouts/2026-10.jsonl"])
      expect(validateWorkspace(ws, path)).toEqual(
        issues.filter((issue) => issue.file === path || issue.file.startsWith(`${path}/`)),
      );
    expect(validateWorkspace(ws, "me")).toEqual([]);
    expect((await doctor(ws)).find((c) => c.name === "数据格式校验")?.ok).toBe(false);
  });

  it("自定义模块可用自己的 schema，并引用公共字段", async () => {
    const ws = await freshWorkspace();
    ws.writeJson("books/module.json", {
      id: "books",
      name: "读书",
      version: 1,
      visibility: "agent",
      records: { book: { path: "data/{YYYY-MM}.jsonl", schema: "schemas/book.schema.json" } },
    });
    ws.writeJson("books/schemas/book.schema.json", {
      allOf: [{ $ref: "record-base.schema.json" }],
      required: ["title"],
      properties: { title: { type: "string" } },
    });
    expect(validateWorkspace(ws)).toEqual([]);
    const { addRecord } = await import("../src/index.js");
    expect(addRecord(ws, "book", { title: "置身事内" }, { now: new Date("2026-10-15T00:00:00Z") }).file).toBe(
      "books/data/2026-10.jsonl",
    );
    expect(() => addRecord(ws, "book", { author: "x" })).toThrow(/title/);
  });

  it.skipIf(process.platform === "win32")("密钥文件权限不对时 doctor 报错", async () => {
    const ws = await freshWorkspace();
    chmodSync(join(ws.root, ".kaitu/secrets.json"), 0o644);
    expect((await doctor(ws)).find((c) => c.name.startsWith("密钥文件"))?.ok).toBe(false);
  });

  it("重新生成 AGENTS.md 保留用户追加的内容", async () => {
    const ws = await freshWorkspace();
    expect(renderAgentsMd(ws).length).toBeLessThanOrEqual(4000);
    expect(ws.exists("SKILL.md")).toBe(false);
    ws.writeText("AGENTS.md", `${ws.readText("AGENTS.md")}\n\n我喜欢简短的回答。\n`);
    expect(renderAgentsMd(ws)).toMatch(/重新生成时保留 -->\n\n\n我喜欢简短的回答。\n$/);
  });
});
