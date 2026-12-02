import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useState } from "react";
import css from "./ExploreNavigation.module.css";
import { defaultExploreEntries, exploreModules, moduleIcon } from "./explore-modules.js";
import { useT } from "./i18n.js";

export interface ExploreEntry {
  id: string;
  title: readonly [string, string];
  icon: string;
}

function Entry({
  entry,
  current,
  busy,
  open,
  hide,
  summary,
}: {
  entry: ExploreEntry;
  current: string;
  busy: boolean;
  open: () => void;
  hide: () => void;
  summary: string | undefined;
}) {
  const t = useT();
  const title = t(entry.title[0], entry.title[1]);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: entry.id,
      attributes: { roleDescription: t("可排序模块", "sortable module") },
      disabled: busy,
      transition: { duration: 200, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    });
  return (
    <div
      ref={setNodeRef}
      className={css.exploreEntry}
      data-dragging={isDragging}
      data-current={current === entry.id}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: isDragging ? "none" : transition,
      }}
    >
      <button type="button" className={css.exploreOpen} aria-pressed={current === entry.id} onClick={open}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={moduleIcon(entry)} />
        </svg>
        <span>
          <strong>{title}</strong>
          {summary && <small>{summary}</small>}
        </span>
      </button>
      <div className={css.exploreEntryActions}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          disabled={busy}
          className={css.exploreDrag}
          aria-label={t(`拖动排序：${title}`, `Reorder ${title}`)}
        >
          ⠿
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={hide}
          aria-label={t(`隐藏入口：${title}`, `Hide ${title} entry`)}
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function ExploreModulesPage({
  entries,
  current,
  open,
  save,
  modules = exploreModules,
  summaries = {},
}: {
  entries: string[] | null;
  current: string;
  open: (id: string) => void;
  save: (entries: string[]) => Promise<unknown>;
  modules?: readonly ExploreEntry[];
  summaries?: Record<string, string>;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const available = new Map(modules.map((entry) => [entry.id as string, entry]));
  const visible = (entries ?? []).flatMap((id) => available.get(id) ?? []);
  const entryTitle = (id: string | number) => {
    const entry = available.get(String(id));
    return entry ? t(entry.title[0], entry.title[1]) : String(id);
  };
  const position = (id: string | number) => visible.findIndex((entry) => entry.id === id) + 1;
  const hidden = entries ? modules.filter((entry) => !entries.includes(entry.id)) : [];
  const defaultOrder = [
    ...defaultExploreEntries,
    ...modules.filter(({ id }) => id.startsWith("plugin:")).map(({ id }) => id),
  ];
  const isDefault =
    entries?.length === defaultOrder.length && entries.every((id, index) => id === defaultOrder[index]);
  const change = async (next: string[]) => {
    setBusy(true);
    setSaveFailed(false);
    try {
      await save(next);
    } catch {
      setSaveFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className={css.exploreNavigation}
      aria-busy={busy || entries === null}
      aria-label={t("全部模块", "All modules")}
    >
      <h1>{t("全部模块", "All modules")}</h1>
      {entries === null && <output>{t("正在读取模块…", "Loading modules…")}</output>}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) =>
              t(`正在移动${entryTitle(active.id)}`, `Moving ${entryTitle(active.id)}`),
            onDragOver: ({ active, over }) =>
              over
                ? t(
                    `${entryTitle(active.id)}，第 ${position(over.id)} 位`,
                    `${entryTitle(active.id)}, position ${position(over.id)}`,
                  )
                : t("已移出模块列表", "Outside the module list"),
            onDragEnd: ({ active, over }) =>
              over
                ? t(
                    `已放下${entryTitle(active.id)}，第 ${position(over.id)} 位`,
                    `Dropped ${entryTitle(active.id)} at position ${position(over.id)}`,
                  )
                : t("顺序未变", "Order unchanged"),
            onDragCancel: ({ active }) =>
              t(`已取消移动${entryTitle(active.id)}`, `Cancelled moving ${entryTitle(active.id)}`),
          },
          screenReaderInstructions: {
            draggable: t(
              "按空格开始移动，方向键调整位置，空格放下，Esc 取消。",
              "Press Space to pick up, arrow keys to move, Space to drop, or Escape to cancel.",
            ),
          },
        }}
        onDragEnd={({ active, over }) => {
          if (entries && over && active.id !== over.id)
            void change(
              arrayMove(entries, entries.indexOf(String(active.id)), entries.indexOf(String(over.id))),
            );
        }}
      >
        <SortableContext items={visible.map((entry) => entry.id)} strategy={rectSortingStrategy}>
          <nav className={css.exploreEntries} aria-label={t("开图里的内容", "Explore sections")}>
            {visible.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                summary={summaries[entry.id]}
                current={current}
                busy={busy}
                open={() => open(entry.id)}
                hide={() => void change((entries ?? []).filter((id) => id !== entry.id))}
              />
            ))}
          </nav>
        </SortableContext>
      </DndContext>
      {entries && !isDefault && (
        <div className={css.exploreManage}>
          <button type="button" disabled={entries === null || busy} onClick={() => void change(defaultOrder)}>
            {t("恢复默认布局", "Restore default layout")}
          </button>
        </div>
      )}
      {hidden.length > 0 && (
        <section className={css.explorePicker} aria-label={t("添加模块", "Add modules")}>
          <h2>{t("添加模块", "Add modules")}</h2>
          {hidden.map((entry) => (
            <button
              key={entry.id}
              type="button"
              disabled={busy || entries === null}
              onClick={() => void change([...(entries ?? []), entry.id])}
            >
              {t("添加", "Add")} {t(entry.title[0], entry.title[1])}
            </button>
          ))}
        </section>
      )}
      {saveFailed && <p role="alert">{t("布局未保存。请重试。", "Layout could not be saved. Try again.")}</p>}
    </section>
  );
}

export function ExploreNavigation({
  entries,
  current,
  open,
  modules = exploreModules,
}: {
  entries: string[] | null;
  current: string;
  open: (id: string) => void;
  modules?: readonly ExploreEntry[];
}) {
  const t = useT();
  return (
    <nav className={css.tabs} aria-label={t("开图的模块", "Explore modules")} aria-busy={entries === null}>
      {(entries ?? [])
        .flatMap((id) => modules.find((entry) => entry.id === id) ?? [])
        .map((entry) => (
          <button
            type="button"
            key={entry.id}
            aria-current={current === entry.id ? "page" : undefined}
            onClick={() => open(entry.id)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={moduleIcon(entry)} />
            </svg>
            {t(entry.title[0], entry.title[1])}
          </button>
        ))}
      <button
        type="button"
        aria-current={current === "modules" ? "page" : undefined}
        onClick={() => open("modules")}
        disabled={entries === null}
      >
        <span aria-hidden="true">＋</span>
        {t("全部模块", "All modules")}
      </button>
    </nav>
  );
}
