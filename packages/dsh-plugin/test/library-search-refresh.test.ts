import type { NoteSearchResult } from "@kaitu/core";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { LibraryPage } from "../src/client/LibraryPage.js";
import type { LibraryData, OverviewData } from "../src/types.js";

test("typing waits once while refreshed notes supersede older results in the same workspace", async () => {
  vi.useFakeTimers();
  const requests: ((notes: NoteSearchResult[]) => void)[] = [];
  const searchLibraryNotes = vi.fn(
    (_query: string) => new Promise<NoteSearchResult[]>((resolve) => requests.push(resolve)),
  );
  const callbacks = {
    onQuery: vi.fn(),
    open: vi.fn(),
    onOpenOriginal: vi.fn(),
    onOpenNote: vi.fn(),
    onOpenGoal: vi.fn(),
  };
  const overview = { plans: { goals: [] }, sync: {}, versions: [] } as unknown as OverviewData;
  const data = { inbox: [], sections: [], notes: [] } as LibraryData;
  const render = (query: string, snapshot: LibraryData, key = "first") =>
    createElement(LibraryPage, {
      ...callbacks,
      key,
      query,
      data: snapshot,
      overview,
      searchLibraryNotes,
    });
  const note = (title: string): NoteSearchResult => ({
    file: "note.md",
    kind: "笔记",
    title,
    snippet: title,
  });
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(render("a", data));
    });
    await act(async () => vi.advanceTimersByTime(60));
    await act(async () => app.update(render("ab", data)));
    await act(async () => vi.advanceTimersByTime(70));
    await act(async () => app.update(render("ab", { ...data })));
    await act(async () => vi.advanceTimersByTime(29));
    expect(searchLibraryNotes).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(searchLibraryNotes.mock.calls).toEqual([["ab"]]);

    await act(async () => app.update(render("ab", { ...data })));
    await act(async () => vi.advanceTimersByTime(1));
    expect(searchLibraryNotes.mock.calls).toEqual([["ab"], ["ab"]]);
    await act(async () => requests[1]?.([note("updated document")]));
    await act(async () => requests[0]?.([note("stale document")]));
    expect(JSON.stringify(app.toJSON())).toContain("updated document");
    expect(JSON.stringify(app.toJSON())).not.toContain("stale document");

    await act(async () => app.update(render("ab", { ...data })));
    await act(async () => vi.advanceTimersByTime(1));
    await act(async () => app.update(render("ab", data, "second")));
    await act(async () => requests[2]?.([note("other workspace")]));
    expect(JSON.stringify(app.toJSON())).not.toContain("other workspace");
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => requests[3]?.([note("new workspace")]));
    expect(JSON.stringify(app.toJSON())).toContain("new workspace");
  } finally {
    await act(async () => app?.unmount());
    vi.useRealTimers();
  }
});
