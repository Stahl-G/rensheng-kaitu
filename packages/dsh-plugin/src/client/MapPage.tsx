import {
  experienceInterval,
  experienceLayer,
  experienceOverlaps,
  experienceYears,
} from "@kaitu/core/experience-time";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Experience, ExperienceChanges, LifeMapData } from "../types.js";
import { ExperienceEditor } from "./ExperienceEditor.js";
import { type ExperienceImportControlProps, ExperienceImportControls } from "./ExperienceImportControls.js";
import { HometownEditor } from "./HometownEditor.js";
import css from "./MapPage.module.css";
import { PaperMap } from "./PaperMap.js";
import { ReadWarnings } from "./ReadWarnings.js";
import { SourceEvidence } from "./SourceEvidence.js";
import { footprintAnchor, footprintData } from "./footprint-state.js";
import { type Locale, useLocale, useT } from "./i18n.js";
import { cityKey } from "./life-map-visuals.js";

export interface MapPageProps extends ExperienceImportControlProps {
  initialCity?: string;
  initialCityRequest?: number;
  mapOptions?: { offline: boolean; workerUrl: string };
  subscribe?: (refresh: () => void) => () => void;
  loadExperienceSource: (id: string) => Promise<import("../types.js").ExperienceSource>;
  loadLifeMap: () => Promise<LifeMapData>;
  hometownCities: (name: string) => Promise<import("../types.js").City[]>;
  saveHometown: (name: string, id: number) => Promise<unknown>;
  resolveExperience: (id: string, geonameid: number) => Promise<unknown>;
  editExperience: (id: string, changes: ExperienceChanges, revision: number) => Promise<void>;
  hideExperience: (id: string, revision: number) => Promise<number>;
  unhideExperience: (id: string, revision: number) => Promise<void>;
  onPrompt: (text: string) => void;
}
type Layer = LifeMapData["features"][number]["properties"]["layer"];
type CityGroup = {
  id: string;
  place: Experience["place"];
  experiences: Experience[];
  layers: Layer[];
  home?: boolean;
};
const layers: { id: Layer; name: string }[] = [
  { id: "been", name: "走过的地方" },
  { id: "now", name: "现在的生活" },
  { id: "planned", name: "计划与机会" },
];
const eventTypes = {
  lived: "住过",
  worked: "工作",
  studied: "读书",
  travel: "旅行",
  visit: "到访",
  other: "其他",
};
const statuses = {
  observed: "已记录",
  user_reported: "你说的",
  inferred: "AI 推测",
  planned: "计划",
  suggested: "建议",
};
const homePrompt =
  "请用 build-life-map 技能，从我的档案、记忆和对话识别家乡，列出原文依据，必要时向我核对。确认后在 me/profile.md 基本情况中维护一条家乡：城市名，保留其他内容。没有依据不要猜，不把籍贯、出生地或当前居住地直接当家乡。";
const prompt = `${homePrompt}然后整理去过和住过的城市；间接推断和计划保持待核对，不补造日期。`;
const promptEn =
  "Use the build-life-map skill to identify my hometown from my profile, memories and conversations. Show source evidence and ask me when needed. After confirmation, update only the hometown entry in me/profile.md. Do not assume birthplace, ancestry or current residence is my hometown. Then organize cities I have visited or lived in; keep inference and plans pending review and do not invent dates.";
const MAP_EN: Record<string, string> = {
  走过的地方: "Past places",
  现在的生活: "Life now",
  计划与机会: "Plans and possibilities",
  住过: "Lived",
  工作: "Worked",
  读书: "Studied",
  旅行: "Travel",
  到访: "Visited",
  其他: "Other",
  已记录: "Recorded",
  你说的: "Shared by you",
  "AI 推测": "AI inference",
  计划: "Planned",
  建议: "Suggested",
  暂无记录: "No records yet",
  修正经历: "Correct place",
  隐藏: "Hide",
  "隐藏这段经历？之后可撤销，旧来源同步不会重新添加。":
    "Hide this place? You can undo this later. Syncing the original source will keep it hidden.",
  "隐藏中…": "Hiding…",
  确认隐藏: "Confirm hide",
  保留: "Keep",
  请开图协助核对: "Review with Kaitu",
  修正已保存: "Correction saved",
  经历已隐藏: "Place hidden",
  隐藏已撤销: "Place restored",
  家乡: "Hometown",
  关闭: "Close",
  从记忆生成: "Build from memories",
  重新读取: "Reload",
  撤销隐藏: "Undo hide",
  恢复这段经历: "Restore place",
  "正在读取经历…": "Loading places…",
  地图工具: "Map tools",
  经历连线: "Place routes",
  地图图层: "Map layers",
  显示方式: "View",
  地图: "Map",
  列表: "List",
  按年份筛选: "Filter by year",
  全部: "All",
  按日期区间筛选: "Filter by date range",
  从: "From",
  至: "To",
  清除时间筛选: "Clear date filter",
  开始日期不能晚于结束日期: "Start date must be on or before end date",
  时间不详: "Undated",
  不限: "Any",
  全部时间: "All dates",
  未选择图层: "No layers selected",
  重置筛选: "Reset filters",
  城市列表: "City list",
  地点待核对: "Place needs review",
  事实或时间待核对: "Fact or date needs review",
  人口暂无记录: "Population not recorded",
  未找到匹配城市: "No matching cities",
  尚未计入到访: "Not counted as visited",
  我的城市: "My cities",
  "这个筛选下暂无记录。": "No records match these filters.",
  经历时间轴: "Place timeline",
  人生起点: "Starting point",
  隐藏经历连线: "Hide place routes",
  显示经历连线: "Show place routes",
  找不到这条经历: "Record not found",
  "这条经历已经更新，请重新读取后再修改": "This record changed. Reload before editing.",
  这条经历并未隐藏: "This record is already visible.",
  "这条经历已隐藏，请先撤销隐藏": "This record is hidden. Restore it before editing.",
  "结束时间不能早于开始时间，请核对经历日期": "End date must be on or after the start date.",
  请提供城市名和可选的国家代码: "Enter a city name. The country code is optional.",
  "地点只接受城市名 name 和国家代码 country，坐标由城市表提供":
    "Enter a city name and optional country code.",
  找不到隐藏前的经历: "The original record could not be found.",
  请选择待核对列表中的城市: "Choose a city from the review list.",
};
const cityId = cityKey;
function dateLabel(value: string | undefined, precision: Experience["time_precision"], locale: Locale) {
  if (!value || precision === "unknown") return locale === "en" ? "Undated" : "时间不详";
  const [year, month, day] = value.split("-");
  if (precision === "year" || !month) return year;
  if (locale === "en")
    return new Intl.DateTimeFormat("en", {
      timeZone: "UTC",
      year: "numeric",
      month: "short",
      ...(precision === "day" && day ? { day: "numeric" as const } : {}),
    }).format(new Date(`${year}-${month}-${day || "01"}T12:00:00Z`));
  return `${year} 年 ${Number(month)} 月${precision === "day" && day ? ` ${Number(day)} 日` : ""}`;
}
function ExperienceDetails({
  item,
  onPrompt,
  save,
  hide,
  asOf,
  loadSource,
}: {
  item: Experience;
  asOf: string;
  loadSource: MapPageProps["loadExperienceSource"];
  onPrompt: MapPageProps["onPrompt"];
  save: (item: Experience, changes: ExperienceChanges) => Promise<void>;
  hide: (item: Experience) => Promise<void>;
}) {
  const t = useT();
  const locale = useLocale();
  const label = (value: string) => t(value, MAP_EN[value] ?? value);
  const [editing, setEditing] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <article className={css.experience}>
      <div className={css.experienceHeading}>
        <strong>{item.title || label(eventTypes[item.event_type])}</strong>
        <span className={css.status} data-status={item.fact_status}>
          {label(statuses[item.fact_status])}
        </span>
      </div>
      <p className={css.secondary}>
        {label(eventTypes[item.event_type])} · {dateLabel(item.start, item.time_precision, locale)}
        {item.end
          ? ` – ${dateLabel(item.end, item.time_precision, locale)}`
          : experienceLayer(item, asOf) === "now"
            ? t(" – 至今", " – Present")
            : ""}
      </p>
      {item.notes && <p className={css.notes}>{item.notes}</p>}
      <p className={css.source}>
        {t("来源：", "Source: ")}
        {item.source || label("暂无记录")}
      </p>
      <SourceEvidence id={item.id} load={loadSource} />
      {editing ? (
        <ExperienceEditor
          item={item}
          save={async (changes) => {
            await save(item, changes);
            setEditing(false);
          }}
          cancel={() => setEditing(false)}
        />
      ) : (
        <div className={css.actions}>
          <button type="button" className={css.link} onClick={() => setEditing(true)}>
            {label("修正经历")}
          </button>
          <button type="button" className={css.link} onClick={() => setConfirmHide(true)}>
            {label("隐藏")}
          </button>
        </div>
      )}
      {confirmHide && (
        <div className={css.notice}>
          <p>{label("隐藏这段经历？之后可撤销，旧来源同步不会重新添加。")}</p>
          <div className={css.actions}>
            <button
              type="button"
              className={css.control}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await hide(item);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? label("隐藏中…") : label("确认隐藏")}
            </button>
            <button
              type="button"
              className={css.control}
              disabled={busy}
              onClick={() => setConfirmHide(false)}
            >
              {label("保留")}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className={css.formError}>
          {label(error)}
        </p>
      )}
      <button
        type="button"
        className={css.link}
        onClick={() =>
          onPrompt(
            t(
              `帮我核对并修改「${item.place.name}」的这段经历（${item.id}），先和我确认地点、时间和分类`,
              `Help me review this place in ${item.place.name} (${item.id}). Confirm its place, dates and category with me before editing.`,
            ),
          )
        }
      >
        {label("请开图协助核对")}
      </button>
    </article>
  );
}

export function MapPage({
  initialCity,
  initialCityRequest = 0,
  mapOptions,
  subscribe,
  loadExperienceSource,
  loadLifeMap,
  hometownCities,
  saveHometown,
  resolveExperience,
  editExperience,
  hideExperience,
  unhideExperience,
  onPrompt,
  ...importControls
}: MapPageProps) {
  const t = useT();
  const locale = useLocale();
  const label = (value: string) => t(value, MAP_EN[value] ?? value);
  const [editingHome, setEditingHome] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; revision: number } | null>(null);
  const [data, setData] = useState<LifeMapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [year, setYear] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [enabled, setEnabled] = useState<Layer[]>(["been", "now", "planned"]);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState("map");
  const [showRoutes, setShowRoutes] = useState(true);
  const [showAllPlaces, setShowAllPlaces] = useState(!!mapOptions?.offline);
  const [chapterLimit, setChapterLimit] = useState(30);
  const [detailLimit, setDetailLimit] = useState(30);
  const [compact, setCompact] = useState(false);
  const showMapList = useCallback(() => setView((value) => (value === "list" ? "map" : "list")), []);
  const page = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const initialCitySelected = useRef(false);
  const cityRequest = useRef<{ id: string; request: number } | undefined>(undefined);
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    setError(null);
    try {
      const result = await loadLifeMap();
      if (seq === sequence.current) setData(result);
    } catch (err) {
      if (seq === sequence.current) setError(err instanceof Error ? err.message : String(err));
    }
  }, [loadLifeMap]);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  useEffect(() => subscribe?.(() => void refresh()), [subscribe, refresh]);
  useEffect(() => {
    if (!page.current) return;
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width <= 640);
    });
    resize.observe(page.current);
    return () => resize.disconnect();
  }, []);
  const ask = (text: string) => {
    try {
      onPrompt(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const years = useMemo(() => (data ? experienceYears(data.experiences, data.asOf) : []), [data]);
  const invalidRange = year === "range" && !!from && !!to && from > to;
  const cities = useMemo(() => {
    if (!data) return [];
    const groups = new Map<string, CityGroup>();
    for (const item of data?.experiences ?? []) {
      const layer = experienceLayer(item, data.asOf);
      if (item.review || !layer || !enabled.includes(layer)) continue;
      if (year === "undated" && experienceInterval(item)) continue;
      if (year === "range" && !experienceOverlaps(item, from || undefined, to || undefined)) continue;
      if (
        !["all", "undated", "range"].includes(year) &&
        !experienceOverlaps(item, `${year}-01-01`, `${year}-12-31`)
      )
        continue;
      const id = cityId(item.place);
      let group = groups.get(id);
      if (!group) {
        group = { id, place: item.place, experiences: [], layers: [] };
        groups.set(id, group);
      }
      group.experiences.push(item);
    }
    for (const feature of data?.features ?? []) {
      const group = groups.get(cityId(feature.properties.place));
      if (
        group &&
        enabled.includes(feature.properties.layer) &&
        feature.properties.experiences.some((item) => group.experiences.some((row) => row.id === item.id))
      ) {
        group.place = feature.properties.place;
        if (!group.layers.includes(feature.properties.layer)) group.layers.push(feature.properties.layer);
      }
    }
    const home = data.hometown?.status === "ready" ? data.hometown.place : undefined;
    if (home) {
      const id = cityId(home);
      const group = groups.get(id);
      if (group) group.home = true;
      else groups.set(id, { id, place: home, experiences: [], layers: [], home: true });
    }
    for (const group of groups.values())
      group.layers.sort((a, b) => layers.findIndex((l) => l.id === a) - layers.findIndex((l) => l.id === b));
    return [...groups.values()].sort((a, b) => Number(!!b.home) - Number(!!a.home));
  }, [data, enabled, year, from, to]);
  const anchor = useMemo(() => (data ? footprintAnchor(data.experiences, data.asOf) : undefined), [data]);
  const home = data?.hometown?.status === "ready" ? data.hometown.place : undefined;
  const previousPlace = useMemo(
    () => (data ? footprintData(data.experiences, data.asOf, anchor ?? null).previous : undefined),
    [data, anchor],
  );

  const homeId = home ? cityId(home) : null;
  const timeline = useMemo(
    () =>
      cities
        .flatMap((city) => city.experiences.map((item) => ({ city, item })))
        .sort(
          (a, b) =>
            (a.item.start ?? "9999").localeCompare(b.item.start ?? "9999") ||
            a.item.id.localeCompare(b.item.id),
        ),
    [cities],
  );
  const listedCities = showAllPlaces
    ? cities
    : cities.filter(
        (item) =>
          item.home ||
          item.experiences.some(
            (experience) =>
              experience.event_type === "lived" &&
              !experience.review &&
              ["observed", "user_reported"].includes(experience.fact_status) &&
              (!experienceInterval(experience) ||
                (experienceInterval(experience)?.from ?? "") <= (data?.asOf ?? "")),
          ),
      );
  const city = cities.find((item) => item.id === selected);
  const selectedId = city?.id;
  useEffect(() => {
    if (initialCitySelected.current || initialCity || !data || !cities.length) return;
    initialCitySelected.current = true;
    setSelected((anchor && cities.find((item) => item.id === cityId(anchor))?.id) ?? cities[0]?.id ?? null);
  }, [data, cities, anchor, initialCity]);
  useEffect(() => {
    if (
      !initialCity ||
      (cityRequest.current?.id === initialCity && cityRequest.current.request === initialCityRequest)
    )
      return;
    cityRequest.current = { id: initialCity, request: initialCityRequest };
    initialCitySelected.current = true;
    setYear("all");
    setFrom("");
    setTo("");
    setEnabled(["been", "now", "planned"]);
    setSelected(initialCity);
  }, [initialCity, initialCityRequest]);
  const recordedCities = useMemo(() => {
    const places = new Map<string, Experience["place"]>();
    for (const item of data?.experiences ?? []) {
      if (item.review || !["observed", "user_reported"].includes(item.fact_status)) continue;
      const layer = data ? experienceLayer(item, data.asOf) : null;
      if (layer !== "been" && layer !== "now") continue;
      places.set(cityId(item.place), item.place);
    }
    if (home) places.set(cityId(home), home);
    return [...places.values()];
  }, [data, home]);
  const recordedCountries = new Set(recordedCities.map((place) => place.country).filter(Boolean)).size;
  const travelCities = useMemo(() => {
    const places = new Set<string>();
    for (const item of data?.experiences ?? []) {
      if (
        data &&
        !item.review &&
        ["observed", "user_reported"].includes(item.fact_status) &&
        ["travel", "visit"].includes(item.event_type) &&
        experienceLayer(item, data.asOf) === "been"
      )
        places.add(cityId(item.place));
    }
    return places.size;
  }, [data]);
  useEffect(() => {
    setDetailLimit(30);
    if (!selectedId || !page.current) return;
    const previous = document.activeElement as HTMLElement;
    close.current?.focus({ preventScroll: compact });
    const background = compact
      ? Array.from(page.current.children).filter(
          (element): element is HTMLElement =>
            element instanceof HTMLElement &&
            element !== sheet.current &&
            element.getAttribute("aria-hidden") !== "true",
        )
      : [];
    for (const element of background) element.inert = true;
    return () => {
      for (const element of background) element.inert = false;
      if (previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [selectedId, compact]);
  const dismiss = () => setSelected(null);
  const save = async (item: Experience, changes: ExperienceChanges) => {
    try {
      await editExperience(item.id, changes, item.rev ?? 1);
    } catch (err) {
      throw new Error(label(err instanceof Error ? err.message : String(err)));
    }
    setNotice(label("修正已保存"));
    await refresh();
  };
  const hide = async (item: Experience) => {
    const revision = await hideExperience(item.id, item.rev ?? 1);
    setUndo({ id: item.id, revision });
    setNotice(label("经历已隐藏"));
    await refresh();
  };
  const unhide = async (id: string, revision: number) => {
    setBusy(true);
    try {
      await unhideExperience(id, revision);
      setUndo(null);
      setNotice(label("隐藏已撤销"));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const resolve = async (id: string, candidate: number) => {
    setBusy(true);
    setError(null);
    try {
      await resolveExperience(id, candidate);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const details = city && data && (
    <>
      {compact && <div className={css.backdrop} aria-hidden="true" />}
      <div
        id="city-details"
        ref={sheet}
        className={css.detail}
        role={compact ? "dialog" : "region"}
        aria-modal={compact || undefined}
        aria-labelledby="city-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") dismiss();
          if (compact && event.key === "Tab") {
            const focusable = sheet.current?.querySelectorAll<HTMLElement>(
              "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
            );
            const first = focusable?.[0];
            const last = focusable?.[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <div className={css.detailHeading}>
          <div>
            <h2 id="city-title">{city.place.name}</h2>
            <p className={css.secondary}>
              {city.home
                ? label("家乡")
                : t(
                    `${city.place.country || "暂无记录"} · ${city.experiences.length} 段经历`,
                    `${city.place.country || "Unknown country"} · ${city.experiences.length} ${city.experiences.length === 1 ? "record" : "records"}`,
                  )}
            </p>
          </div>
          <button ref={close} type="button" className={css.control} onClick={dismiss}>
            {label("关闭")}
          </button>
        </div>
        {city.home && (
          <section className={css.homeStory}>
            <p className={css.source}>{t("来自个人档案", "From your profile")}</p>
            <button
              type="button"
              className={css.link}
              onClick={() => {
                dismiss();
                setEditingHome(true);
              }}
            >
              {t("修改家乡", "Change hometown")}
            </button>
          </section>
        )}
        {city.experiences.slice(0, detailLimit).map((item) => (
          <ExperienceDetails
            key={`${item.id}:${item.rev ?? 1}`}
            item={item}
            onPrompt={ask}
            asOf={data.asOf}
            loadSource={loadExperienceSource}
            save={save}
            hide={hide}
          />
        ))}
        {city.experiences.length > detailLimit && (
          <button type="button" className={css.link} onClick={() => setDetailLimit((value) => value + 30)}>
            {t(
              `更多经历（${city.experiences.length - detailLimit}）`,
              `More records (${city.experiences.length - detailLimit})`,
            )}
          </button>
        )}
      </div>
    </>
  );
  return (
    <div ref={page} data-compact={compact || undefined} className={css.page}>
      <header className={css.header}>
        <h1>{t("足迹", "Footprints")}</h1>
        {/* 还没有经历时，下方空白处已有同一个入口。 */}
        {!(data && !data.experiences.length && !home) && (
          <button type="button" className={css.primary} onClick={() => ask(t(prompt, promptEn))}>
            {label("从记忆生成")}
          </button>
        )}
      </header>
      <div className={css.tools}>
        <ExperienceImportControls
          {...importControls}
          subscribe={subscribe}
          onChanged={refresh}
          pending={data?.importsPending ?? 0}
          reviewPending={data?.review.length ?? 0}
        />
        <button
          type="button"
          className={css.control}
          aria-expanded={editingHome}
          onClick={() => setEditingHome((value) => !value)}
        >
          {editingHome
            ? t("收起", "Close")
            : home
              ? `⌂ ${t("家乡", "Hometown")}${t("：", ": ")}${home.name}`
              : t("设置家乡", "Set hometown")}
        </button>
        {data && (
          <details className={css.review}>
            <summary>{label("地图工具")}</summary>
            <div className={css.toolbar}>
              <label className={css.routeToggle}>
                <input
                  type="checkbox"
                  checked={showAllPlaces}
                  onChange={(event) => setShowAllPlaces(event.target.checked)}
                />
                {t("显示全部城市（含旅行）", "Show all cities, including travel")}
              </label>
              <label className={css.routeToggle}>
                <input
                  type="checkbox"
                  checked={showRoutes}
                  onChange={(event) => setShowRoutes(event.target.checked)}
                />
                {label("经历连线")}
              </label>
              <fieldset className={css.legend} aria-label={label("地图图层")}>
                {layers.map((layer) => (
                  <button
                    type="button"
                    key={layer.id}
                    aria-pressed={enabled.includes(layer.id)}
                    onClick={() => {
                      setEnabled((current) =>
                        current.includes(layer.id)
                          ? current.filter((id) => id !== layer.id)
                          : [...current, layer.id],
                      );
                      setSelected(null);
                    }}
                  >
                    <span className={css.shape} data-layer={layer.id} aria-hidden="true" />
                    {label(layer.name)}
                  </button>
                ))}
              </fieldset>
              <fieldset className={css.switch} aria-label={label("显示方式")}>
                {(
                  [
                    ["map", "地图"],
                    ["list", "列表"],
                  ] as const
                ).map(([id, name]) => (
                  <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>
                    {label(name)}
                  </button>
                ))}
              </fieldset>
            </div>
            <fieldset className={css.years} aria-label={label("按年份筛选")}>
              {[
                { id: "all", name: label("全部") },
                ...years.map((id) => ({ id, name: id })),
                { id: "undated", name: t(`时间不详 ${data.undated}`, `Undated ${data.undated}`) },
              ].map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={year === item.id}
                  onClick={() => {
                    setYear(item.id);
                    setFrom("");
                    setTo("");
                    setSelected(null);
                  }}
                >
                  {label(item.name)}
                </button>
              ))}
            </fieldset>
            <fieldset className={css.range} aria-label={label("按日期区间筛选")}>
              <label>
                {label("从")}
                <input
                  type="date"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setYear(e.target.value || to ? "range" : "all");
                    setSelected(null);
                  }}
                />
              </label>
              <label>
                {label("至")}
                <input
                  type="date"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                    setYear(e.target.value || from ? "range" : "all");
                    setSelected(null);
                  }}
                />
              </label>
              <button
                type="button"
                className={css.control}
                onClick={() => {
                  setFrom("");
                  setTo("");
                  setYear("all");
                  setSelected(null);
                }}
              >
                {label("清除时间筛选")}
              </button>
            </fieldset>
            {invalidRange && (
              <p role="alert" className={css.formError}>
                {label("开始日期不能晚于结束日期")}
              </p>
            )}
          </details>
        )}
      </div>
      <ReadWarnings warnings={data?.warnings} />
      {data && editingHome && (
        <HometownEditor
          initial={home?.name ?? ""}
          search={hometownCities}
          save={async (name, id) => {
            await saveHometown(name, id);
            await refresh();
            setEditingHome(false);
            setNotice(t("家乡已保存", "Hometown saved"));
          }}
          cancel={() => setEditingHome(false)}
        />
      )}
      {error && (
        <p className={css.notice} role="alert">
          {label(error)}{" "}
          <button type="button" className={css.link} onClick={() => void refresh()}>
            {label("重新读取")}
          </button>
        </p>
      )}
      {notice && (
        <output className={css.notice}>
          {notice}
          {undo && (
            <button
              type="button"
              className={css.control}
              disabled={busy}
              onClick={() => void unhide(undo.id, undo.revision)}
            >
              {label("撤销隐藏")}
            </button>
          )}
        </output>
      )}
      {!!data?.hidden.length && (
        <details className={css.review}>
          <summary>
            {t(`已隐藏 ${data.hidden.length} 段经历`, `Hidden places · ${data.hidden.length}`)}
          </summary>
          {data.hidden.map(({ item, revision }) => (
            <div key={item.id} className={css.reviewItem}>
              <strong>{item.title || item.place.name}</strong>
              <p className={css.source}>
                {item.place.name} · {dateLabel(item.start, item.time_precision, locale)} ·{" "}
                {t("来源：", "Source: ")}
                {item.source}
              </p>
              <button
                type="button"
                className={css.control}
                disabled={busy}
                onClick={() => void unhide(item.id, revision)}
              >
                {label("恢复这段经历")}
              </button>
            </div>
          ))}
        </details>
      )}
      {!data ? (
        !error && <output className={css.empty}>{label("正在读取经历…")}</output>
      ) : (
        <>
          {(year !== "all" || enabled.length !== layers.length) && (
            <div className={css.filterStatus}>
              <span>
                {year === "undated"
                  ? label("时间不详")
                  : year === "range"
                    ? `${from || label("不限")} — ${to || label("不限")}`
                    : year === "all"
                      ? label("全部时间")
                      : t(`${year} 年`, year)}
                {enabled.length !== layers.length
                  ? ` · ${
                      layers
                        .filter((l) => enabled.includes(l.id))
                        .map((l) => label(l.name))
                        .join(t("、", ", ")) || label("未选择图层")
                    }`
                  : ""}
              </span>
              <button
                type="button"
                className={css.link}
                onClick={() => {
                  setYear("all");
                  setFrom("");
                  setTo("");
                  setEnabled(layers.map((l) => l.id));
                  setSelected(null);
                }}
              >
                {label("重置筛选")}
              </button>
            </div>
          )}
          <div
            className={css.layout}
            data-view={view}
            data-selected={!!city}
            data-empty={
              (!data.review.length && !listedCities.length && !timeline.length && !home) || undefined
            }
          >
            <PaperMap
              options={mapOptions}
              cities={cities}
              cityNames={data.cityNames}
              previous={previousPlace}
              selected={city?.id ?? null}
              onSelect={setSelected}
              onShowList={showMapList}
              showRoutes={showRoutes}
              showAllPlaces={showAllPlaces}
              current={anchor ?? null}
              hometown={home}
              asOf={data.asOf}
              onAdd={(mode) =>
                mode === "now"
                  ? ask(
                      t(
                        "请帮我核对目前居住的城市，并确认对应经历的时间和事实状态。不要把计划或推测写成已发生。",
                        "Help me review my current city of residence and confirm the dates and fact status. Keep plans and inference separate from past events.",
                      ),
                    )
                  : ask(
                      mode === "history"
                        ? t(prompt, promptEn)
                        : t(
                            "我想记一个计划去的城市，请先问我要去哪里，区分计划与 AI 建议，不写成已经去过。",
                            "I want to add a city I plan to visit. Ask me which city, distinguish my plan from AI suggestions, and do not mark it as already visited.",
                          ),
                    )
              }
            />
            <section
              className={css.listPane}
              aria-label={label("城市列表")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setView("map");
                  setSelected(null);
                }
              }}
            >
              <div className={css.listControls}>
                <button
                  type="button"
                  className={css.control}
                  onClick={() => {
                    setView("map");
                    setSelected(null);
                  }}
                  aria-label={t("关闭城市列表", "Close city list")}
                >
                  {t("关闭", "Close")}
                </button>
              </div>
              {!!data.review.length && (
                <details className={css.review}>
                  <summary>
                    {t(
                      `${data.review.length} 段经历待核对`,
                      `${data.review.length} ${data.review.length === 1 ? "place" : "places"} to review`,
                    )}{" "}
                    <span aria-hidden="true">⌄</span>
                  </summary>
                  {data.review.map((item) => (
                    <div key={item.id} className={css.reviewItem}>
                      <h3>
                        {item.place.name} · {item.review ? label("地点待核对") : label("事实或时间待核对")}
                      </h3>
                      <ExperienceDetails
                        key={`${item.id}:${item.rev ?? 1}`}
                        item={item}
                        onPrompt={ask}
                        asOf={data.asOf}
                        loadSource={loadExperienceSource}
                        save={save}
                        hide={hide}
                      />
                      {item.review?.candidates.length ? (
                        item.review.candidates.map((candidate) => (
                          <button
                            type="button"
                            className={css.candidate}
                            key={candidate.geonameid}
                            disabled={busy}
                            onClick={() => void resolve(item.id, candidate.geonameid)}
                          >
                            <strong>{t(candidate.zh[0] || candidate.name, candidate.name)}</strong>
                            <span>{[candidate.admin1, candidate.country].filter(Boolean).join(" · ")}</span>
                            <span>
                              {candidate.population > 0
                                ? `${t("人口约", "Population about")} ${new Intl.NumberFormat(locale, {
                                    notation: "compact",
                                    maximumFractionDigits: 1,
                                  }).format(candidate.population)}`
                                : label("人口暂无记录")}
                            </span>
                          </button>
                        ))
                      ) : (
                        <p className={css.secondary}>
                          {item.review ? label("未找到匹配城市") : label("尚未计入到访")}
                        </p>
                      )}
                    </div>
                  ))}
                </details>
              )}
              {recordedCities.length > 0 && (
                <dl className={css.journeyStats}>
                  <div>
                    <dt>{t("座城市", recordedCities.length === 1 ? "city" : "cities")}</dt>
                    <dd>{recordedCities.length}</dd>
                  </div>
                  <div>
                    <dt>{t("个国家", recordedCountries === 1 ? "country" : "countries")}</dt>
                    <dd>{recordedCountries || "—"}</dd>
                  </div>
                  <div>
                    <dt>{t("处到访", "visited")}</dt>
                    <dd>{travelCities}</dd>
                  </div>
                </dl>
              )}
              {(timeline.length > 0 || home) && (
                <section className={css.timeline} aria-label={label("经历时间轴")}>
                  <h2>{label("经历时间轴")}</h2>
                  <div className={css.timelineCards}>
                    {home && (
                      <button
                        type="button"
                        className={css.chapter}
                        aria-pressed={selected === homeId}
                        onClick={() => setSelected((current) => (current === homeId ? null : homeId))}
                      >
                        <span>{label("人生起点")}</span>
                        <strong>
                          ⌂ {home.name} · {t("家乡", "Hometown")}
                        </strong>
                      </button>
                    )}
                    {timeline.slice(0, chapterLimit).map(({ city, item }) => (
                      <button
                        type="button"
                        className={css.chapter}
                        data-status={item.fact_status}
                        key={item.id}
                        aria-pressed={selected === city.id}
                        onClick={() => setSelected((current) => (current === city.id ? null : city.id))}
                      >
                        <span>{dateLabel(item.start, item.time_precision, locale)}</span>
                        <strong>
                          {city.place.name} · {item.title || label(eventTypes[item.event_type])}
                        </strong>
                        <small>{label(statuses[item.fact_status])}</small>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {timeline.length > chapterLimit && (
                <button
                  type="button"
                  className={css.link}
                  onClick={() => setChapterLimit((value) => value + 30)}
                >
                  {t(
                    `更多时间轴经历（${timeline.length - chapterLimit}）`,
                    `More timeline entries (${timeline.length - chapterLimit})`,
                  )}
                </button>
              )}

              {!compact && details}
              {listedCities.length > 0 && (
                <details className={css.cityDirectory} open={!city}>
                  <summary>
                    {label("我的城市")} <span>{listedCities.length}</span>
                  </summary>
                  {listedCities.map((item) => (
                    <button
                      type="button"
                      className={css.city}
                      data-current={anchor ? cityId(anchor) === item.id : false}
                      key={item.id}
                      aria-expanded={city?.id === item.id}
                      aria-controls={city?.id === item.id ? "city-details" : undefined}
                      onClick={() => setSelected((current) => (current === item.id ? null : item.id))}
                    >
                      <span>
                        <strong>
                          {item.place.name}
                          {anchor && cityId(anchor) === item.id ? t(" · 现居", " · Current residence") : ""}
                        </strong>
                        <span className={css.secondary}>
                          {item.home
                            ? label("家乡")
                            : t(
                                `${item.place.country || "暂无记录"} · ${item.experiences.length} 段经历`,
                                `${item.place.country || "Unknown country"} · ${item.experiences.length} ${item.experiences.length === 1 ? "record" : "records"}`,
                              )}
                        </span>
                      </span>
                      <span className={css.cityShapes}>
                        {item.layers.map((id) => (
                          <span
                            key={id}
                            className={css.shape}
                            data-layer={id}
                            role="img"
                            aria-label={label(layers.find((l) => l.id === id)?.name ?? "")}
                          />
                        ))}
                        <span aria-hidden="true">›</span>
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className={css.control}
                    onClick={() =>
                      ask(
                        t(
                          "我想加一个城市经历，请先问我城市和发生的时间，区分住过、去过与计划。",
                          "Help me add a city experience. Ask for the city and dates, and distinguish residence, travel and plans.",
                        ),
                      )
                    }
                  >
                    {t("加一个城市", "Add a city")}
                  </button>
                </details>
              )}
            </section>
          </div>

          <div className={css.mapFooter}>
            <button
              type="button"
              className={css.link}
              aria-pressed={showRoutes}
              onClick={() => setShowRoutes((value) => !value)}
            >
              {showRoutes ? label("隐藏经历连线") : label("显示经历连线")}
            </button>
          </div>
          <details className={css.review}>
            <summary>{t("地图资料去向", "Map data and connections")}</summary>
            <p>
              {mapOptions?.offline
                ? t(
                    "全球底图保存在本机，放大时继续使用本地地图。",
                    "The global map is local and stays local when zoomed in.",
                  )
                : t(
                    "全球底图保存在本机。拉近城市时，按视野向 OpenFreeMap 和 AWS Terrain Tiles 下载瓦片；请求包含地图区域与常规网络信息。",
                    "The global map is local. Zooming into cities downloads visible tiles from OpenFreeMap and AWS Terrain Tiles. Requests include the map area and ordinary network metadata.",
                  )}
            </p>
          </details>
          {compact && details}
        </>
      )}
    </div>
  );
}
