import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Building, Scene, StatusRow } from "./types";
import { HOLON_CENTER, addressLabel } from "./geo";

export type BaseLayer = "sat" | "street";

export interface MapHandle {
  flyTo(lat: number, lng: number, zoom?: number): void;
  fitScene(scene: Scene): void;
  getCenter(): { lat: number; lng: number };
  locate(): void;
  highlight(b: Building): void;
}

interface Props {
  buildings: Building[];
  scenes: Scene[];
  activeSceneId: string | null;
  inSceneIds: Set<string>;
  statusById: Map<string, StatusRow>;
  baseLayer: BaseLayer;
  showLabelsOverlay: boolean;
  draftCenter: { lat: number; lng: number; radius: number } | null;
  onBuildingClick(b: Building): void;
  onLongPress(lat: number, lng: number): void;
  onSceneClick(id: string): void;
  onGpsError(msg: string): void;
}

const LABEL_ZOOM = 17;
const STREET_LABEL_ZOOM = 17;
const MAX_LABELS = 900;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const MapView = forwardRef<MapHandle, Props>(function MapView(props, ref) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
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
    map.on("contextmenu", (e: L.LeafletMouseEvent) => {
      propsRef.current.onLongPress(e.latlng.lat, e.latlng.lng);
    });
    // המפה מוסתרת בתצוגת רשימה – לעדכן גודל כשהיא חוזרת להופיע
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(divRef.current);

    return () => {
      ro.disconnect();
      if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current);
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

    const useLabels = zoom >= LABEL_ZOOM && visible.length <= MAX_LABELS;
    const dotStyle = (st: StatusRow | undefined, inScene: boolean): L.CircleMarkerOptions => {
      const color = st?.status === "DAMAGE" ? "#ef4444" : st?.status === "CLEAR" ? "#22c55e" : st?.status === "SCANNING" ? "#facc15" : inScene ? "#ffffff" : "#9ca3af";
      const strong = !!st?.status || inScene;
      return {
        renderer: l.canvas,
        radius: st?.status ? (zoom >= 16 ? 7 : 5) : inScene ? 5 : zoom >= 17 ? 4 : 3,
        color: strong ? "#111827" : "#374151",
        weight: strong ? 1.5 : 0.5,
        fillColor: color,
        fillOpacity: strong ? 0.95 : 0.65,
      };
    };

    if (useLabels) {
      // סדר עדיפויות: חריגים, סטטוסים, בתוך הזירה, השאר. מניעת התנגשויות בתוויות שמחוץ לזירה.
      const rank = (b: Building) => {
        const st = p.statusById.get(b.id)?.status;
        return st === "DAMAGE" ? 0 : st ? 1 : p.inSceneIds.has(b.id) ? 2 : 3;
      };
      visible.sort((a, b) => rank(a) - rank(b));
      const placedPills: L.Point[] = [];
      const occupied = (pt: L.Point) => placedPills.some((q) => Math.abs(q.x - pt.x) < 26 && Math.abs(q.y - pt.y) < 20);
      const take = (pt: L.Point) => placedPills.push(pt);

      for (const b of visible) {
        const st = p.statusById.get(b.id);
        const inScene = p.inSceneIds.has(b.id);
        const important = inScene || !!st?.status;
        const pt = map.latLngToContainerPoint([b.lat, b.lng]);
        const pill = important || (zoom >= 18 && !!b.houseNumber && !occupied(pt));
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
        ].join(" ");
        const text = b.houseNumber ? esc(b.houseNumber) : "";
        const marker = L.marker([b.lat, b.lng], {
          icon: L.divIcon({ className: "bm-wrap", html: `<div class="${cls}">${text}</div>`, iconSize: [0, 0] }),
          keyboard: false,
          title: addressLabel(b),
          zIndexOffset: st?.status === "DAMAGE" ? 1000 : inScene ? 500 : 0,
        });
        marker.on("click", () => propsRef.current.onBuildingClick(b));
        l.buildings.addLayer(marker);
      }
    } else {
      const showAll = zoom >= 16;
      for (const b of visible) {
        const st = p.statusById.get(b.id);
        const inScene = p.inSceneIds.has(b.id);
        if (!showAll && !st?.status && !inScene) continue;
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
  }, [props.buildings, props.statusById, props.inSceneIds]);

  /* ---------- זירות ---------- */
  useEffect(() => {
    const l = layers.current;
    if (!l.scenes) return;
    l.scenes.clearLayers();
    for (const s of props.scenes) {
      const active = s.id === props.activeSceneId;
      const circle = L.circle([s.centerLat, s.centerLng], {
        radius: s.radius,
        color: active ? "#ef4444" : "#f97316",
        weight: active ? 3 : 2,
        dashArray: active ? "10 6" : "4 6",
        fillColor: "#ef4444",
        fillOpacity: active ? 0.07 : 0.03,
        interactive: false,
      });
      l.scenes.addLayer(circle);
      const center = L.marker([s.centerLat, s.centerLng], {
        icon: L.divIcon({
          className: "scene-wrap",
          html: `<div class="scene-center ${active ? "active" : ""}"></div><div class="scene-pin ${active ? "active" : ""}"><span>💥</span><b>${esc(s.name)}</b><i>${s.radius} מ'</i></div>`,
          iconSize: [0, 0],
        }),
        zIndexOffset: 2000,
      });
      center.on("click", () => propsRef.current.onSceneClick(s.id));
      l.scenes.addLayer(center);
    }
  }, [props.scenes, props.activeSceneId]);

  /* ---------- טיוטת זירה חדשה ---------- */
  useEffect(() => {
    const l = layers.current;
    if (!l.draft) return;
    l.draft.clearLayers();
    const d = props.draftCenter;
    if (!d) return;
    l.draft.addLayer(
      L.circle([d.lat, d.lng], {
        radius: d.radius, color: "#38bdf8", weight: 3, dashArray: "6 6", fillOpacity: 0.08, interactive: false,
      })
    );
    l.draft.addLayer(
      L.marker([d.lat, d.lng], {
        icon: L.divIcon({ className: "scene-wrap", html: `<div class="draft-pin">✚</div>`, iconSize: [0, 0] }),
        interactive: false,
      })
    );
  }, [props.draftCenter]);

  /* ---------- API חיצוני ---------- */
  useImperativeHandle(ref, () => ({
    flyTo(lat, lng, zoom = 19) {
      mapRef.current?.flyTo([lat, lng], zoom, { duration: 0.8 });
    },
    fitScene(s) {
      const map = mapRef.current;
      if (!map) return;
      const b = L.latLng(s.centerLat, s.centerLng).toBounds(s.radius * 2.2);
      map.flyToBounds(b, { duration: 0.8, padding: [10, 10] });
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
      setTimeout(() => l.highlight?.clearLayers(), 6000);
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
  }));

  return <div ref={divRef} className="map" />;
});
