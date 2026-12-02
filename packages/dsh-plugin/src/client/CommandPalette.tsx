import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./CommandPalette.module.css";
import { useT } from "./i18n.js";
export interface KaituCommand {
  id: string;
  label: string;
  detail?: string;
  shortcut?: string;
  icon?: string;
  run: () => void;
}
export interface CommandLoadResult {
  items: KaituCommand[];
  failedSources: string[];
}
export function CommandPalette({
  actions,
  load,
  close,
}: { actions: KaituCommand[]; load: () => Promise<CommandLoadResult>; close: () => void }) {
  const t = useT();
  const searchLabel = t("搜索操作和资料", "Search actions and records");
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<KaituCommand[]>([]);
  const [loading, setLoading] = useState(true);
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const request = useRef(0);
  const pending = useRef(false);
  const live = useRef(false);
  const refresh = useCallback(() => {
    if (!live.current || pending.current) return;
    pending.current = true;
    const current = ++request.current;
    const load = loadRef.current;
    setLoading(true);
    input.current?.focus();
    void Promise.resolve()
      .then(load)
      .then((result) => {
        if (!live.current || current !== request.current) return;
        setItems(result.items);
        setFailedSources(result.failedSources);
        setFailed(false);
      })
      .catch(() => {
        if (live.current && current === request.current) setFailed(true);
      })
      .finally(() => {
        if (!live.current || current !== request.current) return;
        pending.current = false;
        setLoading(false);
      });
  }, []);
  const dismiss = () => {
    live.current = false;
    request.current++;
    close();
  };
  useLayoutEffect(() => {
    const origin = document.activeElement as HTMLElement | null;
    dialog.current?.showModal?.();
    input.current?.focus();
    live.current = true;
    return () => {
      live.current = false;
      pending.current = false;
      request.current++;
      if (origin?.isConnected) origin.focus();
    };
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const needle = query.trim().toLocaleLowerCase();
  const results = useMemo(() => {
    const matches: KaituCommand[] = [];
    for (const source of [actions, items]) {
      for (const item of source) {
        if (!needle || `${item.label} ${item.detail ?? ""}`.toLocaleLowerCase().includes(needle)) {
          matches.push(item);
          if (matches.length === 60) return matches;
        }
      }
    }
    return matches;
  }, [actions, items, needle]);
  const active = Math.min(selected, Math.max(0, results.length - 1));
  useLayoutEffect(() => {
    const option = activeOption.current;
    const list = option?.parentElement;
    if (!results[active] || !option || !list) return;
    const bounds = option.getBoundingClientRect();
    const top = list.getBoundingClientRect().top + list.clientTop;
    const bottom = top + list.clientHeight;
    if (bounds.top < top) list.scrollTop -= top - bounds.top;
    else if (bounds.bottom > bottom) list.scrollTop += bounds.bottom - bottom;
  }, [active, results]);
  const incomplete = failed || failedSources.length > 0;
  const activate = (item: KaituCommand) => {
    dismiss();
    item.run();
  };
  return (
    <dialog
      ref={dialog}
      className={styles.palette}
      aria-label={searchLabel}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) dismiss();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
          const key = event.key.toLowerCase();
          const action = actions.find(
            (item) =>
              item.id === (key === "n" ? "capture" : key === "j" ? "ask" : key === "enter" ? "complete" : ""),
          );
          if (action) {
            event.preventDefault();
            activate(action);
            return;
          }
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setSelected(
            (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % Math.max(1, results.length),
          );
        }
        if (
          event.key === "Enter" &&
          !(event.target as HTMLElement | null)?.closest?.("button") &&
          results[active]
        ) {
          event.preventDefault();
          activate(results[active]);
        }
      }}
    >
      <div className={styles.search}>
        <span aria-hidden="true">⌕</span>
        <input
          ref={input}
          aria-label={searchLabel}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-results`}
          aria-activedescendant={results[active] ? `${id}-${active}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          placeholder={searchLabel}
        />
        <button type="button" onClick={dismiss} aria-label={t("关闭", "Close")}>
          Esc
        </button>
      </div>
      {(loading || incomplete) && (
        <div className={styles.status} role={incomplete ? "alert" : "status"}>
          <span>
            {failed
              ? t("资料读取失败", "Could not load records")
              : failedSources.length
                ? `${t("读取失败：", "Couldn’t load: ")}${failedSources.join(t("、", ", "))}`
                : t("正在读取资料…", "Loading records…")}
          </span>
          {incomplete && (
            <button type="button" onClick={refresh} disabled={loading}>
              {loading ? t("重试中…", "Retrying…") : t("重试", "Retry")}
            </button>
          )}
        </div>
      )}
      <div
        tabIndex={-1}
        className={styles.results}
        id={`${id}-results`}
        // biome-ignore lint/a11y/useSemanticElements: Rich action combobox uses virtual focus.
        role="listbox"
        aria-label={t("动作与资料", "Actions and records")}
        aria-busy={loading}
      >
        {results.map((item, index) => (
          <button
            key={item.id}
            ref={index === active ? activeOption : null}
            id={`${id}-${index}`}
            type="button"
            // biome-ignore lint/a11y/useSemanticElements: Native command buttons inside virtual-focus listbox.
            role="option"
            aria-selected={index === active}
            onMouseMove={() => setSelected(index)}
            onClick={() => activate(item)}
          >
            <span className={styles.icon} aria-hidden="true">
              {item.icon ?? "↗"}
            </span>
            <span>{item.label}</span>
            <small>{item.shortcut ?? item.detail}</small>
          </button>
        ))}
        {!results.length && !loading && !incomplete && <p>{t("没有匹配项", "No matches")}</p>}
      </div>
    </dialog>
  );
}
