import {
  KaituError,
  type Locale,
  type OnboardingMatter,
  type Workspace,
  type WorkspaceWrite,
  draftOnboardingMatter,
  matterPrompt,
  parseMatterAnswer,
  pick,
  readOnboardingMatter,
  recordOnboardingAiConnection,
  redact,
} from "@kaitu/core";
import type { AskService } from "./ask.js";

export async function organizeOnboardingMatter(
  ws: Workspace,
  source: string,
  ask?: AskService,
  locale: Locale = "zh-CN",
  write: WorkspaceWrite = (operation) => operation(),
  warmupId?: string,
): Promise<OnboardingMatter> {
  const matter = await write(async () => readOnboardingMatter(ws, source));
  if (!ask) return matter;
  const settings = await ask.settings();
  if (!settings.configured) return matter;
  // The managed model only needs this submission. Do not inject workspace instructions or grant tools.
  // A local Agent is explicitly connected as a full Agent and keeps its existing permission flow.
  const textOnly = !settings.fullOnly;
  const service = ask.background(undefined, { textOnly, warmupId });
  let stop = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The background lease blocks changes while preparing/sending the first turn.
    const selected = await service.settings();
    if (!selected.configured || Boolean(selected.fullOnly) !== Boolean(settings.fullOnly)) {
      throw new KaituError(
        pick(
          locale,
          "AI 连接已变化，原文已保存，请重试",
          "The AI connection changed. Your text is saved; try again",
        ),
        "AI_CONNECTION",
      );
    }
    await write(async () => recordOnboardingAiConnection(ws, "问问"));
    const thread = await service.create();
    const response = new Promise<string>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new KaituError("AI 整理超时，原文已保存，可以手工填写或重试", "AI_TIMEOUT")),
        90000,
      );
      stop = service.subscribe(thread.id, (event) => {
        if (event.type === "approval/asked")
          return reject(
            new KaituError(
              pick(
                locale,
                "本机 Agent 需要你批准一次操作，原文已保存，请在问问继续整理",
                "Your local Agent needs approval for an operation. Your text is saved; continue organizing in Ask",
              ),
              "AI_APPROVAL_REQUIRED",
            ),
          );
        if (event.type !== "session.status" || event.data.status !== "idle") return;
        if (event.data.error) return reject(new KaituError(String(event.data.error), "AI_CONNECTION"));
        const messages = service.events(thread.id).filter((item) => item.type === "assistant/message");
        const message = messages.at(-1)?.data.message as
          | { content?: { type: string; text?: string }[] }
          | undefined;
        const text = message?.content
          ?.filter((item) => item.type === "text")
          .map((item) => item.text ?? "")
          .join("\n");
        if (text) resolve(text);
        else reject(new Error("AI 未返回整理草稿，原文已保存，可以手工填写"));
      });
    });
    const original = textOnly ? redact(matter.text, locale) : matter.text;
    const sending = service.send(thread.id, matterPrompt(original, locale, "json"));
    void sending.catch(() => {});
    const text = await Promise.race([response, sending.then(() => response)]);
    let input: ReturnType<typeof parseMatterAnswer>;
    try {
      input = parseMatterAnswer(text, locale);
    } catch {
      throw new Error(
        pick(
          locale,
          "AI 返回的草稿格式无法读取，原文已保存，可以手工填写或重试",
          "Couldn't read the AI's draft. Your text is saved; fill it in yourself or try again",
        ),
      );
    }
    return await write(() => draftOnboardingMatter(ws, source, input));
  } finally {
    stop();
    clearTimeout(timer);
    await service.close();
  }
}
