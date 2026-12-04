import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { stageCli } from "./stage-cli.mjs";

const root = mkdtempSync(join(tmpdir(), "kaitu-cli-payload-"));
const home = join(root, "home");
const source = resolve("packages/cli/dist/main.js");
const probe = join(root, "inputs.mjs");
const seed = join(root, "seed");
const ws = join(root, "fixture");
let staged: string;
const exec = promisify(execFile);

async function run(cli: string, args: string[], trace: string) {
  const { stdout, stderr } = await exec(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--import", pathToFileURL(probe).href, cli, ...args],
    {
      cwd: root,
      encoding: "buffer",
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        APPDATA: home,
        TZ: "UTC",
        KAITU_DIR: ws,
        KAITU_TEST_BRIDGES: trace,
      },
    },
  );
  // execFile rejects on every nonzero exit. Compare both output streams as raw bytes.
  return { stdout, stderr };
}

beforeAll(async () => {
  mkdirSync(home);
  writeFileSync(
    probe,
    `
import crypto from "node:crypto";
import { appendFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
mock.timers.enable({apis:["Date"],now:Date.UTC(2026,11,2,8)});
const random = crypto.randomBytes;
crypto.randomBytes = (n,...args) => n===16 && !args.length ? Buffer.alloc(16,7) : random(n,...args);
syncBuiltinESMExports();
registerHooks({load(url,ctx,next){
  const result=next(url,ctx);
  if(url.includes("/node_modules/@deepseek-ai/") && /\\/bridge-\\d+\\.js$/.test(url))
    appendFileSync(process.env.KAITU_TEST_BRIDGES,url+"\\n");
  return result;
}});
`,
  );
  [staged] = await Promise.all([
    stageCli(root),
    run(source, ["init", seed, "--timezone", "UTC"], join(root, "init.log")),
  ]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const commands = [
  ["--version"],
  ["--help"],
  ["record", "list", "workout", "--from", "2026-12-02"],
  ["record", "add", "workout", "--json", '{"exercise":"合成慢跑","modality":"cardio","duration_min":25}'],
  ["task", "add", "--title", "合成待办"],
  ["status"],
];

for (const args of commands) {
  it(`staged CLI matches source for ${args.slice(0, 2).join(" ")}`, async () => {
    async function fromSeed(cli: string, trace: string) {
      cpSync(seed, ws, { recursive: true });
      try {
        return await run(cli, args, trace);
      } finally {
        rmSync(ws, { recursive: true, force: true });
      }
    }
    const baseline = await fromSeed(source, join(root, "source.log"));
    const trace = join(root, `staged-${args[0]}.log`);
    const actual = await fromSeed(staged, trace);
    expect(actual).toEqual(baseline);
    if (args[0] === "--version") {
      const { version } = JSON.parse(readFileSync("packages/cli/package.json", "utf8"));
      expect(actual.stdout.toString()).toBe(`${version}\n`);
    }
    if (args[0] === "status") expect(readFileSync(trace, "utf8")).toContain("/node_modules/@deepseek-ai/");
  });
}

it("reports each relocation phase on stderr while JSON stdout remains parseable", async () => {
  const cloud = join(root, "synthetic-cloud");
  mkdirSync(cloud);
  cpSync(seed, ws, { recursive: true });
  try {
    const enable = await run(
      staged,
      ["sync", "enable", "drive", "--dir", cloud, "--json-out"],
      join(root, "move.log"),
    );
    const remote = join(cloud, "kaitu-ai-memory");
    expect(JSON.parse(enable.stdout.toString()).root).toBe(remote);
    const disabled = await run(
      staged,
      ["drive", "disable", "--dir", remote, "--to", ws, "--json-out"],
      join(root, "return.log"),
    );
    expect(JSON.parse(disabled.stdout.toString()).root).toBe(ws);
    for (const result of [enable, disabled])
      expect(result.stderr.toString().trim().split(/\r?\n/)).toEqual([
        "正在迁移资料…",
        "盘点",
        "存版本",
        "搬移",
        "存版本",
        "检查",
      ]);
  } finally {
    rmSync(ws, { recursive: true, force: true });
    rmSync(cloud, { recursive: true, force: true });
  }
});

it("staged CLI validates a workspace workout schema through the runtime compiler", async () => {
  cpSync(seed, ws, { recursive: true });
  try {
    const schema = JSON.parse(readFileSync("schemas/workout.schema.json", "utf8"));
    schema.required.push("equipment");
    schema.properties.equipment = { const: "synthetic" };
    mkdirSync(join(ws, "health/schemas"), { recursive: true });
    writeFileSync(join(ws, "health/schemas/workout.schema.json"), JSON.stringify(schema));
    const workout = { exercise: "合成慢跑", modality: "cardio", duration_min: 25 };
    const add = (record: object) =>
      run(
        staged,
        ["record", "add", "workout", "--json-out", "--json", JSON.stringify(record)],
        join(root, "custom.log"),
      );
    await expect(add(workout)).rejects.toMatchObject({ code: 2 });
    const { stdout } = await add({ ...workout, equipment: "synthetic" });
    expect(JSON.parse(stdout.toString())).toMatchObject({
      record: { equipment: "synthetic" },
      version: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
