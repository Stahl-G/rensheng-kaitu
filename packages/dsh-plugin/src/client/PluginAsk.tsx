import type {
  ISessions,
  SessionReference,
  SessionSnapshot,
} from "@deepseek-ai/dsh-api-session-controller/client";
import type {
  ConversationSnapshot,
  ConversationViewsProps,
  IConversation,
} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type { PropsRenderFactories, PropsRenderSlots, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { useEffect, useRef, useState } from "react";
import { askErrorText } from "./ask-error-text.js";
import type { PortraitDraft } from "./ask-handoff.js";
import { useT } from "./i18n.js";
import type { PluginAskSession } from "./plugin-ask-session.js";

declare module "@deepseek-ai/dsh-api-session-controller/client" {
  interface SessionReferenceSourceMap {
    kaituAsk: unknown;
  }
}
declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "kaitu.ask.chat": { kind: "single"; scope: "session"; owner: Record<string, never> };
  }
}

export interface PluginAskServices {
  sessions: Pick<ISessions, "create" | "retain" | "scope">;
  workspaces: { create(input: { path: string }): Promise<{ workspaceId: string }> };
  conversation: { input: Pick<IConversation["input"], "requestDraftInitialization"> };
  workspacePath: () => Promise<string>;
}

function ChatView(props: ConversationViewsProps) {
  return <>{props.renderSlot("conversation.session", { view: "chat" })}</>;
}

/** 问问页里嵌入的 DSH 对话框，带模型选择和停止生成。 */
export function AskChat({
  useSession,
  useConversation,
  renderFactorySlot,
}: PropsRuntime<"kaitu.ask.chat"> & PropsRenderFactories) {
  const session = useSession((v: SessionSnapshot) => v);
  const conversation = useConversation((v: ConversationSnapshot) => v);
  const active =
    conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running;
  return renderFactorySlot(
    "conversation.content",
    {
      variant: "embedded",
      phase: active ? "active" : "hero",
      hero: !active,
      onWorkspaceSelected: async () => {},
    },
    { slots: { views: ChatView } },
  );
}

/** 插件版的问问：在开图工作区开一个 DSH 会话，就地显示，不跳去 DSH 的对话页。 */
export function PluginAsk({
  services,
  session,
  prompt,
  portraitDraft,
  promptRequest = 0,
  SessionProvider,
  renderSlot,
}: {
  services: PluginAskServices;
  session: PluginAskSession;
  prompt: string;
  portraitDraft?: PortraitDraft;
  promptRequest?: number;
} & PropsRenderSlots<"kaitu.ask.chat">) {
  const t = useT();
  const [pendingPrompts, setPendingPrompts] = useState(session.pendingPrompts);
  const lastRequest = useRef<
    { binding: SessionReference["binding"]; prompt: string; request: number } | undefined
  >(undefined);
  const [reference, setReference] = useState<SessionReference | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = await session.open();
        if (alive) setReference(next);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      alive = false;
    };
  }, [session]);
  useEffect(() => {
    if (!reference || (!prompt && !promptRequest)) return;
    const previous = lastRequest.current;
    if (
      previous?.binding === reference.binding &&
      previous.prompt === prompt &&
      previous.request === promptRequest
    )
      return;
    lastRequest.current = { binding: reference.binding, prompt, request: promptRequest };
    const result = services.conversation.input.requestDraftInitialization(reference.binding, {
      prompt,
      whenDraftExists: "append",
    });
    const current = session.pendingPrompts;
    session.pendingPrompts =
      result === "applied"
        ? current.filter((item) => item !== prompt)
        : current.includes(prompt)
          ? current
          : [...current, prompt];
    setPendingPrompts(session.pendingPrompts);
  }, [reference, prompt, promptRequest, services, session]);
  const handledPortrait = useRef<PortraitDraft | undefined>(undefined);
  useEffect(() => {
    if (!reference || !portraitDraft || handledPortrait.current === portraitDraft) return;
    handledPortrait.current = portraitDraft;
    if (session.workspace !== portraitDraft.root) return;
    const snapshot = reference.binding.session.getSnapshot();
    if (!snapshot.blank || snapshot.running) return;
    services.conversation.input.requestDraftInitialization(reference.binding, {
      prompt: portraitDraft.text,
      whenDraftExists: "keep",
    });
  }, [reference, portraitDraft, services, session]);

  const pendingPrompt = pendingPrompts.join("\n\n");
  if (error) return <p role="alert">{askErrorText(error, t)}</p>;
  if (!reference) return null;
  return (
    <>
      {pendingPrompt && (
        <details open>
          <summary>{t("待加入问问", "Pending context")}</summary>
          <p>{pendingPrompt}</p>
          <button
            type="button"
            onClick={() => {
              const result = services.conversation.input.requestDraftInitialization(reference.binding, {
                prompt: pendingPrompt,
                whenDraftExists: "append",
              });
              if (result === "applied") {
                session.pendingPrompts = session.pendingPrompts.filter(
                  (item) => !pendingPrompts.includes(item),
                );
                setPendingPrompts(session.pendingPrompts);
              }
            }}
          >
            {t("加入草稿", "Add to draft")}
          </button>
        </details>
      )}
      <SessionProvider key={reference.sessionId} session={reference}>
        {renderSlot("kaitu.ask.chat", {})}
      </SessionProvider>
    </>
  );
}
