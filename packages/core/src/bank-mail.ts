import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { type BankMail, isBankNotificationMail } from "./finance/bank-notifications.js";
import type { Workspace } from "./workspace.js";

export function archiveBankMail(
  ws: Workspace,
  mail: BankMail,
  raw: Buffer,
  id: string,
  verified: boolean,
): void {
  const name = createHash("sha256").update(id).digest("hex");
  ws.writeJson(
    `.kaitu/bank-mail-archive/${name}.json`,
    { ...mail, raw: raw.toString("base64"), verified },
    { internal: true, mode: 0o600 },
  );
}
const notePath = /^inbox\/(?:agents|notes|processed)(?:\/[^/]+)*\/channel-[a-f0-9]{64}\.note\.md$/;

export function quarantineBankContent(ws: Workspace, file: string, bytes: Uint8Array): boolean {
  if (!notePath.test(file)) return false;
  const text = Buffer.from(bytes).toString("utf8");
  const field = (name: string) => new RegExp(`^${name}：([^\\r\\n]*)$`, "m").exec(text)?.[1] ?? "";
  if (
    field("来源") !== "imap" ||
    !isBankNotificationMail({
      sender: field("发件人"),
      subject: field("标题"),
      text: "",
      time: field("时间"),
    })
  )
    return false;
  const name = createHash("sha256").update(file).update(bytes).digest("hex");
  ws.writeText(`.kaitu/bank-mail-archive/${name}.note.md`, bytes, { internal: true, mode: 0o600 });
  return true;
}
export function quarantineBankNotes(ws: Workspace): void {
  if (!ws.exists("inbox")) return;
  function insideWorkspace(target: string): boolean {
    const path = relative(realpathSync(ws.root), realpathSync(target));
    return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
  }

  function walk(directory: string, top = false) {
    const target = ws.resolve(directory);
    if (!lstatSync(target).isDirectory() || (top && !insideWorkspace(target))) return;

    // List directory entries only. Resolve the current boundary before reading a candidate's bytes.
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(file);
      } else if (entry.isFile() && notePath.test(file)) {
        const candidate = ws.resolve(file);
        if (!lstatSync(candidate).isFile() || !insideWorkspace(candidate)) continue;
        if (quarantineBankContent(ws, file, ws.readBytes(file))) rmSync(candidate);
      }
    }
  }

  for (const directory of ["inbox/agents", "inbox/notes", "inbox/processed"])
    if (ws.exists(directory)) walk(directory, true);
}
