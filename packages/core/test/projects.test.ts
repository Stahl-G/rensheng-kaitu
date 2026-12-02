import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { strToU8, zipSync } from "fflate";
import git from "isomorphic-git";
import { expect, it, vi } from "vitest";
import {
  addRecord,
  createProject,
  listProjects,
  projectStatusFiles,
  readProject,
  readRecords,
  setProject,
  syncProject,
} from "../src/index.js";
import { freshWorkspace, tmp } from "./helpers.js";

it("项目列表和状态索引共用同一份状态，外部改写后重新读取", async () => {
  const ws = await freshWorkspace();
  const slug = "synthetic";
  const file = `projects/${slug}/STATUS.md`;
  const log = `projects/${slug}/log.md`;
  try {
    ws.writeText(file, "---\ngithub:\n  repo: example/synthetic\n---\n");
    ws.writeText(log, "## 2026-10-01\n记录\n");
    const stable = new Date(Date.now() - 60_000);
    for (const path of [file, log]) fs.utimesSync(join(ws.root, path), stable, stable);
    const reads = vi.spyOn(ws, "readText");
    expect(listProjects(ws, { slug })[0]).toMatchObject({
      title: slug,
      github: { repo: "example/synthetic" },
      lastLogDate: "2026-10-01",
    });
    expect(projectStatusFiles(ws)).toContainEqual({ file, module: "项目" });
    for (const path of [file, log]) {
      expect(reads.mock.calls.filter(([name]) => name === path)).toHaveLength(1);
    }

    fs.writeFileSync(join(ws.root, file), "---\ntitle: 已改名\n---\n");
    expect(projectStatusFiles(ws)).toContainEqual({ file, module: "已改名" });
    expect(listProjects(ws, { slug })[0]).toMatchObject({ title: "已改名", github: null });
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

it("项目七日指标在后续读取换时区和跨午夜时重新按当地日期汇总", async () => {
  const ws = await freshWorkspace("UTC");
  try {
    ws.writeText("projects/synthetic/STATUS.md", "---\ntitle: 合成项目\n---\n");
    const first = addRecord(ws, "project_metric", {
      project: "synthetic",
      kind: "words",
      value: 100,
      ts: "2026-10-30T23:30:00Z",
    });
    for (const [kind, value, ts] of [
      ["words", 150, "2026-10-31T00:30:00Z"],
      ["commits", 2, "2026-10-31T00:30:00Z"],
      ["words", 170, "2026-11-01T00:30:00Z"],
    ] as const)
      addRecord(ws, "project_metric", { project: "synthetic", kind, value, ts });
    const original = ws.readText(first.file);
    const now = new Date("2026-10-31T23:59:00Z");
    const recent = (at = now) => listProjects(ws, { now: at })[0]?.recent7;
    const utc = recent();
    expect(utc?.daily.at(-1)).toEqual({ date: "2026-10-31", words: 50, commits: 2 });
    expect(utc?.words).toBe(50);

    ws.writeText("me/rules.md", "---\ntimezone: Pacific/Kiritimati\n---\n");
    const shifted = recent();
    expect(shifted?.daily.at(-1)?.date).toBe("2026-11-01");
    expect(shifted?.daily.find((day) => day.date === "2026-10-31")).toEqual({
      date: "2026-10-31",
      words: null,
      commits: 2,
    });
    ws.writeText("me/rules.md", "---\ntimezone: UTC\n---\n");
    expect(recent()).toEqual(utc);
    expect(recent(new Date("2026-11-01T00:31:00Z"))?.daily.at(-1)).toEqual({
      date: "2026-11-01",
      words: 20,
      commits: null,
    });
    expect(ws.readText(first.file)).toBe(original);
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

it("正文 glob、Markdown 和 docx 混合计数，重复同步修订当天记录与日志", async () => {
  const root = tmp();
  const ws = await freshWorkspace();
  try {
    const manuscript = join(root, "manuscript");
    fs.mkdirSync(manuscript);
    fs.writeFileSync(
      join(manuscript, "chapter.md"),
      "# 月光\n\n**你好世界**，hello world! [继续](https://example.test)\n",
    );
    fs.writeFileSync(
      join(manuscript, "chapter.docx"),
      zipSync({
        "word/document.xml": strToU8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>月球 night sky</w:t></w:r></w:p></w:body></w:document>',
        ),
      }),
    );
    for (const dir of ["archived", "node_modules", ".hidden"]) {
      fs.mkdirSync(join(manuscript, dir));
      fs.writeFileSync(join(manuscript, dir, "ignored.md"), "不应计数");
    }
    fs.writeFileSync(join(root, "outline.md"), "不应计数");
    const { slug } = await createProject(ws, {
      title: "合成写作",
      kind: "personal",
      links: [{ path: root, role: "manuscript", include: ["manuscript/**/*.{md,docx}"] }],
    });
    await setProject(ws, slug, { next: [{ id: "draft", title: "续写", status: "todo" }] });
    const first = await syncProject(ws, slug, { now: new Date("2026-10-14T04:00:00Z") });
    expect(first.issues).toEqual([]);
    expect(first.metrics[0]?.value).toBe(14);
    const reads = vi.spyOn(fs, "readFileSync");
    const chapterReads = () => {
      const paths = reads.mock.calls.map(([file]) => file);
      return paths.filter((file) => String(file).startsWith(manuscript));
    };
    try {
      await syncProject(ws, slug, { now: new Date("2026-10-14T05:00:00Z") });
      expect(chapterReads()).toEqual([]);
      fs.appendFileSync(join(manuscript, "chapter.md"), "\n星海 one more\n");
      await syncProject(ws, slug, { now: new Date("2026-10-15T04:00:00Z") });
      expect(chapterReads()).toEqual([join(manuscript, "chapter.md")]);
    } finally {
      reads.mockRestore();
    }
    fs.appendFileSync(join(manuscript, "chapter.md"), "继续\n");
    const last = await syncProject(ws, slug, { now: new Date("2026-10-15T05:00:00Z") });
    expect(last.issues).toEqual([]);
    const rows = readRecords(ws, "project_metric");
    expect(rows.map((r) => r.value)).toEqual([14, 20]);
    expect(rows[1]?.rev).toBe(2);
    const log = readProject(ws, slug).log;
    expect(log.split("<!-- sync:words -->")).toHaveLength(3);
    expect(log).toContain("20（+6）");
    expect(listProjects(ws, { now: new Date("2026-10-15T05:00:00Z") })[0]?.recent7.words).toBe(6);
    const snapshot = rows.map((r) => ({ ...r }));
    fs.rmSync(root, { recursive: true });
    expect((await syncProject(ws, slug)).issues).toHaveLength(1);
    expect(readRecords(ws, "project_metric")).toEqual(snapshot);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

it("同步修正日志日期倒序、同日标题去重，保留计数与原仓库", async () => {
  const repo = tmp();
  const ws = await freshWorkspace();
  const files = (root: string): Record<string, string> => {
    const out: Record<string, string> = {};
    function walk(dir: string) {
      for (const item of fs.readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = join(dir, item.name);
        if (item.isDirectory()) walk(path);
        else out[path] = fs.readFileSync(join(root, path)).toString("base64");
      }
    }
    walk("");
    return out;
  };
  try {
    await git.init({ fs, dir: repo, defaultBranch: "main" });
    fs.writeFileSync(join(repo, "chapter.txt"), "old");
    await git.add({ fs, dir: repo, filepath: "chapter.txt" });
    const old = await git.commit({
      fs,
      dir: repo,
      message: "old",
      author: {
        name: "Test",
        email: "test@localhost",
        timestamp: Date.parse("2026-09-01T00:00:00Z") / 1000,
      },
    });
    for (const [index, title] of ["edit chapter", "edit chapter"].entries()) {
      await git.branch({ fs, dir: repo, ref: `work-${index}`, object: old, checkout: true });
      fs.writeFileSync(join(repo, "chapter.txt"), `synthetic ${index}`);
      await git.add({ fs, dir: repo, filepath: "chapter.txt" });
      await git.commit({
        fs,
        dir: repo,
        message: title,
        author: {
          name: "Test",
          email: "test@localhost",
          timestamp: Date.parse(index === 0 ? "2026-10-13T16:30:00Z" : "2026-10-14T01:00:00Z") / 1000,
          timezoneOffset: 0,
        },
      });
    }
    await git.addRemote({ fs, dir: repo, remote: "origin", url: "https://example.test/offline.git" });
    await git.writeRef({
      fs,
      dir: repo,
      ref: "refs/remotes/origin/shared",
      value: await git.resolveRef({ fs, dir: repo, ref: "HEAD" }),
    });
    await git.writeRef({
      fs,
      dir: repo,
      ref: "refs/remotes/orphan/mirror",
      value: await git.resolveRef({ fs, dir: repo, ref: "work-0" }),
    });
    await git.checkout({ fs, dir: repo, ref: "main" });
    const before = files(repo);
    const objectReads = vi.spyOn(fs.promises, "readFile");
    const head = await git.resolveRef({ fs, dir: repo, ref: "HEAD" });
    const { slug } = await createProject(ws, {
      title: "synthetic-code",
      kind: "work",
      links: [{ path: repo, role: "repo" }],
    });
    const sections = ["2026-10-11", "2026-10-10", "2026-10-09", "2026-10-14"].map(
      (date) => `## ${date}\n\n- 手写 ${date}\n`,
    );
    ws.writeText(`projects/${slug}/log.md`, `# 项目进展\n\n${sections.join("\n")}`);
    objectReads.mockClear();
    expect((await syncProject(ws, slug, { now: new Date("2026-10-14T05:00:00Z") })).metrics).toEqual([]);
    const commitsRead = objectReads.mock.calls.filter(([file]) =>
      String(file).replaceAll("\\", "/").startsWith(join(repo, ".git/objects/").replaceAll("\\", "/")),
    );
    expect(commitsRead).toHaveLength(3);
    objectReads.mockRestore();
    expect(readProject(ws, slug).log).toBe(
      `# 项目进展\n\n${[...sections].sort((a, b) => b.localeCompare(a)).join("\n")}`,
    );
    await syncProject(ws, slug, { now: new Date("2026-10-15T05:00:00Z") });
    await syncProject(ws, slug, { now: new Date("2026-10-15T06:00:00Z") });
    expect(
      readRecords(ws, "project_metric").map((r) => ({ kind: r.kind, value: r.value, detail: r.detail })),
    ).toEqual([{ kind: "commits", value: 2, detail: ["edit chapter"] }]);
    expect(readProject(ws, slug).log).toContain("2 次提交：edit chapter");
    const log = readProject(ws, slug).log;
    expect([...log.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual([
      "2026-10-14",
      "2026-10-11",
      "2026-10-10",
      "2026-10-09",
    ]);
    for (const section of sections) expect(log).toContain(section.trimEnd());
    expect(log.split("edit chapter")).toHaveLength(2);
    expect(log.split("<!-- sync:commits -->")).toHaveLength(2);
    expect(await git.resolveRef({ fs, dir: repo, ref: "HEAD" })).toBe(head);
    expect(files(repo)).toEqual(before);
    const cloneRoot = tmp();
    try {
      const source = join(cloneRoot, "source");
      fs.mkdirSync(source);
      await git.init({ fs, dir: source, defaultBranch: "main" });
      for (const title of ["recent A", "recent B"]) {
        fs.writeFileSync(join(source, "chapter.txt"), title);
        await git.add({ fs, dir: source, filepath: "chapter.txt" });
        await git.commit({
          fs,
          dir: source,
          message: title,
          author: {
            name: "Test",
            email: "test@localhost",
            timestamp: Date.parse("2026-10-14T01:00:00Z") / 1000,
            timezoneOffset: 0,
          },
        });
      }
      const shallow = join(cloneRoot, "shallow");
      const full = join(cloneRoot, "full");
      for (const [target, extra] of [
        [shallow, ["--depth", "1"]],
        [full, []],
      ] as const)
        execFileSync(
          "git",
          ["clone", "--single-branch", "--branch", "main", ...extra, pathToFileURL(source).href, target],
          { stdio: "pipe" },
        );
      const shallowHead = await git.resolveRef({ fs, dir: shallow, ref: "HEAD" });
      expect(await git.resolveRef({ fs, dir: full, ref: "HEAD" })).toBe(shallowHead);
      expect(await git.listBranches({ fs, dir: full })).toEqual(["main"]);
      expect(await git.listBranches({ fs, dir: shallow })).toEqual(["main"]);
      const parent = (await git.readCommit({ fs, dir: shallow, oid: shallowHead })).commit.parent[0];
      expect(parent).toBeTruthy();
      await expect(git.readCommit({ fs, dir: shallow, oid: parent as string })).rejects.toThrow();
      for (const [title, paths] of [
        ["shallow-first", [shallow, full]],
        ["full-first", [full, shallow]],
      ] as const) {
        const linked = await createProject(ws, {
          title,
          kind: "work",
          links: paths.map((path) => ({ path, role: "repo" as const })),
        });
        const result = await syncProject(ws, linked.slug, { now: new Date("2026-10-15T06:00:00Z") });
        expect(result.issues).toEqual([]);
        expect(
          readRecords(ws, "project_metric")
            .filter((row) => row.project === linked.slug)
            .map((row) => row.value),
        ).toEqual([2]);
      }
      expect(fs.readFileSync(join(shallow, ".git/shallow"), "utf8").trim()).toBe(shallowHead);
    } finally {
      fs.rmSync(cloneRoot, { recursive: true, force: true });
    }
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

it("项目阶段认常见写法、没写补进行中，写了却认不出的报格式错误", async () => {
  const ws = await freshWorkspace();
  ws.writeText("projects/novel/STATUS.md", "---\ntitle: 小说\nstage: completed\n---\n");
  ws.writeText("projects/garden/STATUS.md", "---\ntitle: 花园\n---\n");
  ws.writeText("projects/typo/STATUS.md", "---\ntitle: 错字\nstage: donee\n---\n");
  expect(readProject(ws, "novel").data.stage).toBe("done");
  expect(readProject(ws, "garden").data.stage).toBe("active");
  expect(() => readProject(ws, "typo")).toThrow(/项目状态格式不合法/);
  // 类型同理：认得出的换成规范值，写错的报格式错误，不悄悄改成个人
  ws.writeText("projects/job/STATUS.md", "---\ntitle: 上班\nkind: 工作\n---\n");
  ws.writeText("projects/biz/STATUS.md", "---\ntitle: 生意\nkind: business\n---\n");
  expect(readProject(ws, "job").data.kind).toBe("work");
  expect(() => readProject(ws, "biz")).toThrow(/项目状态格式不合法/);
});
