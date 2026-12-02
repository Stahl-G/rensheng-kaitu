import { KaituError, type listProjects, type projectGithub, type syncProject } from "@kaitu/core";

/** Only these messages may cross the MCP boundary. Exception details are local diagnostics. */
export function mcpErrorText(code: unknown): string {
  switch (code) {
    case "OUT_OF_SCOPE":
      return "此连接无权访问该资料。 This connection cannot access that item.";
    case "NOT_FOUND":
    case "ENOENT":
      return "找不到该项。请刷新后重试。 Item not found. Refresh and try again.";
    case "CONFLICT":
      return "该项已更改。请刷新并核对后重试。 The item has changed. Refresh and review it before retrying.";
    case "READ_ONLY":
    case "EACCES":
    case "EPERM":
      return "无法访问工作区文件。请检查文件夹权限。 Cannot access the workspace file. Check folder permissions.";
    case "TOO_LARGE":
      return "内容过大。请减小后重试。 The content is too large. Reduce its size and try again.";
    case "BAD_ARGS":
    case "INVALID_RECORD":
    case "INVALID_MEMORY":
    case "BAD_REFERENCE":
      return "输入无效。请核对字段后重试。 Invalid input. Check the fields and try again.";
    case "USER_DECISION":
      return "请在开图中确认此操作。 Confirm this action in Kaitu.";
    case "FORM_UNAVAILABLE":
      return "此客户端无法显示确认表单。请在开图搬记忆入口预览并确认。 This client cannot show a confirmation form. Preview and confirm in Kaitu’s memory import.";
    case "MEMORY_IMPORT_REQUIRED":
      return "请在开图搬记忆入口为目标、项目或方向选择去处。 Use Kaitu’s memory import to choose where goals, projects and directions belong.";
    case "GITHUB_SYNC":
      return "GitHub 同步未完成。请检查连接后重试。 GitHub sync could not finish. Check the connection and try again.";
    case "PROJECT_SYNC":
      return "项目未完全同步。请检查项目的链接设置。 Project sync was incomplete. Check the project’s linked sources.";
    case "MEMORY_MAINTENANCE":
      return "记忆文件已保存。请在开图中检查索引和版本。 Memory saved. Check the index and version history in Kaitu.";
    case "VERSION_SAVE_FAILED":
      return "记忆文件已保存，版本保存失败。请检查文件夹权限，再到开图历史中重试。 Memory files were saved, but the version was not. Check folder permissions and retry in Kaitu’s history.";
    default:
      return "操作未完成。请检查工作区状态后重试。 The operation could not be completed. Check the workspace and try again.";
  }
}

export function exceptionCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

// Kaitu writes these from the client's own input and names the field or item to fix.
const inputErrors = new Set([
  "BAD_ARGS",
  "BAD_REFERENCE",
  "CONFLICT",
  "INVALID_DOCUMENT",
  "INVALID_MEMORY",
  "INVALID_RECORD",
]);

export function mcpErrorMessage(error: unknown): string {
  return error instanceof KaituError && inputErrors.has(error.code)
    ? error.message
    : mcpErrorText(exceptionCode(error));
}

function githubProblemText(problem: unknown) {
  switch (problem) {
    case "gone_or_forbidden":
      return "无法访问 GitHub 仓库。请检查项目连接。 Cannot access the GitHub repository. Check the project connection.";
    case "rate_limited":
      return "GitHub 请求已达上限。请稍后同步。 GitHub’s rate limit was reached. Sync again later.";
    case "network":
      return mcpErrorText("GITHUB_SYNC");
    case "archived":
      return "GitHub 仓库已归档。 The GitHub repository is archived.";
    case "renamed":
      return "GitHub 仓库已更名。 The GitHub repository has been renamed.";
    default:
      return undefined;
  }
}

export function mcpGithubStatus(status: ReturnType<typeof projectGithub>) {
  return status?.error
    ? { ...status, error: githubProblemText(status.problem) ?? mcpErrorText("GITHUB_SYNC") }
    : status;
}

export function mcpProjects(projects: ReturnType<typeof listProjects>) {
  return projects.map((project) =>
    project.github?.error ? { ...project, github: mcpGithubStatus(project.github) } : project,
  );
}

export function mcpSyncResult(result: Awaited<ReturnType<typeof syncProject>>) {
  if (!result.issues.length) return result;
  // Linked sources can live outside the workspace. Their settings are in the project status file.
  return {
    ...result,
    issues: result.issues.map((issue) => ({
      path: `projects/${result.slug}/STATUS.md`,
      message: githubProblemText(issue.message) ?? mcpErrorText("PROJECT_SYNC"),
    })),
  };
}
