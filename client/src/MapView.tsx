import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Building, Scene, StatusRow } from "./types";
import { CLEARANCE_TEXT, hotLabel } from "./types";
import { HOLON_CENTER, addressLabel, convexHull, fmtTime } from "./geo";

// הגנה: Leaflet עלול לבצע ציור מתוזמן (requestAnimationFrame) על canvas שכבר הוסר כשהמפה נסגרת
// באמצע עדכון (למשל מכשיר שטח שהוצא ע"י החפ"ק). מדלגים על ציור כשאין הקשר ציור.
{
  const proto = L.Canvas.prototype as unknown as { _redraw(): void; _ctx?: CanvasRenderingContext2D };
  const orig = proto._redraw;
  proto._redraw = function (this: typeof proto) {
    if (!this._ctx) return;
    orig.call(this);
  };
}

export type BaseLayer = "sat" | "street";

export interface MapHandle {
  flyTo(lat: number, lng: number, zoom?: number): void;
  fitScene(scene: Scene): void;
  fitPoints(points: { lat: number; lng: number }[]): void;
  getCenter(): { lat: number; lng: number };
  locate(): void;
  highlight(b: Building): void;
}

export interface DraftSector {
  lat: number;
  lng: number;
  radius: number | null;
  streets: string[];
}

interface Props {
  buildings: Building[];
  scenes: Scene[];
  focusSceneId: string | null;
  inSceneIds: Set<string>; // כל המבנים שבגזרות הסריקה
  extIds?: Set<string>; // הרחבת שטח – נוספו ע"י כוחות בשטח
  serials?: Map<string, number>; // #1, #2… למבנים ללא מספר בית בגזרות
  statusById: Map<string, StatusRow>;
  baseLayer: BaseLayer;
  showLabelsOverlay: boolean;
  draft: DraftSector | null;
  pickMode: boolean;
  onBuildingClick(b: Building): void;
  onLongPress(lat: number, lng: number): void;
  onMapClick(lat: number, lng: number): void;
  onSceneClick(id: string): void;
  onGpsError(msg: string): void;
}

const LABEL_ZOOM = 16; // מזום זה: מספר בית קבוע על כל מבנה בגזרת הסריקה
const OUT_LABEL_ZOOM = 18; // מבנים מחוץ לגזרות – מספר בית רק בזום קרוב
const ALL_LABELS_ZOOM = 19; // מזום זה – תווית לכל מבנה בגזרה גם אם יש חפיפה
const STREET_LABEL_ZOOM = 17;
const MAX_LABELS = 900;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const MapView = forwardRef<MapHandle, Props>(function MapView(props, ref) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  /** מפה מוסתרת (גודל 0) – Leaflet מחשב NaN; פעולות מיקוד נדחות עד שהמפה מוצגת */
  const pendingRef = useRef<(() => void) | null>(null);
  const isHidden = () => {
    const el = divRef.current;
    return !!el && (el.clientWidth === 0 || el.clientHeight === 0);
  };
  const propsRef = useRef(props);
  propsRef.current = props;

  const layers = useRef<{
    sat?: L.TileLayer;
    street?: L.TileLayer;
    labels?: L.TileLayer;
    buildings?: L.LayerGroup;
    streetNames?: L.LayerGroup;
    scenes?: L.LayerGroup;
    draft?: L.LayerGroup;
    me?: L.LayerGroup;
    highlight?: L.LayerGroup;
    canvas?: L.Canvas;
  }>({});
  const rafRef = useRef<number>(0);
  const watchRef = useRef<number | null>(null);
  const followNextFix = useRef(false);

  /* ---------- יצירת המפה ---------- */
  useEffect(() => {
    if (!divRef.current) return;
    const map = L.map(divRef.current, {
      center: HOLON_CENTER,
      zoom: 15,
      maxZoom: 21,
      minZoom: 12,
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      tapHold: true,
    } as L.MapOptions);
    mapRef.current = map;
    L.control.zoom({ position: "topleft" }).addTo(map);
    map.attributionControl.setPrefix(false);

    const l = layers.current;
    l.sat = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { maxNativeZoom: 19, maxZoom: 21, attribution: "תצ\"א: Esri, Maxar, Earthstar Geographics" }
    );
    l.street = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxNativeZoom: 19,
      maxZoom: 21,
      attribution: "&copy; תורמי OpenStreetMap",
    });
    l.labels = L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png", {
      subdomains: "abcd",
      maxNativeZoom: 20,
      maxZoom: 21,
      pane: "overlayPane",
      attribution: "&copy; CARTO",
      opacity: 0.95,
    });
    l.canvas = L.canvas({ tolerance: 10 });
    l.scenes = L.layerGroup().addTo(map);
    l.draft = L.layerGroup().addTo(map);
    l.buildings = L.layerGroup().addTo(map);
    l.streetNames = L.layerGroup().addTo(map);
    l.highlight = L.layerGroup().addTo(map);
    l.me = L.layerGroup().addTo(map);

    const schedule = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(renderBuildings);
    };
    map.on("moveend zoomend", schedule);
    const zoomClass = () => divRef.current?.classList.toggle("z-hi", map.getZoom() >= 17);
    map.on("zoomend", zoomClass);
    zoomClass();
    map.on("click", (e: L.LeafletMouseEvent) => {
      propsRef.current.onMapClick(e.latlng.lat, e.latlng.lng);
    });
    map.on("contextmenu", (e: L.LeafletMouseEvent) => {
      propsRef.current.onLongPress(e.latlng.lat, e.latlng.lng);
    });
    // המפה מוסתרת בתצוגת רשימה – לעדכן גודל כשהיא חוזרת להופיע
    const ro = new ResizeObserver(() => {
      map.invalidateSize();
      // פעולת מיקוד שהתבקשה כשהמפה הייתה מוסתרת (לשונית אחרת במובייל) – מבוצעת עכשיו
      if (pendingRef.current && !isHidden()) {
        const fn = pendingRef.current;
        pendingRef.current = null;
        setTimeout(fn, 30);
      }
    });
    ro.observe(divRef.current);

    return () => {
      ro.disconnect();
      if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current);
      // עצירת אנימציות לפני הסרה (למשל יציאה למסך הרישום באמצע מעבר זום) – מונע ציור על canvas שכבר הוסר
      cancelAnimationFrame(rafRef.current);
      map.stop();
      map.off();
      for (const g of [l.scenes, l.draft, l.buildings, l.streetNames, l.highlight, l.me]) g?.clearLayers();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- שכבות רקע ---------- */
  useEffect(() => {
    const map = mapRef.current;
    const l = layers.current;
    if (!map || !l.sat || !l.street || !l.labels) return;
    if (props.baseLayer === "sat") {
      map.removeLayer(l.street);
      l.sat.addTo(map);
      if (props.showLabelsOverlay) l.labels.addTo(map);
      else map.removeLayer(l.labels);
    } else {
      map.removeLayer(l.sat);
      map.removeLayer(l.labels);
      l.street.addTo(map);
    }
    divRef.current?.classList.toggle("map-sat", props.baseLayer === "sat");
  }, [props.baseLayer, props.showLabelsOverlay]);

  /* ---------- ציור בניינים ותוויות ---------- */
  function renderBuildings() {
    const map = mapRef.current;
    const l = layers.current;
    if (!map || !l.buildings || !l.streetNames) return;
    const p = propsRef.current;
    l.buildings.clearLayers();
    l.streetNames.clearLayers();
    const zoom = map.getZoom();
    const bounds = map.getBounds().pad(0.15);
    const visible: Building[] = [];
    for (const b of p.buildings) if (bounds.contains([b.lat, b.lng])) visible.push(b);

    const visibleIn = visible.reduce((n, b) => n + (p.inSceneIds.has(b.id) ? 1 : 0), 0);
    const useLabels = zoom >= LABEL_ZOOM && visibleIn <= MAX_LABELS;
    const dotStyle = (st: StatusRow | undefined, inScene: boolean): L.CircleMarkerOptions => {
      const color = st?.status === "DAMAGE" ? "#ef4444" : st?.status === "CLEAR" ? "#22c55e" : inScene ? "#facc15" : "#9ca3af";
      const strong = !!st?.status || inScene;
      return {
        renderer: l.canvas,
        radius: st?.status ? (zoom >= 16 ? 7 : 5) : inScene ? 5 : zoom >= 17 ? 4 : 3,
        color: strong ? "#111827" : "#374151",
        weight: strong ? 1.5 : 0.5,
        fillColor: color,
        fillOpacity: strong ? 0.95 : 0.4,
      };
    };

    if (useLabels) {
      // סדר עדיפויות: חריגים, סטטוסים, בתוך הזירה, השאר. מניעת התנגשויות בתוויות שמחוץ לזירה.
      const rank = (b: Building) => {
        if (!p.inSceneIds.has(b.id)) return 3;
        const st = p.statusById.get(b.id)?.status;
        // עדיפות לתווית: נפילה ודאית, ממתין לסריקה, נסרק
        return st === "DAMAGE" ? 0 : st === "CLEAR" ? 2 : 1;
      };
      visible.sort((a, b) => rank(a) - rank(b));
      const placedPills: L.Point[] = [];
      const occupied = (pt: L.Point) => placedPills.some((q) => Math.abs(q.x - pt.x) < 30 && Math.abs(q.y - pt.y) < 22);
      const take = (pt: L.Point) => placedPills.push(pt);

      for (const b of visible) {
        const inScene = p.inSceneIds.has(b.id);
        const st = inScene ? p.statusById.get(b.id) : undefined;
        const important = inScene;
        const pt = map.latLngToContainerPoint([b.lat, b.lng]);
        // בגזרה: תווית קבועה עם מספר הבית; בזום בינוני – רק במקום פנוי (השאר נקודה צבעונית לחיצה)
        const pill = important ? zoom >= ALL_LABELS_ZOOM || st?.status === "DAMAGE" || !occupied(pt) : (zoom >= OUT_LABEL_ZOOM && !!b.houseNumber && !occupied(pt) && visible.length <= MAX_LABELS);
        if (!pill) {
          const m = L.circleMarker([b.lat, b.lng], dotStyle(st, inScene));
          m.on("click", () => propsRef.current.onBuildingClick(b));
          l.buildings.addLayer(m);
          continue;
        }
        take(pt);
        const cls = [
          "bm",
          st?.status ? `bm-${st.status}` : "bm-NONE",
          inScene ? "bm-in" : "bm-out",
          b.houseNumber ? "" : "bm-noaddr",
          st?.pending ? "bm-pending" : "",
          p.extIds?.has(b.id) ? "bm-ext" : "",
        ].join(" ");
        // מספר הבית (או #n למבנה ללא מספר) + ✓ נסרק / ! נפילה ודאית
        const serial = !b.houseNumber && inScene ? p.serials?.get(b.id) : undefined;
        const mark = st?.status === "CLEAR" ? `<i class="bm-mk">✓</i>` : st?.status === "DAMAGE" ? `<i class="bm-mk">!</i>` : "";
        const text = b.houseNumber ? esc(b.houseNumber) + mark : serial ? `#${serial}${mark}` : mark;
        const cls2 = serial ? cls.replace("bm-noaddr", "bm-serial") : cls;
        const marker = L.marker([b.lat, b.lng], {
          icon: L.divIcon({ className: "bm-wrap", html: `<div class="${cls2}">${text}</div>`, iconSize: [0, 0] }),
          keyboard: false,
          title: `${addressLabel(b)}${p.extIds?.has(b.id) ? " · ➕ הרחבת שטח" : ""}${inScene ? " · " + (st?.status === "CLEAR" ? "נסרק - אין נפילה" : st?.status === "DAMAGE" ? "נפילה ודאית" : "ממתין לסריקה") : ""}`,
          zIndexOffset: st?.status === "DAMAGE" ? 1000 : inScene ? 500 : 0,
        });
        marker.on("click", () => propsRef.current.onBuildingClick(b));
        l.buildings.addLayer(marker);
      }
    } else {
      const showAll = zoom >= 16;
      for (const b of visible) {
        const inScene = p.inSceneIds.has(b.id);
        const st = inScene ? p.statusById.get(b.id) : undefined;
        if (!showAll && !inScene) continue;
        if (st?.status === "DAMAGE") {
          // נפילה ודאית – סמן אדום מהבהב גם בזום רחוק
          const fm = L.marker([b.lat, b.lng], {
            icon: L.divIcon({ className: "bm-wrap", html: `<div class="bm bm-DAMAGE bm-in bm-noaddr"></div>`, iconSize: [0, 0] }),
            keyboard: false,
            title: addressLabel(b),
            zIndexOffset: 1000,
          });
          fm.on("click", () => propsRef.current.onBuildingClick(b));
          l.buildings.addLayer(fm);
          continue;
        }
        const m = L.circleMarker([b.lat, b.lng], dotStyle(st, inScene));
        m.on("click", () => propsRef.current.onBuildingClick(b));
        l.buildings.addLayer(m);
      }
    }

    // שמות רחובות בעברית – תווית אחת לכל רחוב באזור הנראה
    if (zoom >= STREET_LABEL_ZOOM) {
      const strict = map.getBounds();
      const groups = new Map<string, Building[]>();
      for (const b of visible) {
        if (!b.street || !strict.contains([b.lat, b.lng])) continue;
        (groups.get(b.street) ?? groups.set(b.street, []).get(b.street)!).push(b);
      }
      const placed: L.Point[] = [];
      const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
      for (const [street, list] of ordered) {
        if (zoom < 18 && list.length < 3) continue;
        const lat = list.reduce((a, b) => a + b.lat, 0) / list.length;
        const lng = list.reduce((a, b) => a + b.lng, 0) / list.length;
        // מציבים את התווית ליד הבניין הקרוב למרכז הקבוצה
        let best = list[0];
        let bd = Infinity;
        for (const b of list) {
          const d = (b.lat - lat) ** 2 + (b.lng - lng) ** 2;
          if (d < bd) {
            bd = d;
            best = b;
          }
        }
        const pt = map.latLngToContainerPoint([best.lat, best.lng]);
        if (placed.some((q) => Math.abs(q.x - pt.x) < 110 && Math.abs(q.y - pt.y) < 34)) continue;
        placed.push(pt);
        l.streetNames.addLayer(
          L.marker([best.lat, best.lng], {
            icon: L.divIcon({ className: "street-wrap", html: `<div class="street-label">${esc(street)}</div>`, iconSize: [0, 0] }),
            interactive: false,
            keyboard: false,
            zIndexOffset: -100,
          })
        );
      }
    }
  }

  // ציור מחדש כשהנתונים משתנים
  useEffect(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(renderBuildings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.buildings, props.statusById, props.inSceneIds, props.extIds, props.serials]);

  /* ---------- זירות / מוקדי נפילה ---------- */
  const drawSector = (group: L.LayerGroup, sec: DraftSector, style: { color: string; active: boolean }) => {
    if (sec.radius) {
      group.addLayer(
        L.circle([sec.lat, sec.lng], {
          radius: sec.radius,
          color: style.color,
          weight: style.active ? 3 : 2,
          dashArray: style.active ? "10 6" : "4 6",
          fillColor: style.color,
          fillOpacity: style.active ? 0.07 : 0.03,
          interactive: false,
        })
      );
    }
    // גזרת רחובות – מעטפת לכל רחוב שנבחר
    if (sec.streets.length) {
      const set = new Set(sec.streets);
      const byStreet = new Map<string, [number, number][]>();
      for (const b of propsRef.current.buildings)
        if (b.street && set.has(b.street)) (byStreet.get(b.street) ?? byStreet.set(b.street, []).get(b.street)!).push([b.lat, b.lng]);
      for (const pts of byStreet.values()) {
        const hull = convexHull(pts);
        const shape =
          hull.length >= 3
            ? L.polygon(hull, { color: style.color, weight: 12, opacity: 0.25, fillOpacity: 0.12, lineJoin: "round", interactive: false })
            : L.polyline(hull, { color: style.color, weight: 12, opacity: 0.3, interactive: false });
        group.addLayer(shape);
        group.addLayer(
          hull.length >= 3
            ? L.polygon(hull, { color: style.color, weight: 2, dashArray: "6 6", fill: false, interactive: false })
            : L.polyline(hull, { color: style.color, weight: 2, dashArray: "6 6", interactive: false })
        );
      }
    }
  };

  useEffect(() => {
    const l = layers.current;
    if (!l.scenes) return;
    l.scenes.clearLayers();
    for (const s of props.scenes) {
      const focused = s.id === props.focusSceneId;
      const cleared = !!s.clearedAt;
      const hot = !cleared && s.forceStatus === "NONE";
      const color = cleared ? "#22c55e" : hot ? "#ef4444" : "#f97316";
      drawSector(l.scenes, { lat: s.centerLat, lng: s.centerLng, radius: s.radius, streets: s.streets }, { color, active: focused || hot });
      const title = esc(s.address ?? s.name);
      let html: string;
      if (cleared) {
        html = `<div class="fall-pin cleared ${focused ? "focused" : ""}"><span>✅</span><div><b>${title}</b><em>${CLEARANCE_TEXT}</em><i>${fmtTime(s.clearedAt!)} · ${esc(s.clearedBy ?? "")}</i></div></div>`;
      } else if (hot) {
        html = `<div class="fall-ring"></div><div class="fall-pin hot ${focused ? "focused" : ""}"><span>🚨</span><div><b>${title}</b><em>${esc(hotLabel(s))}</em></div></div>`;
      } else if (s.forceStatus === "ASSIGNED") {
        html = `<div class="fall-pin enroute ${focused ? "focused" : ""}"><span>🚓</span><div><b>${title}</b><em>כוח בדרך: ${esc(s.forceUnit ?? s.forceTeam ?? "")}</em></div></div>`;
      } else {
        html = `<div class="fall-pin active ${focused ? "focused" : ""}"><span>💥</span><div><b>${title}</b><em>בטיפול: ${esc(s.forceUnit ?? "")}${s.forceTeam ? " · ציוות " + esc(s.forceTeam) : ""}</em></div></div>`;
      }
      const center = L.marker([s.centerLat, s.centerLng], {
        icon: L.divIcon({ className: "scene-wrap", html: `<div class="fall-dot ${cleared ? "cleared" : hot ? "hot" : ""}"></div>${html}`, iconSize: [0, 0] }),
        zIndexOffset: hot ? 4000 : 2000,
      });
      center.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        propsRef.current.onSceneClick(s.id);
      });
      l.scenes.addLayer(center);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.scenes, props.focusSceneId, props.buildings]);

  /* ---------- טיוטת זירה חדשה ---------- */
  useEffect(() => {
    const l = layers.current;
    if (!l.draft) return;
    l.draft.clearLayers();
    const d = props.draft;
    if (!d) return;
    drawSector(l.draft, d, { color: "#38bdf8", active: true });
    l.draft.addLayer(
      L.marker([d.lat, d.lng], {
        icon: L.divIcon({ className: "scene-wrap", html: `<div class="draft-pin">💥</div>`, iconSize: [0, 0] }),
        interactive: false,
        zIndexOffset: 5000,
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.draft]);

  useEffect(() => {
    divRef.current?.classList.toggle("pick-mode", props.pickMode);
  }, [props.pickMode]);

  /* ---------- API חיצוני ---------- */
  useImperativeHandle(ref, () => {
   const h: MapHandle = {
    flyTo(lat, lng, zoom = 19) {
      if (isHidden()) return void (pendingRef.current = () => h.flyTo(lat, lng, zoom));
      mapRef.current?.flyTo([lat, lng], zoom, { duration: 0.8 });
    },
    fitScene(s) {
      if (isHidden()) return void (pendingRef.current = () => h.fitScene(s));
      const map = mapRef.current;
      if (!map) return;
      let b = L.latLng(s.centerLat, s.centerLng).toBounds((s.radius ?? 100) * 2.2);
      if (s.streets.length) {
        const set = new Set(s.streets);
        for (const x of propsRef.current.buildings) if (x.street && set.has(x.street)) b = b.extend([x.lat, x.lng]);
      }
      map.flyToBounds(b, { duration: 0.8, padding: [20, 20], maxZoom: 18 });
    },
    fitPoints(points) {
      if (isHidden()) return void (pendingRef.current = () => h.fitPoints(points));
      const map = mapRef.current;
      if (!map || !points.length) return;
      const b = L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number]));
      map.flyToBounds(b.pad(0.15), { duration: 0.8, maxZoom: 19 });
    },
    getCenter() {
      const c = mapRef.current!.getCenter();
      return { lat: c.lat, lng: c.lng };
    },
    highlight(b) {
      const l = layers.current;
      if (!l.highlight) return;
      l.highlight.clearLayers();
      l.highlight.addLayer(
        L.marker([b.lat, b.lng], {
          icon: L.divIcon({ className: "hl-wrap", html: `<div class="hl-pulse"></div>`, iconSize: [0, 0] }),
          interactive: false,
          zIndexOffset: -500,
        })
      );
      setTimeout(() => mapRef.current && l.highlight?.clearLayers(), 6000);
    },
    locate() {
      const map = mapRef.current;
      const l = layers.current;
      if (!map || !l.me) return;
      if (!("geolocation" in navigator)) {
        propsRef.current.onGpsError("המכשיר אינו תומך ב-GPS");
        return;
      }
      followNextFix.current = true;
      if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current);
      watchRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const { latitude: lat, longitude: lng, accuracy } = pos.coords;
          l.me!.clearLayers();
          l.me!.addLayer(
            L.circle([lat, lng], { radius: accuracy, color: "#3b82f6", weight: 1, fillOpacity: 0.12, interactive: false })
          );
          l.me!.addLayer(
            L.marker([lat, lng], {
              icon: L.divIcon({ className: "me-wrap", html: `<div class="me-dot"></div>`, iconSize: [0, 0] }),
              interactive: false,
              zIndexOffset: 3000,
            })
          );
          if (followNextFix.current) {
            followNextFix.current = false;
            map.flyTo([lat, lng], Math.max(map.getZoom(), 18), { duration: 0.8 });
          }
        },
        (err) => {
          propsRef.current.onGpsError(
            err.code === err.PERMISSION_DENIED ? "אין הרשאת מיקום – יש לאשר גישה ל-GPS בדפדפן" : "לא ניתן לקבל מיקום כרגע"
          );
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    },
   };
   return h;
  });

  return <div ref={divRef} className="map" />;
});
