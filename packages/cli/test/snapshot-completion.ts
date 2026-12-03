import { EventEmitter, on } from "node:events";
import * as core from "@kaitu/core";
import { vi } from "vitest";

// Subscribe before starting the host so a fast first commit is buffered as well.
export function observeSnapshots(ws: core.Workspace, signal: AbortSignal) {
  const events = new EventEmitter();
  const commits = on(events, "commit", { signal });
  const snapshotNow = core.snapshotNow;
  const spy = vi.spyOn(core, "snapshotNow").mockImplementation(async (...args) => {
    const oid = await snapshotNow(...args);
    if (args[0] === ws && oid) events.emit("commit", oid);
    return oid;
  });
  return {
    async next(): Promise<string> {
      const { value, done } = await commits.next();
      if (done) throw new Error("Snapshot observation ended");
      return value[0] as string;
    },
    async close() {
      spy.mockRestore();
      await commits.return?.();
    },
  };
}
