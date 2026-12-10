import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type LngLatLike, type Map as MLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Building, Scene, SimDamage, StatusRow } from "./types";
import { SIM_DAMAGE } from "./types";
import { addressLabel } from "./geo";

/**
 * תצוגת סימולציה / תרגיל בתלת-ממד (MapLibre GL).
 * - מבנים תלת-ממדיים (fill-extrusion) מאריחי וקטור של OpenFreeMap (גבהים מ-OSM),
 *   ואם האריחים לא זמינים – מבנים מורמים מנתוני הכתובות של המערכת.
 * - במוקד תרגיל: מבנה פגוע חרוך, מכתש וסימני הדף, טבעות רדיוס הרס,
 *   גלי הדף מתרחבים, ועמוד עשן עם גיצי אש (מערכת חלקיקים על Canvas).
 * נטען בטעינה עצלה (lazy) – לא מכביד על הממשק הרגיל.
 */

interface Props {
  buildings: Building[];
  scenes: Scene[];
  focusSceneId: string | null;
  inSceneIds: Set<string>;
  statusById: Map<string, StatusRow>;
  onBuildingClick(b: Building): void;
  onSceneClick(id: string): void;
  onClose(): void;
  /** מצב תרגיל פעיל – כותרת והודעת "אין זירת תרגיל" */
  drillMode?: boolean;
}

const SAT_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const OFM_URL = "https://tiles.openfreemap.org/planet";
const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
const HOLON: [number, number] = [34.7874, 32.0158];
const PITCH = 55;

/** פרמטרים לכל רמת נזק: רדיוסי הרס (מ'), עשן, מכתש */
const DAMAGE: Record<SimDamage, { zones: [number, number, number]; smoke: number; embers: number; rise: number; crater: number; scorch: number; heightFactor: number; color: string }> = {
  LIGHT: { zones: [20, 45, 75], smoke: 55, embers: 14, rise: 45, crater: 2.5, scorch: 11, heightFactor: 1, color: "#6b3322" },
  MEDIUM: { zones: [35, 75, 125], smoke: 105, embers: 38, rise: 85, crater: 4.5, scorch: 20, heightFactor: 0.86, color: "#3d130b" },
  SEVERE: { zones: [55, 115, 185], smoke: 165, embers: 80, rise: 140, crater: 7.5, scorch: 32, heightFactor: 0.55, color: "#1d0805" },
};
const ZONE_LABELS = ["אזור הרס / הריסות", "זכוכיות ורסיסים", "חסימת צירים"];
const ZONE_COLORS = ["#ef4444", "#f97316", "#facc15"];

const M_PER_DEG_LAT = 111320;
const offset = (lng: number, lat: number, dx: number, dy: number): [number, number] => [
  lng + dx / (M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)),
  lat + dy / M_PER_DEG_LAT,
];
const circleRing = (lng: number, lat: number, r: number, n = 64): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push(offset(lng, lat, Math.cos(a) * r, Math.sin(a) * r));
  }
  return out;
};
const square = (lng: number, lat: number, half: number): [number, number][] => [
  offset(lng, lat, -half, -half), offset(lng, lat, half, -half), offset(lng, lat, half, half), offset(lng, lat, -half, half), offset(lng, lat, -half, -half),
];
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

function pointInRing(x: number, y: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface Impact {
  sceneId: string;
  lng: number;
  lat: number;
  height: number; // גובה המבנה (מ')
  ring: [number, number][]; // טביעת רגל
  featureId?: string | number;
  level: SimDamage;
  createdAt: number;
}

interface Particle {
  x: number; // מ' מזרחה מהמוקד
  y: number; // מ' צפונה
  z: number; // מ' מעל הקרקע
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  kind: 0 | 1; // 0 עשן, 1 גץ
  seed: number;
}

export default function Sim3DView(p: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const mapDiv = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const propsRef = useRef(p);
  propsRef.current = p;
  const impactsRef = useRef<Impact[]>([]);
  const particlesRef = useRef<Map<string, Particle[]>>(new Map());
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const orbitRef = useRef(false);
  const seenScenes = useRef<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState(false);

  const drills = p.scenes.filter((s) => s.isDrill);

  /* ---------- יצירת המפה ---------- */
  useEffect(() => {
    if (!mapDiv.current) return;
    let map: MLMap;
    try {
      map = new maplibregl.Map({
        container: mapDiv.current,
        style: {
          version: 8,
          glyphs: GLYPHS,
          sources: {
            sat: { type: "raster", tiles: [SAT_URL], tileSize: 256, maxzoom: 19, attribution: "תצ\"א: Esri, Maxar" },
            ofm: { type: "vector", url: OFM_URL, attribution: "OpenFreeMap © OpenMapTiles © OSM" },
          },
          layers: [
            { id: "bg", type: "background", paint: { "background-color": "#111827" } },
            { id: "sat", type: "raster", source: "sat", paint: { "raster-brightness-max": 0.72, "raster-saturation": -0.25 } },
          ],
        },
        center: HOLON,
        zoom: 15.5,
        pitch: PITCH,
        bearing: -20,
        maxPitch: 75,
        attributionControl: { compact: true },
        canvasContextAttributes: { antialias: true },
      });
    } catch {
      setError("הדפדפן אינו תומך בתצוגת תלת-ממד (WebGL)");
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-left");

    // אריחי המבנים לא זמינים – מעבר למבנים מורמים מנתוני המערכת
    map.on("error", (e: any) => {
      if (e?.sourceId === "ofm" || String(e?.error?.message ?? "").includes("openfreemap")) setFallback(true);
    });

    const stopOrbit = () => (orbitRef.current = false);
    map.on("mousedown", stopOrbit);
    map.on("touchstart", stopOrbit);
    map.on("wheel", stopOrbit);

    map.on("load", () => {
      const empty = fc([]);
      for (const id of ["zones", "scorch", "sector", "impact", "dots", "fallback"]) map.addSource(id, { type: "geojson", data: empty });

      map.addLayer({ id: "zones-fill", type: "fill", source: "zones", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.1 } });
      map.addLayer({
        id: "scorch-fill", type: "fill", source: "scorch",
        paint: { "fill-color": ["get", "color"], "fill-opacity": ["get", "opacity"] },
      });
      map.addLayer({
        id: "sector-line", type: "line", source: "sector",
        paint: { "line-color": ["get", "color"], "line-width": 2.5, "line-dasharray": [3, 2], "line-opacity": 0.9 },
      });
      map.addLayer({
        id: "zones-line", type: "line", source: "zones",
        paint: { "line-color": ["get", "color"], "line-width": 2, "line-opacity": 0.85, "line-dasharray": [2, 1.5] },
      });
      map.addLayer({
        id: "bld3d", type: "fill-extrusion", source: "ofm", "source-layer": "building", minzoom: 13,
        paint: {
          "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 10], 0, "#8b96a8", 40, "#c3cad6"],
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 10],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.88,
          "fill-extrusion-vertical-gradient": true,
        },
      });
      map.addLayer({
        id: "bld-fallback", type: "fill-extrusion", source: "fallback",
        paint: {
          "fill-extrusion-color": "#9aa5b6", "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.85, "fill-extrusion-vertical-gradient": true,
        },
      });
      map.addLayer({
        id: "impact-ext", type: "fill-extrusion", source: "impact",
        paint: {
          "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.97, "fill-extrusion-vertical-gradient": true,
        },
      });
      map.addLayer({
        id: "dots", type: "circle", source: "dots",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 4, 18, 9],
          "circle-color": ["get", "color"], "circle-stroke-color": "#0b0f19", "circle-stroke-width": 1.5,
          "circle-pitch-alignment": "viewport",
        },
      });
      map.addLayer({
        id: "dots-label", type: "symbol", source: "dots", minzoom: 16.5,
        layout: { "text-field": ["get", "num"], "text-size": 11, "text-font": ["Noto Sans Bold"], "text-allow-overlap": false },
        paint: { "text-color": "#0b0f19" },
      });

      map.on("click", "dots", (e) => {
        const id = e.features?.[0]?.properties?.id;
        const b = propsRef.current.buildings.find((x) => x.id === id);
        if (b) propsRef.current.onBuildingClick(b);
      });
      map.on("click", "impact-ext", (e) => {
        const sid = e.features?.[0]?.properties?.sceneId;
        if (sid) propsRef.current.onSceneClick(sid);
      });
      for (const l of ["dots", "impact-ext"]) {
        map.on("mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", l, () => (map.getCanvas().style.cursor = ""));
      }
      // טביעת הרגל של המבנה הפגוע מתעדכנת כשאריחי המבנים נטענים
      map.on("idle", () => resolveImpacts());
      setReady(true);
    });

    return () => {
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- מבני גיבוי מנתוני המערכת ---------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !fallback) return;
    map.setLayoutProperty("bld3d", "visibility", "none");
    const feats: GeoJSON.Feature[] = p.buildings.map((b) => ({
      type: "Feature",
      properties: { h: b.levels ? Math.max(3, b.levels * 3.2) : 12 },
      geometry: { type: "Polygon", coordinates: [square(b.lng, b.lat, 7)] },
    }));
    (map.getSource("fallback") as GeoJSONSource).setData(fc(feats));
  }, [ready, fallback, p.buildings]);

  /* ---------- מבנה פגוע: טביעת רגל וגובה ---------- */
  const resolveImpacts = () => {
    const map = mapRef.current;
    if (!map) return;
    const { scenes, buildings } = propsRef.current;
    const byId = new Map(buildings.map((b) => [b.id, b]));
    const prev = new Map(impactsRef.current.map((i) => [i.sceneId, i]));
    let tileFeats: maplibregl.GeoJSONFeature[] | null = null;
    const out: Impact[] = [];
    for (const s of scenes.filter((x) => x.isDrill)) {
      const b = s.simBuildingId ? byId.get(s.simBuildingId) : undefined;
      const lng = b?.lng ?? s.centerLng;
      const lat = b?.lat ?? s.centerLat;
      const level = s.simDamage ?? "MEDIUM";
      const old = prev.get(s.id);
      if (old && old.featureId !== undefined && old.lng === lng && old.lat === lat) {
        out.push({ ...old, level });
        continue;
      }
      let imp: Impact = {
        sceneId: s.id, lng, lat, level, createdAt: new Date(s.createdAt).getTime(),
        height: b?.levels ? b.levels * 3.2 : 12, ring: square(lng, lat, 7.5),
      };
      if (!fallback && map.getSource("ofm")) {
        tileFeats ??= map.querySourceFeatures("ofm", { sourceLayer: "building" });
        let best: { f: maplibregl.GeoJSONFeature; ring: number[][]; d: number } | null = null;
        for (const f of tileFeats!) {
          const g = f.geometry;
          const rings = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
          for (const poly of rings) {
            const ring = poly[0] as number[][];
            if (pointInRing(lng, lat, ring)) {
              best = { f, ring, d: 0 };
              break;
            }
            const cx = ring.reduce((a, c) => a + c[0], 0) / ring.length;
            const cy = ring.reduce((a, c) => a + c[1], 0) / ring.length;
            const d = Math.hypot((cx - lng) * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180), (cy - lat) * M_PER_DEG_LAT);
            if (d < 25 && (!best || d < best.d)) best = { f, ring, d };
          }
          if (best?.d === 0) break;
        }
        if (best) {
          const h = Number(best.f.properties?.render_height) || imp.height;
          imp = { ...imp, ring: best.ring as [number, number][], height: h, featureId: best.f.id ?? undefined };
        }
      }
      out.push(imp);
    }
    const changed =
      out.length !== impactsRef.current.length ||
      out.some((o, i) => {
        const q = impactsRef.current[i];
        return !q || q.sceneId !== o.sceneId || q.featureId !== o.featureId || q.level !== o.level || q.ring !== o.ring;
      });
    impactsRef.current = out;
    if (changed) drawStatic();
  };

  /* ---------- שכבות סטטיות: גזרות, אזורי הרס, מכתש, מבנה פגוע, נקודות סטטוס ---------- */
  const drawStatic = () => {
    const map = mapRef.current;
    if (!map || !map.getSource("zones")) return;
    const { scenes } = propsRef.current;
    const zones: GeoJSON.Feature[] = [];
    const scorch: GeoJSON.Feature[] = [];
    const sector: GeoJSON.Feature[] = [];
    const impact: GeoJSON.Feature[] = [];
    for (const s of scenes) {
      if (s.radius)
        sector.push({
          type: "Feature",
          properties: { color: s.clearedAt ? "#22c55e" : s.forceStatus === "NONE" ? "#ef4444" : "#38bdf8" },
          geometry: { type: "LineString", coordinates: circleRing(s.centerLng, s.centerLat, s.radius, 96) },
        });
    }
    for (const imp of impactsRef.current) {
      const d = DAMAGE[imp.level];
      d.zones.forEach((r, i) =>
        zones.push({
          type: "Feature",
          properties: { color: ZONE_COLORS[i] },
          geometry: { type: "Polygon", coordinates: [circleRing(imp.lng, imp.lat, r)] },
        })
      );
      // סימני הדף (חריכה) ומכתש
      scorch.push(
        { type: "Feature", properties: { color: "#000000", opacity: 0.45 }, geometry: { type: "Polygon", coordinates: [circleRing(imp.lng, imp.lat, d.scorch * 1.6, 40)] } },
        { type: "Feature", properties: { color: "#140a06", opacity: 0.6 }, geometry: { type: "Polygon", coordinates: [circleRing(imp.lng, imp.lat, d.scorch, 40)] } },
        { type: "Feature", properties: { color: "#5b3a22", opacity: 0.9 }, geometry: { type: "Polygon", coordinates: [circleRing(...offset(imp.lng, imp.lat, d.scorch * 0.55, -d.scorch * 0.2), d.crater * 1.35, 28)] } },
        { type: "Feature", properties: { color: "#0d0705", opacity: 0.95 }, geometry: { type: "Polygon", coordinates: [circleRing(...offset(imp.lng, imp.lat, d.scorch * 0.55, -d.scorch * 0.2), d.crater, 28)] } }
      );
      impact.push({
        type: "Feature",
        properties: { sceneId: imp.sceneId, color: d.color, h: Math.max(3, imp.height * d.heightFactor) },
        geometry: { type: "Polygon", coordinates: [imp.ring] },
      });
    }
    (map.getSource("zones") as GeoJSONSource).setData(fc(zones));
    (map.getSource("scorch") as GeoJSONSource).setData(fc(scorch));
    (map.getSource("sector") as GeoJSONSource).setData(fc(sector));
    (map.getSource("impact") as GeoJSONSource).setData(fc(impact));
    // הסתרת המבנה המקורי מתחת למבנה הפגוע
    const ids = impactsRef.current.map((i) => i.featureId).filter((x) => x !== undefined);
    map.setFilter("bld3d", ids.length ? ["!", ["in", ["id"], ["literal", ids]]] : null);
    drawMarkers();
  };

  /* ---------- סמני מוקד ותוויות אזורי הרס (HTML – עברית תקינה) ---------- */
  const drawMarkers = () => {
    const map = mapRef.current;
    if (!map) return;
    for (const m of markersRef.current) m.remove();
    markersRef.current = [];
    const { scenes } = propsRef.current;
    for (const s of scenes) {
      const el = document.createElement("div");
      const hot = !s.clearedAt && s.forceStatus === "NONE";
      el.className = `fall-pin ${s.clearedAt ? "cleared" : hot ? "hot" : ""} pin3d`;
      el.innerHTML = `<span>${s.isDrill ? "🧪" : s.clearedAt ? "✅" : "💥"}</span><div><b></b><em></em></div>`;
      el.querySelector("b")!.textContent = s.address ?? s.name;
      el.querySelector("em")!.textContent = s.isDrill
        ? `תרגיל · ${SIM_DAMAGE.find((d) => d.key === (s.simDamage ?? "MEDIUM"))!.label}`
        : hot ? "זירה חמה – ללא כוח" : "";
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        propsRef.current.onSceneClick(s.id);
      });
      const imp = impactsRef.current.find((i) => i.sceneId === s.id);
      const at: LngLatLike = imp ? [imp.lng, imp.lat] : [s.centerLng, s.centerLat];
      markersRef.current.push(new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -6] }).setLngLat(at).addTo(map));
    }
    for (const imp of impactsRef.current) {
      DAMAGE[imp.level].zones.forEach((r, i) => {
        const el = document.createElement("div");
        el.className = "zone-label";
        el.style.borderColor = ZONE_COLORS[i];
        el.textContent = `${ZONE_LABELS[i]} · ${r} מ'`;
        markersRef.current.push(
          new maplibregl.Marker({ element: el, pitchAlignment: "map", rotationAlignment: "map" })
            .setLngLat(offset(imp.lng, imp.lat, 0, -r))
            .addTo(map)
        );
      });
    }
  };

  /* ---------- נקודות סטטוס מבנים בגזרות ---------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const feats: GeoJSON.Feature[] = [];
    for (const b of p.buildings) {
      if (!p.inSceneIds.has(b.id)) continue;
      const st = p.statusById.get(b.id)?.status;
      feats.push({
        type: "Feature",
        properties: { id: b.id, num: b.houseNumber ?? "", color: st === "DAMAGE" ? "#ef4444" : st === "CLEAR" ? "#22c55e" : "#facc15" },
        geometry: { type: "Point", coordinates: [b.lng, b.lat] },
      });
    }
    (map.getSource("dots") as GeoJSONSource).setData(fc(feats));
  }, [ready, p.buildings, p.inSceneIds, p.statusById]);

  /* ---------- שינוי זירות / רמת נזק ---------- */
  const sceneKey = p.scenes.map((s) => `${s.id}:${s.simDamage}:${s.forceStatus}:${s.clearedAt}:${s.radius}:${s.simBuildingId}`).join("|");
  useEffect(() => {
    if (!ready) return;
    resolveImpacts();
    drawStatic();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sceneKey, fallback]);

  /* ---------- טיסה למוקד: Tilt 55° ו-bearing מסתובב ---------- */
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const target = p.scenes.find((s) => s.id === p.focusSceneId) ?? drills[drills.length - 1] ?? null;
    if (!target) return;
    const fresh = Date.now() - new Date(target.createdAt).getTime() < 20000 && !seenScenes.current.has(target.id);
    seenScenes.current.add(target.id);
    const b = target.simBuildingId ? p.buildings.find((x) => x.id === target.simBuildingId) : undefined;
    map.flyTo({
      center: [b?.lng ?? target.centerLng, b?.lat ?? target.centerLat],
      zoom: 17.2, pitch: PITCH, bearing: -35, duration: 2600, essential: true,
    });
    orbitRef.current = false;
    map.once("moveend", () => {
      orbitRef.current = true;
      if (fresh && target.isDrill) blast(target.id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, p.focusSceneId, drills.length]);

  /* ---------- אנימציית הדף ראשונית ---------- */
  const blastRef = useRef<{ sceneId: string; t0: number } | null>(null);
  const blast = (sceneId: string) => {
    blastRef.current = { sceneId, t0: performance.now() };
    const w = wrapRef.current;
    if (w) {
      w.classList.remove("shake");
      void w.offsetWidth;
      w.classList.add("shake");
    }
  };

  /* ---------- לולאת אנימציה: עשן, אש, גלי הדף, סיבוב מצלמה ---------- */
  useEffect(() => {
    const map = mapRef.current;
    const cv = canvasRef.current;
    if (!ready || !map || !cv) return;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // ספרייטים מוכנים מראש (גרדיאנט אחד לכל גוון) – הרבה יותר מהיר מגרדיאנט לכל חלקיק בכל פריים
    const SHADES = [30, 48, 66, 84, 100];
    const smokeSprites = SHADES.map((c) => {
      const sc = document.createElement("canvas");
      sc.width = sc.height = 64;
      const g2 = sc.getContext("2d")!;
      const gr = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, `rgba(${c},${c},${c + 4},1)`);
      gr.addColorStop(0.55, `rgba(${c},${c},${c},0.55)`);
      gr.addColorStop(1, `rgba(${c},${c},${c},0)`);
      g2.fillStyle = gr;
      g2.fillRect(0, 0, 64, 64);
      return sc;
    });

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (orbitRef.current) map.setBearing(map.getBearing() + dt * 3.2);

      const pitch = (map.getPitch() * Math.PI) / 180;
      const vis = Math.max(Math.sin(pitch), 0.38);
      const zoom = map.getZoom();
      const t = now / 1000;

      for (const imp of impactsRef.current) {
        const d = DAMAGE[imp.level];
        const mpp = (40075016.686 * Math.cos((imp.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
        const base = map.project([imp.lng, imp.lat]);
        if (base.x < -400 || base.x > w + 400 || base.y < -400 || base.y > h + 600) continue;
        const topH = Math.max(3, imp.height * d.heightFactor);
        // נקודה תלת-ממדית (מ') → פיקסלים: הזזה על הקרקע + הרמה אנכית
        const toScreen = (x: number, y: number, z: number) => {
          const g = map.project(offset(imp.lng, imp.lat, x, y));
          return { x: g.x, y: g.y - (z / mpp) * vis };
        };

        // --- גלי הדף: פעימה כל 3.6 שניות, שלוש טבעות ---
        const maxR = d.zones[2] * 1.05;
        for (let k = 0; k < 3; k++) {
          const ph = ((t - k * 0.35) % 3.6) / 2.4;
          if (ph < 0 || ph > 1) continue;
          const r = maxR * (1 - (1 - ph) ** 3);
          ctx.beginPath();
          for (let i = 0; i <= 48; i++) {
            const a = (i / 48) * Math.PI * 2;
            const s = map.project(offset(imp.lng, imp.lat, Math.cos(a) * r, Math.sin(a) * r));
            if (i === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          }
          ctx.strokeStyle = `rgba(255,${170 - k * 40},60,${(1 - ph) * 0.75})`;
          ctx.lineWidth = 3 - k * 0.7;
          ctx.stroke();
        }

        // --- הדף ראשוני: הבזק + טבעת מהירה ---
        const bl = blastRef.current;
        if (bl && bl.sceneId === imp.sceneId) {
          const e = Math.max(0, (now - bl.t0) / 1000);
          if (e > 2.2) blastRef.current = null;
          else {
            const flashR = Math.max(1, (d.zones[1] / mpp) * Math.min(1, e * 3));
            const g = ctx.createRadialGradient(base.x, base.y - (topH / mpp) * vis * 0.5, 0, base.x, base.y, flashR);
            const a = Math.max(0, 1 - e / 1.1);
            g.addColorStop(0, `rgba(255,255,230,${a})`);
            g.addColorStop(0.35, `rgba(255,170,60,${a * 0.8})`);
            g.addColorStop(1, "rgba(255,80,0,0)");
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(base.x, base.y, flashR, 0, Math.PI * 2);
            ctx.fill();
            const rr = d.zones[2] * 1.4 * Math.min(1, e / 1.4);
            ctx.beginPath();
            for (let i = 0; i <= 48; i++) {
              const ang = (i / 48) * Math.PI * 2;
              const s = map.project(offset(imp.lng, imp.lat, Math.cos(ang) * rr, Math.sin(ang) * rr));
              if (i === 0) ctx.moveTo(s.x, s.y);
              else ctx.lineTo(s.x, s.y);
            }
            ctx.strokeStyle = `rgba(255,240,200,${Math.max(0, 1 - e / 1.6)})`;
            ctx.lineWidth = 5;
            ctx.stroke();
          }
        }

        // --- חלקיקים: עשן ואש ---
        let parts = particlesRef.current.get(imp.sceneId);
        if (!parts) particlesRef.current.set(imp.sceneId, (parts = []));
        const wantSmoke = d.smoke;
        const wantEmbers = d.embers;
        let smoke = 0;
        let embers = 0;
        for (const q of parts) q.kind === 0 ? smoke++ : embers++;
        const spawn = (kind: 0 | 1) => {
          const r = Math.sqrt(Math.random()) * 4;
          const a = Math.random() * Math.PI * 2;
          parts!.push({
            x: Math.cos(a) * r, y: Math.sin(a) * r, z: topH,
            vx: (Math.random() - 0.5) * (kind ? 3 : 1.2), vy: (Math.random() - 0.5) * (kind ? 3 : 1.2),
            vz: kind ? 9 + Math.random() * 14 : d.rise / 9 + Math.random() * 3,
            age: 0, life: kind ? 1 + Math.random() * 1.6 : 6 + Math.random() * 4,
            size: kind ? 0.5 + Math.random() * 0.7 : 4 + Math.random() * 4, kind, seed: Math.random() * 10,
          });
        };
        for (let i = 0; i < 4 && smoke < wantSmoke; i++, smoke++) spawn(0);
        for (let i = 0; i < 3 && embers < wantEmbers; i++, embers++) spawn(1);

        // זוהר אש בראש המבנה
        const top = toScreen(0, 0, topH);
        const glowR = Math.max(10, (d.scorch * 0.6) / mpp);
        const flick = 0.75 + Math.sin(t * 17 + imp.lat) * 0.12 + Math.random() * 0.08;
        const gl = ctx.createRadialGradient(top.x, top.y, 0, top.x, top.y, glowR);
        gl.addColorStop(0, `rgba(255,200,90,${0.85 * flick})`);
        gl.addColorStop(0.4, `rgba(255,110,20,${0.55 * flick})`);
        gl.addColorStop(1, "rgba(200,40,0,0)");
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = gl;
        ctx.beginPath();
        ctx.arc(top.x, top.y, glowR, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";

        // עדכון וציור (עשן תחילה, גיצים מעל)
        const wind = 1.6; // מ'/ש' מזרחה
        for (let i = parts.length - 1; i >= 0; i--) {
          const q = parts[i];
          q.age += dt;
          if (q.age > q.life || q.z - topH > d.rise * 1.6) {
            parts.splice(i, 1);
            continue;
          }
          if (q.kind === 0) {
            q.vx += (wind - q.vx) * dt * 0.25 + Math.sin(t + q.seed) * dt * 0.6;
            q.vz *= 1 - dt * 0.06;
            q.size += dt * (2.2 + d.rise / 60);
          } else {
            q.vz -= dt * 4;
            q.vx += Math.sin(t * 6 + q.seed) * dt * 2;
          }
          q.x += q.vx * dt;
          q.y += q.vy * dt;
          q.z += q.vz * dt;
        }
        for (const q of parts) {
          if (q.kind !== 0) continue;
          const s = toScreen(q.x, q.y, q.z);
          const r = Math.max(1, q.size / mpp);
          const life = q.age / q.life;
          ctx.globalAlpha = Math.max(0, Math.min(1, q.age * 2) * (1 - life) * 0.6);
          ctx.drawImage(smokeSprites[Math.min(SHADES.length - 1, Math.floor(life * SHADES.length))], s.x - r, s.y - r, r * 2, r * 2);
        }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "lighter";
        for (const q of parts) {
          if (q.kind !== 1) continue;
          const s = toScreen(q.x, q.y, q.z);
          const a = (1 - q.age / q.life) * (0.6 + Math.random() * 0.4);
          ctx.fillStyle = `rgba(255,${150 + Math.round(Math.random() * 80)},40,${a})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, Math.max(1.2, q.size / mpp), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalCompositeOperation = "source-over";
      }
      // ניקוי חלקיקים של זירות שנסגרו
      for (const k of particlesRef.current.keys()) if (!impactsRef.current.some((i) => i.sceneId === k)) particlesRef.current.delete(k);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  const focusLabel = (() => {
    const s = p.scenes.find((x) => x.id === p.focusSceneId) ?? drills[drills.length - 1];
    if (!s) return null;
    const b = s.simBuildingId ? p.buildings.find((x) => x.id === s.simBuildingId) : undefined;
    return { s, b };
  })();

  return (
    <div className="sim3d" ref={wrapRef}>
      <div ref={mapDiv} className="sim3d-map" />
      <canvas ref={canvasRef} className="sim3d-fx" />
      <div className="sim3d-head">
        <span>🧊 תצוגת תלת-ממד{p.drillMode ? " – הדמיית תרגיל" : ""}</span>
        <button onClick={p.onClose}>✕ חזרה למפה</button>
      </div>
      {focusLabel?.s.isDrill && (
        <button className="sim3d-info" onClick={() => p.onSceneClick(focusLabel.s.id)}>
          <b>🧪 {focusLabel.b ? addressLabel(focusLabel.b) : focusLabel.s.address ?? focusLabel.s.name}</b>
          <small>{SIM_DAMAGE.find((d) => d.key === (focusLabel.s.simDamage ?? "MEDIUM"))!.label}</small>
          <small>רדיוס הרס {DAMAGE[focusLabel.s.simDamage ?? "MEDIUM"].zones.join(" / ")} מ' · לחיצה לכרטיס</small>
        </button>
      )}
      {p.drillMode && drills.length === 0 && <div className="sim3d-empty">אין עדיין זירת תרגיל – פתח נפילה כדי לראות הדמיה</div>}
      {fallback && <div className="sim3d-note">אריחי המבנים התלת-ממדיים אינם זמינים – מוצגים מבנים משוערים מנתוני הכתובות</div>}
      {error && <div className="sim3d-empty">{error}</div>}
    </div>
  );
}
