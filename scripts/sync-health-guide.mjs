import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync(
  new URL("../integrations/google-apps-script/health-inbox.gs", import.meta.url),
  "utf8",
);
const guidePath = new URL("../docs/guides/apple-health.html", import.meta.url);
const guide = readFileSync(guidePath, "utf8");
const marker = /<!-- gs:start -->[\s\S]*?<!-- gs:end -->/;
if (!marker.test(guide)) throw new Error("安装页缺少 gs:start / gs:end 标记");
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text) => text.replace(/[&<>"']/g, (character) => entities[character]);
const names = source.match(/^var WORKSPACE_NAMES = (.+);$/m);
if (!names) throw new Error("健康收件箱脚本缺少 WORKSPACE_NAMES");
const folderNames = JSON.parse(names[1]).map(escapeHtml).join(" 或 ");
const hint = /<p class="hint">[^<]*<\/p>(?=\s*<\/header>)/;
if (!hint.test(guide)) throw new Error("安装页缺少工作区文件夹名提示");
const confirmation = `<p class="hint">在电脑开图的「设置 → 存放位置」确认当前工作区是「我的云端硬盘」的直属文件夹，名为 ${folderNames}，根目录内有 AGENT-README.md。</p>`;
const updatedGuide = guide.replace(hint, () => confirmation);
const escaped = escapeHtml(source);
const embedded = `<textarea id="gs-code" readonly spellcheck="false" aria-label="健康收件箱完整代码">${escaped}</textarea>`;
writeFileSync(
  guidePath,
  updatedGuide.replace(marker, () => `<!-- gs:start -->\n${embedded}\n<!-- gs:end -->`),
);
