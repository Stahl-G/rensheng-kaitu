import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  KaituError,
  createHomeCache,
  history,
  localDate,
  parseFrontmatter,
  readRecords,
  snapshot,
  stringifyFrontmatter,
} from "@kaitu/core";
import { afterEach, expect, it } from "vitest";
import { appleHealthZip, clonedWorkspace } from "../../core/test/helpers.js";
import { startUi, uiErrorMessage } from "../src/ui/server.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(prepareHome = false) {
  const root = mkdtempSync(join(tmpdir(), "kaitu-ui-"));
  cleanup.push(async () => rmSync(root, { recursive: true, force: true }));
  const ws = await clonedWorkspace(undefined, root);
  ws.writeText(
    "NOW.md",
    stringifyFrontmatter(
      {
        date: "2026-10-15",
        blocks: [
          { id: "p1", title: "腿部训练", kind: "proposal", status: "pending", start: "18:00", end: "19:00" },
        ],
      },
      "正文\n",
    ),
  );
  await snapshot(ws, "计划");
  if (prepareHome) {
    const home = createHomeCache(ws, () => {});
    try {
      await expect.poll(() => home.read().loading, { timeout: 15000 }).toBe(false);
      expect(home.read().error).toBeNull();
    } finally {
      await home.close();
    }
  }
  const ui = await startUi(ws, {
    port: 0,
    open: false,
    snapshotDelayMs: 80,
    refreshDelayMs: 10,
    inboxStableMs: 30,
  });
  cleanup.push(ui.close);
  return { ws, ui };
}
it("按当前语言显示搬移错误和未知错误的操作提示", () => {
  for (const raw of ["合成的底层错误详情", "Synthetic filesystem detail"]) {
    const known = new KaituError(raw, "MIGRATION_CHECK");
    expect(uiErrorMessage(known, "zh-CN")).toBe("资料搬移检查未通过，请核对资料位置和备份。");
    expect(uiErrorMessage(known, "en")).toBe(
      "The folder move check failed. Review the workspace location and backup.",
    );
    const unknown = new KaituError(raw, "NEW_BUSINESS_ERROR");
    expect(uiErrorMessage(unknown, "zh-CN")).toBe("操作未完成，请检查输入后重试。");
    expect(uiErrorMessage(unknown, "en")).toBe(
      "The action could not be completed. Check the input and try again.",
    );
  }
});

it("保留产品的输入纠正和版本冲突原话", () => {
  for (const [code, message] of [
    ["BAD_ARGS", "缺少有效参数：file"],
    ["BAD_REFERENCE", "尝试不属于这个方向"],
    ["CONFLICT", "记录已更新，请刷新 / Record changed; refresh"],
    ["INVALID_DOCUMENT", "项目状态格式不合法"],
    ["INVALID_MEMORY", "记忆没有正文 text"],
    ["INVALID_MEMORY", "记忆不合法：/ 缺少字段 text"],
    ["INVALID_RECORD", "「sleep」记录不合法：/ 缺少字段 start；/ 缺少字段 end"],
    ["INVALID_RECORD", "睡眠阶段须在记录起止时间内且结束晚于开始"],
  ] as const) {
    for (const locale of ["zh-CN", "en"] as const) {
      expect(uiErrorMessage(new KaituError(message, code), locale)).toBe(message);
    }
  }
});

it("同一业务码下的底层详情与内层异常使用当前语言的固定提示", () => {
  const authored = "缺少有效参数：file";
  const errors = [
    new KaituError("synthetic storage detail", "BAD_ARGS"),
    new KaituError("合成位置 /synthetic/example.txt", "BAD_ARGS"),
    new KaituError(String.raw`Synthetic location C:\synthetic\example.txt`, "BAD_ARGS"),
    Object.assign(new Error(authored), { code: "BAD_ARGS" }),
    Object.assign(new KaituError(authored, "BAD_ARGS"), { cause: new Error("synthetic detail") }),
    Object.assign(new KaituError(authored, "BAD_ARGS"), { errors: [new Error("synthetic detail")] }),
  ];
  for (const error of errors) {
    expect(uiErrorMessage(error, "zh-CN")).toBe("输入内容有误，请检查后重试。");
    expect(uiErrorMessage(error, "en")).toBe("Check the input and try again.");
  }
});

it("日历附件预览与确认使用同一份内容并返回导入回执", async () => {
  const { ws, ui } = await setup();
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const calendar = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:synthetic-attachment",
    `DTSTART:${day}T090000Z`,
    `DTEND:${day}T100000Z`,
    "SUMMARY:合成日程",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const headers = { "X-Kaitu": "1", Origin: ui.url };
  const preview = await fetch(`${ui.url}/api/import/preview?source=ics&name=Example.ics`, {
    method: "POST",
    headers,
    body: calendar,
  });
  expect(preview.status).toBe(200);
  const body = await preview.json();
  expect(body.preview).toMatchObject({ added: 1 });
  const response = await fetch(`${ui.url}/api/import/confirm`, {
    method: "POST",
    headers,
    body: JSON.stringify({ token: body.token }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ before: expect.any(String), result: { added: 1 } });
  expect(readRecords(ws, "event")).toContainEqual(
    expect.objectContaining({ title: "合成日程", calendar: "Example" }),
  );
});
it("拒绝错误 Host、缺少 X-Kaitu 或非本机 Origin 的写操作", async () => {
  const { ws, ui } = await setup(true);
  const home = await fetch(`${ui.url}/api/product/home`, {
    method: "POST",
    headers: { "X-Kaitu": "1", Origin: ui.url },
    body: "[]",
  });
  expect(home.status).toBe(200);
  expect(await home.json()).toMatchObject({
    loading: false,
    error: null,
    data: { today: expect.any(String) },
  });
  const before = await history(ws);
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(`${ui.url}/api/state`, { headers: { Host: "attacker.example" } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
  expect(status).toBe(403);
  for (const headers of [
    { Origin: ui.url },
    { "X-Kaitu": "1", Origin: "https://attacker.example" },
    { "X-Kaitu": "1" },
  ]) {
    const response = await fetch(`${ui.url}/api/proposal`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "p1", decision: "confirmed" }),
    });
    expect(response.status).toBe(403);
  }
  expect(await history(ws)).toEqual(before);
});
it("外部改动自动生成版本，接口写入不会被监听器重复保存", async () => {
  const { ws, ui } = await setup();
  const before = (await history(ws)).length;
  const overview = ws.readText("OVERVIEW.md");
  const plan = parseFrontmatter<{ date: string; blocks: { title: string }[] }>(ws.readText("NOW.md"));
  if (plan.data.blocks[0]) plan.data.blocks[0].title = "外部改动后的训练";
  writeFileSync(join(ws.root, "NOW.md"), stringifyFrontmatter(plan.data, plan.body));
  await expect
    .poll(async () => ({ versions: (await history(ws)).length, overview: ws.readText("OVERVIEW.md") }), {
      timeout: 15000,
    })
    .toEqual({ versions: before + 1, overview: expect.stringContaining("外部改动后的训练") });
  expect(ws.readText("OVERVIEW.md")).not.toBe(overview);
  const response = await fetch(`${ui.url}/api/proposal`, {
    method: "POST",
    headers: { "X-Kaitu": "1", Origin: ui.url },
    body: JSON.stringify({ id: "p1", decision: "confirmed" }),
  });
  expect(response.status).toBe(200);
  await expect.poll(async () => (await history(ws)).length, { timeout: 15000 }).toBe(before + 2);
  ws.writeJson("inbox/agents/auto.proposal.json", {
    title: "散步",
    start: "20:00",
    end: "20:30",
    agent: "auto-source",
  });
  await expect.poll(async () => (await history(ws)).length, { timeout: 15000 }).toBe(before + 3);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await history(ws)).length).toBe(before + 3);
});

it("图片接口只返回有记录的照片，拒绝任意路径和 ..", async () => {
  const { ws, ui } = await setup();
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR1sAAAAASUVORK5CYII=",
    "base64",
  );
  const response = await fetch(`${ui.url}/api/photos/add?pose=side`, {
    method: "POST",
    headers: { "X-Kaitu": "1", Origin: ui.url },
    body: bytes,
  });
  expect(response.status).toBe(200);
  const { record } = await response.json();
  const photo = await fetch(`${ui.url}/api/photos/${record.id}`);
  expect(photo.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await photo.arrayBuffer())).toEqual(bytes);
  ws.writeText("health/files/photos/unregistered.png", bytes);
  for (const path of [
    "health/files/photos/unregistered.png",
    "../me/profile.md",
    "files/photos/../../me/profile.md",
  ]) {
    expect((await fetch(`${ui.url}/api/photos/${encodeURIComponent(path)}`)).status).not.toBe(200);
  }
  ws.appendLine(
    "health/data/photos/2026-10.jsonl",
    JSON.stringify({
      ...record,
      file: "files/photos/../secret.png",
      rev: 2,
    }),
  );
  expect((await fetch(`${ui.url}/api/photos/${record.id}`)).status).toBe(400);
});

it("工作台自动导入健康 zip 并归档原件", async () => {
  const { ws } = await setup();
  const before = (await history(ws)).length;
  const zip = appleHealthZip();
  const incoming = "inbox/health/export.zip";
  ws.writeText(incoming, zip);
  await expect.poll(() => readRecords(ws, "metric").length, { timeout: 5000 }).toBe(6);
  await expect.poll(async () => (await history(ws)).length, { timeout: 5000 }).toBe(before + 1);
  expect(readRecords(ws, "workout")).toMatchObject([
    { exercise: "跑步", modality: "cardio", duration_min: 60 },
  ]);
  const archived = `inbox/processed/${localDate(new Date(), ws.timeZone())}/export.zip`;
  expect(ws.exists(archived)).toBe(true);
  expect(ws.exists(incoming)).toBe(false);
});

it("独立资料接口无需 AI，JSON 空选项可读取财务，原文回读后才主动开启 AI", async () => {
  const { ws } = await setup();
  let launches = 0;
  const ui = await startUi(ws, {
    port: 0,
    open: false,
    openAi: async () => {
      launches++;
      return {};
    },
  });
  cleanup.push(ui.close);
  const call = async (method: string, args: unknown[] = []) => {
    const response = await fetch(`${ui.url}/api/product/${method}`, {
      method: "POST",
      headers: { "X-Kaitu": "1", Origin: ui.url },
      body: JSON.stringify(args),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const initial = await call("overview");
  expect(initial.metrics.every((metric: { target: unknown }) => metric.target === null)).toBe(true);
  const finance = await call("financeOverview", [null]);
  expect(finance.currencies).toEqual([]);
  expect(finance.records).toEqual([]);
  for (const method of ["financeAccounts", "financeInvestments"]) await call(method, [null]);
  await call("capture", ["今天散步四十分钟。"]);
  const overview = await call("overview");
  expect(overview.notes.some((note: { text: string }) => note.text.includes("今天散步四十分钟。"))).toBe(
    true,
  );
  expect(overview.sync.received).toBe(1);
  await call("decideProposal", ["p1", "confirmed"]);
  const plan = parseFrontmatter<{ blocks: { id: string; status: string }[] }>(ws.readText("NOW.md"));
  expect(plan.data.blocks.find((block) => block.id === "p1")?.status).toBe("confirmed");
  expect(launches).toBe(0);
  await call("openAi", ["一起回顾我的近期目标"]);
  expect(launches).toBe(1);
  expect(ws.readJson(".kaitu/cache/ai-draft.json", { internal: true })).toEqual({
    id: expect.any(String),
    text: "一起回顾我的近期目标",
  });
});

it("开启同步后用原来的 {to} 关闭同步，两个关闭接口都能回到本机", async () => {
  const { ws, ui } = await setup();
  const post = (path: string, body: unknown) =>
    fetch(`${ui.url}${path}`, {
      method: "POST",
      headers: { "X-Kaitu": "1", Origin: ui.url },
      body: JSON.stringify(body),
    });
  for (const [enable, disable, body] of [
    ["/api/sync/enable", "/api/sync/disable", { mode: "drive" }],
    ["/api/drive/enable", "/api/drive/disable", {}],
  ] as const) {
    const folder = mkdtempSync(join(tmpdir(), "kaitu-ui-sync-"));
    const back = mkdtempSync(join(tmpdir(), "kaitu-ui-back-"));
    // 放到最前面：先关掉服务（后台存版本），再删目录。
    cleanup.unshift(async () => {
      rmSync(folder, { recursive: true, force: true });
      rmSync(back, { recursive: true, force: true });
    });
    const enabled = await post(enable, { ...body, dir: folder });
    const enabledBody = await enabled.json();
    expect(enabled.status, JSON.stringify({ route: enable, response: enabledBody })).toBe(200);
    expect(enabledBody.mode).toBe("drive");
    const disabled = await post(disable, { to: join(back, "kaitu") });
    const disabledBody = await disabled.json();
    expect(disabled.status, JSON.stringify({ route: disable, response: disabledBody })).toBe(200);
    expect(disabledBody.mode).toBe("local");
    expect(ws.root).toBe(join(back, "kaitu"));
  }
});
