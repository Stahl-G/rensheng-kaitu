import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const keepTemporaryDirectories = process.env.KAITU_KEEP_TEST_TEMP === "1";
const home = mkdtempSync(join(tmpdir(), "kaitu-test-home-"));
process.env.HOME = home;
process.env.DSH_HOME = join(home, ".dsh");

if (process.platform === "win32") {
  process.env.USERPROFILE = home;
  process.env.APPDATA = join(home, "roaming");
}
for (const key of ["KAITU_DIR", "KAITU_INSTALLED_DSH_HOME", "KAITU_HOST_RESOURCES"]) delete process.env[key];
process.env.KAITU_APP_HOME = join(home, "app");
process.env.XDG_CACHE_HOME = join(home, "cache");
process.env.XDG_STATE_HOME = join(home, "state");
process.env.LOCALAPPDATA = join(home, "local");
process.env.KAITU_LOCAL_STATE_DIR = join(home, "kaitu-state");
afterAll(() => {
  if (keepTemporaryDirectories) console.warn("Preserved test home:", home);
  else rmSync(home, { recursive: true, force: true });
});
