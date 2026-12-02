import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { LearningPage, emptyLearningDraft, learningPrompt } from "../src/client/LearningPage.js";
import { NotesPage } from "../src/client/LibraryPage.js";
import { LocaleContext } from "../src/client/i18n.js";
import type { LibraryData } from "../src/types.js";

test("switching documents retains the list, ignores an old read, and retries the selected document", async () => {
  let first!: (value: string) => void;
  const load = vi.fn(
    (file: string): Promise<string> =>
      file === "notes/first.md"
        ? new Promise((resolve) => {
            first = resolve;
          })
        : Promise.reject(new Error("Read failed")),
  );
  const prompt = vi.fn();
  const context = vi.fn();
  const data: LibraryData = {
    inbox: [],
    sections: [],
    notes: [
      { file: "notes/first.md", title: "First", kind: "笔记", status: null },
      { file: "decisions/second.md", title: "Second", kind: "决定", status: null },
    ],
  };
  const props = {
    data,
    initialFile: "notes/first.md",
    loadLibraryDocument: load,
    loadMediaImage: vi.fn(),
    loadLearning: vi.fn(),
    startLearning: vi.fn(),
    saveLearning: vi.fn(),
    topic: "",
    onTopic: vi.fn(),
    onSourceConsumed: vi.fn(),
    onPrompt: prompt,
    onAskContext: context,
    onSaved: vi.fn(),
    draft: emptyLearningDraft,
    onDraft: vi.fn(),
  };
  let app!: ReturnType<typeof create>;
  const button = (text: string) =>
    app.root
      .findAllByType("button")
      .find(
        (node) =>
          node.findAllByType("strong").some((strong) => strong.children.includes(text)) ||
          node.children.includes(text),
      );
  try {
    await act(async () => {
      app = create(createElement(NotesPage, props));
    });
    await act(async () => button("Second")?.props.onClick());
    await act(async () => first("Old source must not replace Second"));
    expect(JSON.stringify(app.toJSON())).not.toContain("Old source must not replace Second");
    expect(JSON.stringify(app.toJSON())).toContain("Read failed");
    expect(button("First")).toBeDefined();
    expect(button("Second")).toBeDefined();
    load.mockImplementation(async () => "Second document original");
    await act(async () => button("重试")?.props.onClick());
    expect(load.mock.calls.at(-1)).toEqual(["decisions/second.md"]);
    expect(JSON.stringify(app.toJSON())).toContain("Second document original");
    await act(async () => button("问问")?.props.onClick());
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining("decisions/second.md"));
    expect(context.mock.calls.at(-1)?.[0]).toEqual({
      title: "Second",
      prompt: prompt.mock.calls.at(-1)?.[0],
    });
    await act(async () => button("笔记")?.props.onClick());
    expect(button("Second")).toBeUndefined();
    expect(JSON.stringify(app.toJSON())).toContain("Second document original");
  } finally {
    await act(async () => app?.unmount());
    expect(context).toHaveBeenLastCalledWith(null);
  }
});

test("news summaries use the interface language and keep their stored identity and quoted text", async () => {
  const marker = "已有资讯摘要（非原文）：";
  const summary = `A quote follows.\n\n${marker}\nQuoted words.`;
  const source = { title: "Example", url: "https://example.org/news", summary };
  const raw = `# Example\n\n来源：${source.url}\n\n保存于 2026-10-01T12:00:00Z\n\n${marker}\n${summary}\n`;
  const topic = {
    topic: "example",
    title: source.title,
    sources: [{ file: "sources/example.md", title: source.title, text: raw }],
    notes: "",
    next: [],
  };
  const props = {
    source,
    data: null,
    topic: "",
    draft: emptyLearningDraft,
    startLearning: vi.fn().mockResolvedValue(topic),
    loadLearning: vi.fn(),
    saveLearning: vi.fn(),
    onDraft: vi.fn(),
    onPrompt: vi.fn(),
    onSaved: vi.fn(),
    onTopic: vi.fn(),
    onSourceConsumed: vi.fn(),
  };
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(
        createElement(LocaleContext.Provider, { value: "en" }, createElement(LearningPage, props)),
      );
    });
    const material = app.root.findByType("textarea");
    expect(material.parent?.children[0]).toBe("News summary");
    expect(material.props.value).toBe(summary);
    await act(async () => material.props.onChange({ target: { value: "My own words." } }));
    expect(material.parent?.children[0]).toBe("Existing summary or pasted material (optional)");
    await act(async () => material.props.onChange({ target: { value: summary } }));
    await act(async () => app.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    expect(props.startLearning).toHaveBeenCalledWith({
      title: source.title,
      source: { title: source.title, url: source.url, text: `${marker}\n${summary}` },
    });
    const paragraphs = app.root.findAllByType("p").map((p) => p.children.join("").trimEnd());
    expect(paragraphs).toContain("News summary:\nA quote follows.");
    expect(paragraphs).toContain(`${marker}\nQuoted words.`);
    expect(learningPrompt(topic)).toContain(`资讯摘要：\n${summary}`);
  } finally {
    await act(async () => app?.unmount());
  }
});
