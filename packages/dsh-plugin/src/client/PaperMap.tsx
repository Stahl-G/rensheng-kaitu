import {
  type GeoJSONSource,
  type GeoJSONSourceSpecification,
  Map as LibreMap,
  LngLatBounds,
  Marker,
  Popup,
  type StyleSpecification,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerSource from "maplibre-gl/dist/maplibre-gl-worker.mjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Experience } from "../types.js";
import css from "./MapPage.module.css";
import { createMeMarker, tailRotation } from "./footprint-me-marker.js";
import { type FootprintState, type Place, coordinate, footprintData } from "./footprint-state.js";
import { useT } from "./i18n.js";
import { cityKey } from "./life-map-visuals.js";
import dark from "./map-assets/kaitu-paper-dark.json";
import light from "./map-assets/kaitu-paper.json";
import countries from "./map-assets/ne_110m_countries.json";
import { registerPaperTiles } from "./paper-tiles-protocol.js";
import { terrainAttribution } from "./terrain-attribution.js";

const animate = () => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1200);

type City = { id: string; place: Place; experiences: Experience[] };
export function PaperMap({
  options,
  cities,
  cityNames = {},
  previous,
  selected,
  onSelect,
  onShowList,
  showRoutes,
  showAllPlaces = false,
  asOf,
  current,
  hometown,
  onAdd,
}: {
  options?: { offline: boolean; workerUrl: string };
  cities: City[];
  cityNames?: Record<string, string>;
  previous?: Place;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onShowList: () => void;
  showRoutes: boolean;
  showAllPlaces?: boolean;
  asOf: string;
  current?: Place | null;
  hometown?: Place;
  onAdd: (state: FootprintState) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<FootprintState>(options?.offline ? "history" : "now");
  const [ready, setReady] = useState(false);
  const [detailStatus, setDetailStatus] = useState<"offline" | "unavailable" | null>(null);
  const [cityZoom, setCityZoom] = useState(false);
  const [failure, setFailure] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const retryDetails = useRef<(() => void) | null>(null);
  const meMarker = useRef<Marker | null>(null);
  const originLabel = useRef<Marker | null>(null);
  const cityPopup = useRef<Popup | null>(null);
  const data = useMemo(
    () =>
      footprintData(
        cities.flatMap((c) => c.experiences),
        asOf,
        current,
        hometown,
      ),
    [cities, asOf, current, hometown],
  );
  const latest = useRef({
    mode,
    data,
    cities,
    cityNames,
    previous,
    t,
    onSelect,
    selected,
    showRoutes,
    showAllPlaces,
  });
  latest.current = {
    mode,
    data,
    cities,
    cityNames,
    previous,
    t,
    onSelect,
    selected,
    showRoutes,
    showAllPlaces,
  };
  const camera = useCallback(
    (snapshot: Pick<typeof latest.current, "mode" | "data" | "showAllPlaces"> = latest.current) => {
      const m = map.current;
      const { mode, data } = snapshot;
      if (!m) return;
      m.stop();
      if (snapshot.showAllPlaces && data.all.some(coordinate)) {
        const bounds = new LngLatBounds();
        for (const place of data.all) if (coordinate(place)) bounds.extend([place.lng, place.lat]);
        m.fitBounds(bounds, {
          padding: { top: 180, right: 75, bottom: 100, left: 75 },
          maxZoom: 5,
          duration: animate(),
        });
        return;
      }
      if (mode === "now" && coordinate(data.me))
        m.flyTo({ center: [data.me.lng, data.me.lat], zoom: 8, duration: animate() });
      else if (mode === "history" && data.history.length) {
        const bounds = new LngLatBounds();
        const anchor = data.history[0]?.lng ?? 0;
        for (const p of data.history)
          if (coordinate(p)) {
            let lng = p.lng;
            while (lng - anchor > 180) lng -= 360;
            while (lng - anchor < -180) lng += 360;
            bounds.extend([lng, p.lat]);
          }
        for (const route of data.routes.features)
          if (route.properties.kind === "history") {
            for (const point of route.geometry.coordinates) {
              let lng = point[0] as number;
              while (lng - anchor > 180) lng -= 360;
              while (lng - anchor < -180) lng += 360;
              bounds.extend([lng, point[1] as number]);
            }
          }
        const width = m.getContainer().clientWidth;
        const height = m.getContainer().clientHeight;
        const base = Math.min(100, width * 0.12, height * 0.15);
        m.fitBounds(bounds, {
          padding: {
            top: base + Math.min(70, height * 0.12),
            right: base,
            bottom: base + Math.min(80, height * 0.14),
            left: base + Math.min(80, width * 0.12),
          },
          maxZoom: 5,
          duration: animate(),
        });
      } else m.flyTo({ center: [20, 20], zoom: 1.5, duration: animate() });
    },
    [],
  );
  const update = useCallback(
    (
      m: LibreMap,
      snapshot: Pick<
        typeof latest.current,
        "mode" | "data" | "cities" | "cityNames" | "previous" | "t" | "showRoutes" | "showAllPlaces"
      > = latest.current,
    ) => {
      const { mode, data, cities, cityNames, previous, t, showRoutes, showAllPlaces } = snapshot;
      const nameOf = (place: Place) => t(cityNames[String(place.geonameid)] ?? place.name, place.name);
      if (!m.getSource("footprint-cities")) return;
      const places = showAllPlaces
        ? data.all
        : mode === "history"
          ? data.history
          : mode === "possible"
            ? data.possible
            : [];
      const yearsByCity = new Map<string, Set<string>>();
      for (const city of cities)
        for (const e of city.experiences) {
          if (e.review || e.fact_status === "inferred" || e.time_precision === "unknown") continue;
          const key = cityKey(e.place);
          const years = yearsByCity.get(key) ?? new Set<string>();
          for (const date of [e.start, e.end]) if (date && /^\d{4}/.test(date)) years.add(date.slice(0, 4));
          yearsByCity.set(key, years);
        }
      const lived = new Set(data.lived.map(cityKey));
      (m.getSource("footprint-cities") as GeoJSONSource).setData({
        type: "FeatureCollection",
        features: places.filter(coordinate).map((p) => ({
          type: "Feature",
          properties: {
            id: cityKey(p),
            name: nameOf(p),
            years: [...(yearsByCity.get(cityKey(p)) ?? [])].sort().join(" · "),
            lived: lived.has(cityKey(p)),
          },
          geometry: { type: "Point", coordinates: [p.lng, p.lat] },
        })),
      });
      (m.getSource("footprint-routes") as GeoJSONSource).setData({
        ...data.routes,
        features: showRoutes
          ? data.routes.features.filter((f) =>
              mode === "history"
                ? f.properties.kind === "history"
                : mode === "possible"
                  ? f.properties.kind !== "history"
                  : false,
            )
          : [],
      });
      if (coordinate(data.me)) meMarker.current?.setLngLat([data.me.lng, data.me.lat]).addTo(m);
      else meMarker.current?.remove();
      const meLabel = meMarker.current?.getElement().querySelector("span");
      if (meLabel)
        meLabel.textContent = data.me ? t(`我 · ${nameOf(data.me)}`, `Me · ${nameOf(data.me)}`) : "";
      originLabel.current?.remove();
      const origin = data.origin;
      if (mode === "history" && coordinate(origin) && cityKey(origin) !== (data.me && cityKey(data.me))) {
        const label = document.createElement("span");
        label.className = css.cityLabel ?? "";
        label.textContent = data.hometown
          ? t(`起点 · ${nameOf(origin)}`, `Start · ${nameOf(origin)}`)
          : t(`最早居住记录 · ${nameOf(origin)}`, `Earliest residence record · ${nameOf(origin)}`);
        originLabel.current = new Marker({ element: label, anchor: "bottom-left", offset: [10, -10] })
          .setLngLat([origin.lng, origin.lat])
          .addTo(m);
      }
      const marker = meMarker.current?.getElement();
      marker?.setAttribute("data-breathe", String(mode === "now"));
      marker?.setAttribute("data-mode", mode);
      marker?.setAttribute(
        "aria-label",
        data.me ? t(`我 · ${nameOf(data.me)}`, `Me · ${nameOf(data.me)}`) : t("我", "Me"),
      );
      const direction = marker?.querySelector("[data-me-direction]");
      direction?.setAttribute("transform", `rotate(${tailRotation(data.me, previous, m.getBearing())})`);
      if (marker) marker.dataset.mapBearing = String(m.getBearing());
    },
    [],
  );
  useEffect(() => {
    if (!container.current) return;
    const el = container.current;
    if (!options?.offline) registerPaperTiles();
    const worker =
      options?.workerUrl ?? URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    setWorkerUrl(worker);
    const themeRoot = el.closest("[data-theme]") ?? document.body;
    const color = (token: string) => getComputedStyle(el).getPropertyValue(token).trim();
    const isDark = () =>
      themeRoot.getAttribute("data-theme") === "dark" ||
      (!themeRoot.getAttribute("data-theme") && document.body.hasAttribute("data-ds-dark-theme"));
    let disposed = false;
    let styleGeneration = 0;
    let remoteAttempted = false;
    let remoteLoaded = false;
    const detailSource = "paper-water-detail";
    let attributionInitialized = false;
    let m: LibreMap | undefined;
    let remoteStyle: StyleSpecification | undefined;
    let controller: AbortController | undefined;
    let detailTimer: ReturnType<typeof setTimeout> | undefined;
    const stopDetails = () => {
      clearTimeout(detailTimer);
      detailTimer = undefined;
      controller?.abort();
      controller = undefined;
    };
    const removeDetails = () => {
      stopDetails();
      remoteLoaded = false;
      // Removing the optional sources also cancels pending tile requests.
      for (const id of ["paper-hillshade", "detail-river", "detail-water"])
        if (m?.getLayer(id)) m.removeLayer(id);
      for (const id of ["paper-terrain", detailSource]) if (m?.getSource(id)) m.removeSource(id);
    };
    const failDetails = () => {
      if (disposed) return;
      removeDetails();
      setDetailStatus(navigator.onLine ? "unavailable" : "offline");
    };
    const waitForDetails = () => {
      if (disposed || detailTimer) return;
      setDetailStatus(null);
      detailTimer = setTimeout(failDetails, 8000);
    };
    const details = async () => {
      if (disposed || options?.offline) return;
      if (!m || m.getZoom() < 5 || remoteAttempted || !m.isStyleLoaded()) return;
      if (!navigator.onLine) {
        setDetailStatus("offline");
        return;
      }
      remoteAttempted = true;
      const request = new AbortController();
      controller = request;
      waitForDetails();
      const generation = styleGeneration;
      try {
        if (!remoteStyle) {
          const response = await fetch("https://tiles.openfreemap.org/styles/positron", {
            signal: request.signal,
          });
          if (!response.ok) throw new Error("Map style unavailable");
          remoteStyle = (await response.json()) as StyleSpecification;
        }
        if (disposed || request.signal.aborted || generation !== styleGeneration) return;
        if (!m.isStyleLoaded() || m.getZoom() < 5) {
          stopDetails();
          remoteAttempted = false;
          setDetailStatus(null);
          return;
        }
        const source = Object.values(remoteStyle.sources).find((source) => source.type === "vector");
        if (!source) throw new Error("Vector map unavailable");
        if (!m.getSource(detailSource)) m.addSource(detailSource, { ...source, minzoom: 5 });
        const water = color("--map-sea");
        if (!m.getLayer("detail-water"))
          m.addLayer(
            {
              id: "detail-water",
              type: "fill",
              source: detailSource,
              "source-layer": "water",
              minzoom: 5,
              filter: ["!=", ["get", "brunnel"], "tunnel"],
              paint: {
                "fill-color": water,
                "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 7, 1],
              },
            },
            "footprint-history",
          );
        if (!m.getLayer("detail-river"))
          m.addLayer(
            {
              id: "detail-river",
              type: "line",
              source: detailSource,
              "source-layer": "waterway",
              minzoom: 6,
              filter: ["all", ["==", ["get", "class"], "river"], ["!=", ["get", "brunnel"], "tunnel"]],
              layout: { "line-cap": "round", "line-join": "round" },
              paint: {
                "line-color": water,
                "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 8, 0.7, 12, 1.2],
                "line-opacity": 0.9,
              },
            },
            "footprint-history",
          );
        if (!m.getSource("paper-terrain"))
          m.addSource("paper-terrain", {
            type: "raster-dem",
            tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
            tileSize: 256,
            minzoom: 6,
            maxzoom: 12,
            encoding: "terrarium",
            attribution: terrainAttribution,
          });
        if (!m.getLayer("paper-hillshade"))
          m.addLayer(
            {
              id: "paper-hillshade",
              type: "hillshade",
              source: "paper-terrain",
              minzoom: 6,
              paint: {
                "hillshade-shadow-color": color("--map-line"),
                "hillshade-highlight-color": color("--map-land"),
                "hillshade-exaggeration": isDark() ? 0.12 : 0.18,
              },
            },
            "detail-water",
          );
        remoteLoaded = true;
      } catch {
        if (!request.signal.aborted && generation === styleGeneration) failDetails();
      }
    };
    const retry = () => {
      if (disposed) return;
      // A source can retain missing tiles without raising an error (404).
      // Recreate optional sources on reconnect rather than reusing that cache.
      removeDetails();
      remoteAttempted = false;
      remoteStyle = undefined;
      void details();
    };
    retryDetails.current = retry;
    const loadStyle = () => {
      cityPopup.current?.remove();
      ++styleGeneration;
      if (disposed) return;
      stopDetails();
      remoteAttempted = false;
      setDetailStatus(null);
      const style: StyleSpecification = options?.offline
        ? {
            version: 8,
            sources: {
              "paper-land": { type: "geojson", data: countries as GeoJSONSourceSpecification["data"] },
            },
            layers: [
              { id: "paper-water", type: "background", paint: { "background-color": color("--map-sea") } },
              {
                id: "paper-land",
                type: "fill",
                source: "paper-land",
                paint: { "fill-color": color("--map-land") },
              },
              {
                id: "paper-borders",
                type: "line",
                source: "paper-land",
                paint: { "line-color": color("--map-line"), "line-width": 0.8 },
              },
            ],
          }
        : (structuredClone(isDark() ? dark : light) as StyleSpecification);
      // Local z0–3 paper tiles stay visible when overzoomed at city level.
      // Optional layers never replace the base: MapLibre may report a source
      // as loaded even when the viewport has no tiles (for example, tile 404s).
      const relief = style.layers.find((layer) => layer.id === "paper-relief");
      if (relief?.type === "raster") relief.paint = { ...relief.paint, "raster-opacity": 1 };
      remoteLoaded = false;
      m?.setStyle(style, { diff: false });
    };
    try {
      m = new LibreMap({
        container: el,
        center: [20, 20],
        zoom: 1.5,
        maxZoom: 12,
        attributionControl: {
          compact: true,
          customAttribution: '<a href="https://www.naturalearthdata.com/">Natural Earth</a>',
        },
        cooperativeGestures: false,
      });
      map.current = m;
      const instance = m;
      m.on("style.load", () => {
        if (disposed) return;
        const empty = { type: "FeatureCollection" as const, features: [] };
        instance.addSource("footprint-routes", { type: "geojson", data: empty });
        for (const [kind, dash] of [
          ["history", undefined],
          ["planned", [6, 4]],
          ["suggested", [1, 5]],
        ] as const) {
          instance.addLayer({
            id: `footprint-${kind}`,
            type: "line",
            source: "footprint-routes",
            filter: ["==", ["get", "kind"], kind],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": color("--explore-ink"),
              "line-width": 1.5,
              "line-opacity": ["get", "opacity"],
              ...(dash ? { "line-dasharray": [...dash] } : {}),
            },
          });
        }
        instance.addSource("footprint-cities", { type: "geojson", data: empty });
        instance.addLayer({
          id: "footprint-cities",
          type: "circle",
          source: "footprint-cities",
          paint: {
            "circle-radius": ["case", ["get", "lived"], 2.5, 1.5],
            "circle-color": color("--surface"),
            "circle-opacity": 0,
            "circle-stroke-color": color("--explore-ink"),
            "circle-stroke-width": 1.5,
          },
        });
        instance.addLayer({
          id: "footprint-selected",
          type: "circle",
          source: "footprint-cities",
          filter: ["==", ["get", "id"], latest.current.selected ?? ""],
          paint: {
            "circle-radius": 12,
            "circle-color": color("--surface"),
            "circle-opacity": 0.15,
            "circle-stroke-color": color("--explore-ink"),
            "circle-stroke-width": 1,
          },
        });
        // One persistent A marker; positioning is owned by MapLibre, rotation and glow by its children.
        if (!meMarker.current) {
          const marker = createMeMarker(
            css.meMarker ?? "",
            css.meIcon ?? "",
            css.meGlow ?? "",
            css.cityLabel ?? "",
          );
          meMarker.current = new Marker({ element: marker });
        }
        update(instance);
        setReady(true);
        void details();
      });
      m.on("rotate", () => {
        const marker = meMarker.current?.getElement();
        marker
          ?.querySelector("[data-me-direction]")
          ?.setAttribute(
            "transform",
            `rotate(${tailRotation(latest.current.data.me, latest.current.previous, instance.getBearing())})`,
          );
        if (marker) marker.dataset.mapBearing = String(instance.getBearing());
      });
      const finishDetails = () => {
        if (
          detailTimer &&
          remoteLoaded &&
          instance.isSourceLoaded(detailSource) &&
          instance.isSourceLoaded("paper-terrain")
        ) {
          stopDetails();
          setDetailStatus(null);
        }
      };
      m.on("sourcedataloading", (e) => {
        if (remoteLoaded && (e.sourceId === detailSource || e.sourceId === "paper-terrain")) waitForDetails();
      });
      m.on("idle", () => {
        finishDetails();
        if (!attributionInitialized) {
          const attribution = el.querySelector(
            ".maplibregl-ctrl-attrib.maplibregl-compact:not(.maplibregl-attrib-empty)",
          );
          if (attribution) {
            attribution.classList.remove("maplibregl-compact-show");
            attributionInitialized = true;
          }
        }
        setCityZoom(instance.getZoom() >= 6);
        void details();
      });
      m.on("zoomend", () => {
        setCityZoom(instance.getZoom() >= 6);
        void details();
      });
      m.on("error", (e) => {
        if (!("sourceId" in e)) return;
        if (e.sourceId === "paper-earth") setFailure(true);
        else if (e.sourceId === detailSource || e.sourceId === "paper-terrain") failDetails();
      });
      const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12 });
      cityPopup.current = popup;
      const showCity = (e: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } }) => {
        const feature = instance.queryRenderedFeatures([e.point.x, e.point.y], {
          layers: ["footprint-cities"],
        })[0];
        if (!feature) {
          popup.remove();
          return;
        }
        const content = document.createElement("div");
        content.className = css.cityPopup ?? "";
        content.textContent = `${feature.properties?.name} · ${feature.properties?.years || latest.current.t("时间未知", "Undated")}`;
        popup.setLngLat(e.lngLat).setDOMContent(content).addTo(instance);
      };
      m.on("mousemove", showCity);
      m.on("mouseout", () => popup.remove());
      m.on("click", (e) => {
        showCity(e);
        const features = instance.queryRenderedFeatures([e.point.x, e.point.y], {
          layers: ["footprint-cities"],
        });
        const id = features[0]?.properties?.id;
        latest.current.onSelect(typeof id === "string" ? id : null);
      });
      void loadStyle();
    } catch {
      setFailure(true);
    }
    const observer = new MutationObserver(() => {
      void loadStyle();
    });
    observer.observe(themeRoot, { attributes: true, attributeFilter: ["data-theme", "data-ds-dark-theme"] });
    if (themeRoot !== document.body)
      observer.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
    const resize = new ResizeObserver(() => m?.resize());
    resize.observe(el);
    const offline = () => failDetails();
    window.addEventListener("offline", offline);
    window.addEventListener("online", retry);
    return () => {
      disposed = true;
      retryDetails.current = null;
      stopDetails();
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", retry);
      meMarker.current?.remove();
      originLabel.current?.remove();
      cityPopup.current?.remove();
      cityPopup.current = null;
      meMarker.current = null;
      map.current = null;
      const release = () => {
        try {
          m?.remove();
        } finally {
          if (!options?.workerUrl) URL.revokeObjectURL(worker);
        }
      };
      // 同一容器重新初始化时先完整释放旧地图。切页移除了容器，先让新页面画出一帧。
      if (!m || el.isConnected || document.hidden) {
        release();
      } else {
        const frame = requestAnimationFrame(() => {
          document.removeEventListener("visibilitychange", onHide);
          setTimeout(release, 0);
        });
        function onHide() {
          cancelAnimationFrame(frame);
          release();
        }
        document.addEventListener("visibilitychange", onHide, { once: true });
      }
    };
  }, [update, options]);
  const cameraKey = JSON.stringify(
    showAllPlaces
      ? data.all.map((p) => [p.lng, p.lat])
      : mode === "now"
        ? [mode, data.me?.lng, data.me?.lat]
        : mode === "history"
          ? [
              mode,
              data.history.map((p) => [p.lng, p.lat]),
              data.routes.features
                .filter((f) => f.properties.kind === "history")
                .map((f) => [f.geometry.coordinates[0], f.geometry.coordinates.at(-1)]),
            ]
          : [mode],
  );
  useEffect(() => {
    if (map.current && ready && cameraKey) camera();
  }, [cameraKey, ready, camera]);
  useEffect(() => {
    if (map.current)
      update(map.current, {
        mode,
        data,
        cities,
        cityNames,
        previous,
        t,
        showRoutes,
        showAllPlaces,
      });
  }, [mode, data, cities, cityNames, previous, t, showRoutes, showAllPlaces, update]);
  useEffect(() => {
    const m = map.current;
    if (m?.getLayer("footprint-selected"))
      m.setFilter("footprint-selected", ["==", ["get", "id"], selected ?? ""]);
  }, [selected]);
  const empty =
    mode === "now" ? !data.me : mode === "history" ? !data.history.length : !data.possible.length || !data.me;
  return (
    <section className={css.mapPane} aria-label={t("足迹地图", "Footprint map")}>
      <div ref={container} className={css.map} />
      {!empty && !failure && (
        <div className={css.stateCaption}>
          {mode === "now" && data.me && (
            <p>
              {t("最近居住记录（城市）", "Latest recorded city")} ·{" "}
              {t(cityNames[String(data.me.geonameid)] ?? data.me.name, data.me.name)}
            </p>
          )}
          {mode !== "possible" && (
            <p>
              {t(
                `住过 ${data.lived.length} 个城市 · 去过 ${data.travelled.length} 个`,
                `Lived in ${data.lived.length} ${data.lived.length === 1 ? "city" : "cities"} · Visited ${data.travelled.length}`,
              )}
            </p>
          )}
          {mode === "possible" && (
            <p>
              {t(
                `${data.possible.length} 个目的地`,
                `${data.possible.length} ${data.possible.length === 1 ? "destination" : "destinations"}`,
              )}
            </p>
          )}
          {mode === "history" && data.undated > 0 && (
            <p>
              {t(
                `另有 ${data.undated} 段居住记录未注明时间`,
                `${data.undated} undated residence ${data.undated === 1 ? "record" : "records"}`,
              )}
            </p>
          )}
          {mode === "possible" && showRoutes && (
            <ul className={css.routeLegend} aria-label={t("经历连线", "Routes")}>
              {data.routes.features.some((route) => route.properties.kind === "planned") && (
                <li>{t("计划", "Planned")}</li>
              )}
              {data.routes.features.some((route) => route.properties.kind === "suggested") && (
                <li className={css.suggestedRoute}>{t("AI 建议", "AI suggestion")}</li>
              )}
            </ul>
          )}
        </div>
      )}
      {(empty || failure) && (
        <div className={css.stateEmpty}>
          <p>
            {failure
              ? t("底图加载失败", "Map failed to load")
              : mode === "now"
                ? t("现居城市待确认", "Current city unconfirmed")
                : mode === "history"
                  ? t("暂无有日期的居住记录", "No dated residences")
                  : !data.me
                    ? t("出发城市待确认", "Starting city unconfirmed")
                    : t("暂无目的地", "No destinations yet")}
          </p>
          <button
            type="button"
            className={css.control}
            onClick={() => (failure ? onShowList() : onAdd(mode === "possible" && !data.me ? "now" : mode))}
          >
            {failure
              ? t("显示城市列表", "Show city list")
              : mode === "history"
                ? t("从照片或记忆里找", "Find in photos or memories")
                : mode === "now" || !data.me
                  ? t("设置现居城市", "Set current city")
                  : t("添加目的地", "Add destination")}
          </button>
        </div>
      )}
      {cityZoom && (detailStatus === "offline" || detailStatus === "unavailable") && (
        <output className={css.mapNotice}>
          {t("离线底图", "Offline basemap")}
          {detailStatus === "unavailable" && (
            <button type="button" className={css.control} onClick={() => retryDetails.current?.()}>
              {t("重试城市细节", "Retry city details")}
            </button>
          )}
        </output>
      )}
      {!ready && !failure && (
        <output className={css.mapNotice}>{t("正在展开地图…", "Opening your map…")}</output>
      )}
      <fieldset className={css.stateTabs} aria-label={t("足迹状态", "Map states")}>
        {(
          [
            ["now", t("此刻", "Here")],
            ["history", t("来路", "Journey")],
            ["possible", t("可能", "Possibilities")],
          ] as const
        ).map(([id, label]) => (
          <button
            type="button"
            key={id}
            aria-pressed={mode === id}
            onClick={() => {
              cityPopup.current?.remove();
              onSelect(null);
              setMode(id);
            }}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <fieldset className={css.mapControls} aria-label={t("地图视野", "Map view")}>
        <button
          type="button"
          aria-label={t("放大", "Zoom in")}
          onClick={() => map.current?.zoomIn({ duration: animate() })}
        >
          +
        </button>
        <button
          type="button"
          aria-label={t("缩小", "Zoom out")}
          onClick={() => map.current?.zoomOut({ duration: animate() })}
        >
          −
        </button>
        <button type="button" className={css.listToggle} onClick={onShowList}>
          {t("城市列表", "City list")}
        </button>
      </fieldset>
    </section>
  );
}
