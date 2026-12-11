import { readdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { KaituError, type Workspace, fileImportSources, parseFrontmatter } from "@kaitu/core";
import type {
  SkillCandidate,
  SkillContext,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderControl,
} from "./dsh.js";

export const skillToolGuide = `在 dsh 中执行开图技能时，所有路径都相对于开图工作区，与会话 cwd 无关。
技能中的 CLI 步骤用下列开图工具完成，无需运行 shell、安装 CLI、注册 MCP 或另开 kaitu ui。
- onboarding status/choose/matter-read/matter-draft/preview/setup-preview/setup-confirm/cancel → kaitu_onboarding（action）；引导内容取 status 的 content；搬记忆的 confirm 仅供用户界面使用。
- status / record schema → kaitu_status；record add → kaitu_add_record；地点经历 → kaitu_add_experience。
- record list / update / delete → kaitu_records；chats search → kaitu_search_chats。
- 读取、列目录、写 Markdown/JSON → kaitu_workspace（read/list/write）；创建模块时一次提交 module.json、STATUS.md 和 schema。
- validate → kaitu_validate；snapshot / agents-md → kaitu_workspace（snapshot/agents-md）；history → kaitu_history；恢复建议 → kaitu_restore；实际恢复由用户在设置 → 版本历史里确认。
- 自然个人事实/偏好/决定及明确纠正 → kaitu_memory_capture，自动保存并回读，不走 onboarding 的 confirm；AI估算/建议必须标来源和不确定性，撤销在个人档案单条进行。
- memory list/search/add/update/rm/import → kaitu_memory；批量 import 只预览；实际导入由用户在搬记忆界面粘贴、核对并确认。
- 学习主题 → kaitu_learning（list/read/start/save）；用 save 追加用户实际表达的理解、疑问与下一步，不把 AI 讲解当作学会。
- 概念卡/自判小测 → kaitu_learning_card；互动模拟 → kaitu_learning_widget。先问后展示，答案不自动回传模型。PPT 仅用户明确要求时用已安装的 openmaic_slide；不默认调用 openmaic_generate。
- task add/list/done/cancel → kaitu_tasks；inbox notes/done/process → kaitu_inbox。
- project list/new/show/link/set/log/sync → kaitu_projects；项目内文件用 project-read/project-write；自定义视图用 project_view_write（slug、view），格式按 project 技能。
- import ${fileImportSources.join("/")} → kaitu_import，只预览；实际导入在设置 → 同步与备份 → 资料 → 导入文件选择对应类型、文件，核对并确认；文件用用户指定的本机绝对路径或工作区内相对路径。
- photo add/list/rm → kaitu_photos；头像用「关于我」的上传入口。
- drive status/enable/disable → kaitu_drive。迁移后工具和技能自动切换到新工作区。
- 每日整理按 ORGANIZER.md 执行，归档交接用 kaitu_workspace archive-handoffs。
- kaitu ui → dsh 侧栏「开图」；不要求用户另开程序。批量导入、规则与目标修改仍须用户确认。
任务读取路径与超时处理沿用短 AGENTS.md 的指引，只加载匹配任务的技能。`;

function boolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined;
  const value = data[key];
  if (typeof value === "boolean") return value;
  if (
    [1, "1", "true", "yes", "on"].includes(
      typeof value === "string" ? value.toLowerCase() : (value as number),
    )
  )
    return true;
  if (
    [0, "0", "false", "no", "off"].includes(
      typeof value === "string" ? value.toLowerCase() : (value as number),
    )
  )
    return false;
  throw new Error(`${key} 必须是布尔值`);
}

/** 固定读开图工作区，不采用 DSH 的会话 cwd。正文每次重新读，目录变化使注册表缓存失效。 */
export class KaituSkillProvider implements SkillProvider {
  readonly name = "kaitu-workspace";

  constructor(private readonly workspace: Workspace) {}

  private load(file: string): SkillDefinition | undefined {
    if (!this.workspace.exists(file)) return undefined;
    const { data, body } = parseFrontmatter(this.workspace.readText(file));
    if (
      typeof data.name !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.name) ||
      typeof data.description !== "string" ||
      !data.description.trim()
    )
      throw new Error("技能需要合法的 name 和 description");
    for (const key of ["disableModelInvocation", "modelInvocable", "userInvocable"]) {
      if (Object.hasOwn(data, key)) throw new Error(`不支持 ${key}，请使用标准 frontmatter 字段`);
    }
    const path = this.workspace.resolve(file);
    return {
      name: data.name,
      description: data.description,
      ...(typeof data.whenToUse === "string" ? { whenToUse: data.whenToUse } : {}),
      invocation: {
        modelInvocable: boolean(data, "disable-model-invocation") !== true,
        userInvocable: boolean(data, "user-invocable") !== false,
      },
      source: "kaitu",
      provider: this.name,
      path,
      resourceBase: { kind: "directory", path: dirname(path) },
      ...(data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
        ? { metadata: data.metadata as Record<string, unknown> }
        : {}),
      content: `${skillToolGuide}\n\n${body.trim()}`,
    };
  }

  async list(options: SkillLookupOptions): Promise<SkillCandidate[]> {
    options.signal?.throwIfAborted();
    if (!this.workspace.exists(".agents/skills")) return [];
    const result: SkillCandidate[] = [];
    for (const entry of readdirSync(this.workspace.resolve(".agents/skills"), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = `.agents/skills/${entry.name}/SKILL.md`;
      try {
        const skill = this.load(file);
        if (skill) {
          const { content: _content, ...summary } = skill;
          result.push({ ...summary, rank: 300, locator: file });
        }
      } catch (error) {
        if (error instanceof KaituError && error.code === "CLOUD_UNAVAILABLE") continue;
        console.warn(`[kaitu] 忽略技能 ${file}：${(error as Error).message}`);
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    options.signal?.throwIfAborted();
    if (!/^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(candidate.locator)) return undefined;
    const skill = this.load(candidate.locator);
    return skill?.name === candidate.name ? skill : undefined;
  }

  watch(control: SkillProviderControl): void {
    const stamp = () => {
      if (!this.workspace.exists(".agents/skills")) return "";
      return readdirSync(this.workspace.resolve(".agents/skills"))
        .sort()
        .map((name) => {
          const file = `.agents/skills/${name}/SKILL.md`;
          if (!this.workspace.exists(file)) return name;
          const stat = statSync(this.workspace.resolve(file));
          return `${name}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
        })
        .join("\n");
    };
    let previous: string | undefined;
    const refresh = (initial = false) => {
      try {
        const next = stamp();
        if (next !== previous) {
          previous = next;
          if (!initial) control.invalidate();
        }
      } catch (error) {
        console.warn(`[kaitu] 刷新技能目录失败：${(error as Error).message}`);
      }
    };
    refresh(true);
    const timer = setInterval(refresh, 1000);
    timer.unref();
    control.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  }
}

export function registerSkills(ctx: SkillContext, workspace: () => Workspace | undefined): () => void {
  const controls = new Set<SkillProviderControl>();
  ctx.skills.registerProvider((control) => {
    controls.add(control);
    control.signal.addEventListener("abort", () => controls.delete(control), { once: true });
    let provider: KaituSkillProvider | undefined;
    function current() {
      const ws = workspace();
      if (!provider && ws && !control.signal.aborted) {
        provider = new KaituSkillProvider(ws);
        provider.watch(control);
      }
      return provider;
    }
    return {
      name: "kaitu-workspace",
      list: async (options) => current()?.list(options) ?? [],
      get: async (candidate, options) => current()?.get(candidate, options),
    };
  });
  return () => {
    for (const control of controls) control.invalidate();
  };
}
