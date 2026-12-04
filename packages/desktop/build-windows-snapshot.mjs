import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Build beside the fixed preflight (never compile or download code on the user's machine).
if (process.platform === "win32") {
  const source = fileURLToPath(new URL("./native/process-snapshot.cs", import.meta.url));
  execFileSync(
    join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    [
      "/nologo",
      "/optimize+",
      "/platform:x64",
      "/target:exe",
      `/out:${source.replace(/\.cs$/, ".exe")}`,
      source,
    ],
    { stdio: "inherit" },
  );
}
