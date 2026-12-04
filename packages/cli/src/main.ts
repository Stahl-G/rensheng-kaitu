#!/usr/bin/env node
import { enableCompileCache } from "node:module";
import { parseArgs } from "node:util";

import manifest from "../package.json" with { type: "json" };

const options = {
  version: { type: "boolean" },
  via: { type: "string" },
  create: { type: "boolean" },
  "backup-text": { type: "boolean" },
  "no-text": { type: "boolean" },
  records: { type: "boolean" },
  "no-records": { type: "boolean" },
  channels: { type: "boolean" },
  install: { type: "boolean" },
  "no-automation": { type: "boolean" },
  only: { type: "string" },
  title: { type: "string" },
  slug: { type: "string" },
  due: { type: "string" },
  "remind-at": { type: "string" },
  project: { type: "string" },
  investment: { type: "string" },
  all: { type: "boolean" },
  kind: { type: "string" },
  stage: { type: "string" },
  role: { type: "string" },
  date: { type: "string" },
  link: { type: "string", multiple: true },
  include: { type: "string", multiple: true },
  "next-json": { type: "string" },
  "drive-dir": { type: "string" },
  sample: { type: "boolean" },
  http: { type: "boolean" },
  rotate: { type: "boolean" },
  clear: { type: "boolean" },
  tools: { type: "string" },
  pose: { type: "string" },
  ts: { type: "string" },
  notes: { type: "string" },
  file: { type: "string" },
  port: { type: "string" },
  "no-open": { type: "boolean" },
  dir: { type: "string" },
  json: { type: "string" },
  "json-out": { type: "boolean" },
  locale: { type: "string" },
  by: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  limit: { type: "string" },
  timezone: { type: "string" },
  message: { type: "string", short: "m" },
  "expected-revision": { type: "string" },
  type: { type: "string" },
  name: { type: "string" },
  text: { type: "string" },
  source: { type: "string" },
  sensitive: { type: "boolean" },
  "no-sensitive": { type: "boolean" },
  "dry-run": { type: "boolean" },
  calendar: { type: "string" },
  as: { type: "string" },
  folder: { type: "string" },
  cli: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

export type Values = ReturnType<
  typeof parseArgs<{ options: typeof options; allowPositionals: true }>
>["values"];

async function start(argv: string[]): Promise<number> {
  const inputArgs =
    argv[0] === "backup"
      ? argv.map((arg) => (arg === "--text" ? "--backup-text" : arg))
      : argv[0] === "investments"
        ? argv.map((arg) => (arg === "--json" ? "--json-out" : arg))
        : argv;
  const { values, positionals } = parseArgs({ args: inputArgs, options, allowPositionals: true });
  if (values.version) {
    console.log(manifest.version);
    return 0;
  }
  const [cmd, ...args] = positionals;
  if (!values.help && !values["json-out"]) {
    if (cmd === "init") console.error("正在准备开图工作区…");
    if (cmd === "ui") console.error("正在启动开图工作台…");
  }
  enableCompileCache();
  const { run } = await import("./commands.js");
  return run(cmd, args, values);
}

start(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    const err = e as Error & { code?: string };
    console.error(
      err.name === "KaituError" || err.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? err.message : err.stack,
    );
    process.exitCode = 2;
  },
);
