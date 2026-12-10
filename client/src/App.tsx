import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Building, Scene, Status, StatusRow, User } from "./types";
import { MapView, type BaseLayer, type MapHandle } from "./MapView";
import { SearchBar } from "./SearchBar";
import { LoginModal } from "./LoginModal";
import { BuildingSheet } from "./BuildingSheet";
import { SceneSheet } from "./SceneSheet";
import { ListView } from "./ListView";
import { ImportModal } from "./ImportModal";
import { ApiError, createScene, fetchBuildings, fetchConfig, setStatus, updateScene } from "./api";
import {
  applyOptimistic, confirmStatus, revertOptimistic, setBuildingsChangedHandler, startSync, statusKey, syncNow,
  upsertScene, useSync,
} from "./store";
import { addressLabel, buildingsInRadius, fmtTime, nearestAddressed } from "./geo";
import { buildWhatsAppText, computeStats, copyText } from "./whatsapp";

const LS = {
  user: "hs.user",
  scene: "hs.activeScene",
  layer: "hs.layer",
  labels: "hs.labels",
};

const loadUser = (): User | null => {
  try {
    const u = JSON.parse(localStorage.getItem(LS.user) ?? "null");
    return u?.name && u?.team ? u : null;
  } catch {
    return null;
  }
};

interface Draft {
  lat: number;
  lng: number;
  radius: number;
  name: string;
}

export function App() {
  const [user, setUser] = useState<User | null>(loadUser);
  const [editUser, setEditUser] = useState(false);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const sync = useSync();
  const [activeSceneId, setActiveSceneId] = useState<string | null>(() => localStorage.getItem(LS.scene));
  const [view, setView] = useState<"map" | "list">("map");
  const [baseLayer, setBaseLayer] = useState<BaseLayer>(() => (localStorage.getItem(LS.layer) as BaseLayer) || "sat");
  const [labelsOverlay, setLabelsOverlay] = useState(() => localStorage.getItem(LS.labels) !== "0");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editScene, setEditScene] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importProtected, setImportProtected] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind?: "err" | "ok" } | null>(null);
  const [isWide, setIsWide] = useState(() => window.matchMedia("(min-width: 900px)").matches);
  const mapRef = useRef<MapHandle>(null);
  const toastTimer = useRef<number>(0);

  const showToast = useCallback((text: string, kind?: "err" | "ok") => {
    setToast({ text, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  /* ---------- טעינה ---------- */
  const loadBuildings = useCallback(() => {
    fetchBuildings()
      .then((b) => {
        setBuildings(b);
        setLoadError(null);
      })
      .catch((e) => setLoadError(e.message ?? "שגיאה בטעינת כתובות"));
  }, []);

  useEffect(() => {
    loadBuildings();
    startSync();
    setBuildingsChangedHandler(loadBuildings);
    fetchConfig().then((c) => setImportProtected(c.importProtected)).catch(() => {});
    const mq = window.matchMedia("(min-width: 900px)");
    const onMq = () => setIsWide(mq.matches);
    mq.addEventListener("change", onMq);
    return () => mq.removeEventListener("change", onMq);
  }, [loadBuildings]);

  useEffect(() => localStorage.setItem(LS.layer, baseLayer), [baseLayer]);
  useEffect(() => localStorage.setItem(LS.labels, labelsOverlay ? "1" : "0"), [labelsOverlay]);

  /* ---------- זירה פעילה ---------- */
  const openScenes = useMemo(
    () => [...sync.scenes.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [sync.scenes]
  );
  const activeScene: Scene | null = (activeSceneId && sync.scenes.get(activeSceneId)) || null;

  useEffect(() => {
    if (!sync.lastSync) return;
    if (activeSceneId && sync.scenes.has(activeSceneId)) return;
    const next = openScenes[0]?.id ?? null;
    if (next !== activeSceneId) setActiveSceneId(next);
  }, [sync.lastSync, sync.scenes, activeSceneId, openScenes]);

  useEffect(() => {
    if (activeSceneId) localStorage.setItem(LS.scene, activeSceneId);
    else localStorage.removeItem(LS.scene);
  }, [activeSceneId]);

  // בפתיחת האפליקציה – למקד את המפה על הזירה הפעילה
  const didInitialFit = useRef(false);
  useEffect(() => {
    if (didInitialFit.current || !activeScene) return;
    didInitialFit.current = true;
    setTimeout(() => mapRef.current?.fitScene(activeScene), 100);
  }, [activeScene]);

  const inScene = useMemo(
    () =>
      activeScene
        ? buildingsInRadius(buildings, activeScene.centerLat, activeScene.centerLng, activeScene.radius).sort((a, b) => a.d - b.d)
        : [],
    [buildings, activeScene?.id, activeScene?.centerLat, activeScene?.centerLng, activeScene?.radius]
  );
  const inSceneIds = useMemo(() => new Set(inScene.map((x) => x.b.id)), [inScene]);

  const statusOf = useCallback(
    (id: string) => (activeScene ? sync.statuses.get(statusKey(activeScene.id, id)) : undefined),
    [sync.statuses, activeScene?.id]
  );

  // סטטוס לתצוגה במפה: הזירה הפעילה קודמת, אחריה זירות פתוחות אחרות
  const statusById = useMemo(() => {
    const m = new Map<string, StatusRow>();
    for (const r of sync.statuses.values()) {
      if (!r.status) continue;
      if (r.sceneId === activeScene?.id || !m.has(r.buildingId)) m.set(r.buildingId, r);
    }
    return m;
  }, [sync.statuses, activeScene?.id]);

  const stats = useMemo(() => computeStats(inScene, statusOf), [inScene, statusOf]);

  const byId = useMemo(() => new Map(buildings.map((b) => [b.id, b])), [buildings]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;

  const draftCount = useMemo(
    () => (draft ? buildingsInRadius(buildings, draft.lat, draft.lng, draft.radius).length : 0),
    [draft, buildings]
  );

  /* ---------- פעולות ---------- */
  const doSetStatus = useCallback(
    async (b: Building, status: Status | null, extra?: { tags?: string[]; note?: string }, force = false): Promise<boolean> => {
      if (!user || !activeScene) return false;
      const sceneId = activeScene.id;
      const prev = sync.statuses.get(statusKey(sceneId, b.id));
      applyOptimistic({
        sceneId, buildingId: b.id, status, tags: extra?.tags ?? [], note: extra?.note ?? null,
        reporter: user.name, team: user.team, updatedAt: new Date().toISOString(),
      });
      try {
        const row = await setStatus(sceneId, b.id, {
          status, tags: extra?.tags, note: extra?.note, reporter: user.name, team: user.team, force,
        });
        confirmStatus(row);
        if (status === "CLEAR") showToast(`🟢 ${addressLabel(b)} – נסרק`, "ok");
        else if (status === "DAMAGE") showToast(`🔴 חריג נשמר: ${addressLabel(b)}`, "ok");
        else if (status === null) showToast(`↩️ הסטטוס בוטל: ${addressLabel(b)}`);
        return true;
      } catch (e) {
        revertOptimistic(sceneId, b.id, prev);
        if (e instanceof ApiError && e.status === 409 && e.data?.conflict) {
          if (confirm(`${e.message}\nלסמן בכל זאת שגם הצוות שלך סורק?`)) return doSetStatus(b, status, extra, true);
          return false;
        }
        showToast(e instanceof ApiError ? e.message : "שגיאת תקשורת – הדיווח לא נשמר, נסה שוב", "err");
        return false;
      }
    },
    [user, activeScene, sync.statuses, showToast]
  );

  const startDraft = useCallback(
    (lat: number, lng: number) => {
      const near = nearestAddressed(buildings, lat, lng);
      setSelectedId(null);
      setEditScene(false);
      setDraft((d) => ({
        lat, lng,
        radius: d?.radius ?? 250,
        name: near ? `נפילה – ${addressLabel(near.building)}` : `נפילה – ${fmtTime(Date.now())}`,
      }));
    },
    [buildings]
  );

  const onCreateScene = async (name: string, radius: number) => {
    if (!user || !draft) return;
    try {
      const s = await createScene({ name, lat: draft.lat, lng: draft.lng, radius, reporter: user.name, team: user.team });
      upsertScene(s);
      setActiveSceneId(s.id);
      setDraft(null);
      setView("map");
      mapRef.current?.fitScene(s);
      showToast(`💥 הזירה "${s.name}" נפתחה`, "ok");
      void syncNow();
    } catch (e: any) {
      showToast(e.message ?? "שגיאה בפתיחת זירה", "err");
    }
  };

  const selectBuilding = (b: Building, fly = false) => {
    setDraft(null);
    setSelectedId(b.id);
    if (fly) {
      mapRef.current?.flyTo(b.lat, b.lng, 19);
      mapRef.current?.highlight(b);
    }
  };

  const copyWhatsApp = async () => {
    if (!activeScene) return;
    const near = nearestAddressed(buildings, activeScene.centerLat, activeScene.centerLng);
    const text = buildWhatsAppText({
      scene: activeScene,
      focusLabel: near ? `${addressLabel(near.building)}${near.distance > 25 ? ` (בקרבת)` : ""}` : null,
      stats, inScene, statusOf,
    });
    const ok = await copyText(text);
    if (ok) showToast("📋 תמונת המצב הועתקה – הדבק בוואטסאפ", "ok");
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };

  const shareWhatsApp = () => {
    if (!activeScene) return;
    const near = nearestAddressed(buildings, activeScene.centerLat, activeScene.centerLng);
    const text = buildWhatsAppText({
      scene: activeScene, focusLabel: near ? addressLabel(near.building) : null, stats, inScene, statusOf,
    });
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };

  const connClass = !sync.online ? "off" : sync.live ? "live" : "poll";
  const connText = !sync.online ? "אין חיבור" : sync.live ? "מסונכרן" : "סנכרון 3ש'";
  const showList = isWide || view === "list";
  const showMap = isWide || view === "map";

  if (!user || editUser)
    return (
      <LoginModal
        initial={user}
        onSave={(u) => {
          localStorage.setItem(LS.user, JSON.stringify(u));
          setUser(u);
          setEditUser(false);
        }}
        onCancel={user ? () => setEditUser(false) : undefined}
      />
    );

  return (
    <div className={`app ${isWide ? "wide" : ""}`}>
      {/* ---------- בר עליון קבוע ---------- */}
      <header className="topbar">
        <div className="topbar-row">
          <SearchBar buildings={buildings} onSelect={(b) => { setView("map"); selectBuilding(b, true); }} />
          <button className="icon-btn menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="תפריט">
            ☰
          </button>
        </div>
        <div className="scene-bar">
          <button className="scene-chip" onClick={() => setPickerOpen(true)}>
            <span className={`conn ${connClass}`} title={connText} />
            {activeScene ? (
              <>
                <b>💥 {activeScene.name}</b>
                <small>{activeScene.radius} מ' {openScenes.length > 1 ? `· ${openScenes.length} זירות` : ""} ▾</small>
              </>
            ) : (
              <b>{openScenes.length ? "בחר זירה ▾" : "אין זירה פעילה"}</b>
            )}
          </button>
          {activeScene && (
            <div className="stats">
              <div className="stat"><b>{stats.total}</b><small>מבנים</small></div>
              <div className="stat s-green"><b>{stats.clear}</b><small>נסרקו</small></div>
              <div className="stat s-yellow"><b>{stats.scanning}</b><small>בבדיקה</small></div>
              <div className="stat s-red"><b>{stats.damage}</b><small>חריגים</small></div>
              <div className="stat s-pct"><b>{stats.pct}%</b><small>בוצע</small></div>
            </div>
          )}
        </div>
        {activeScene && (
          <div className="progress" title={`${stats.scanned} מתוך ${stats.total}`}>
            <span className="p-green" style={{ width: `${(stats.clear / Math.max(1, stats.total)) * 100}%` }} />
            <span className="p-red" style={{ width: `${(stats.damage / Math.max(1, stats.total)) * 100}%` }} />
            <span className="p-yellow" style={{ width: `${(stats.scanning / Math.max(1, stats.total)) * 100}%` }} />
          </div>
        )}
        {menuOpen && (
          <div className="menu" onClick={() => setMenuOpen(false)}>
            <div className="menu-user">
              👤 {user.name} · צוות {user.team}
            </div>
            <button onClick={() => setEditUser(true)}>✏️ החלפת משתמש / צוות</button>
            {activeScene && <button onClick={() => setEditScene(true)}>⚙️ ניהול הזירה הפעילה</button>}
            {activeScene && <button onClick={shareWhatsApp}>💬 שליחה ישירה לוואטסאפ</button>}
            <button onClick={() => setImportOpen(true)}>📥 ייבוא / עדכון קובץ כתובות</button>
            <button onClick={() => setLabelsOverlay((v) => !v)}>
              {labelsOverlay ? "🏷️ הסתר שמות רחובות מעל התצ\"א" : "🏷️ הצג שמות רחובות מעל התצ\"א"}
            </button>
            <div className="menu-foot muted small">
              {buildings.length.toLocaleString("he-IL")} מבנים במערכת · {connText}
            </div>
          </div>
        )}
      </header>

      {loadError && <div className="banner err">⚠️ {loadError} <button onClick={loadBuildings}>נסה שוב</button></div>}
      {!sync.online && <div className="banner warn">⚠️ אין חיבור לשרת – מנסה להתחבר מחדש…</div>}

      <main className="main">
        <div className="map-wrap" style={{ display: showMap ? undefined : "none" }}>
          <MapView
            ref={mapRef}
            buildings={buildings}
            scenes={openScenes}
            activeSceneId={activeScene?.id ?? null}
            inSceneIds={inSceneIds}
            statusById={statusById}
            baseLayer={baseLayer}
            showLabelsOverlay={labelsOverlay}
            draftCenter={draft}
            onBuildingClick={(b) => selectBuilding(b)}
            onLongPress={(lat, lng) => {
              navigator.vibrate?.(30);
              startDraft(lat, lng);
            }}
            onSceneClick={(id) => {
              setActiveSceneId(id);
              const s = sync.scenes.get(id);
              if (s) mapRef.current?.fitScene(s);
            }}
            onGpsError={(m) => showToast(m, "err")}
          />
          <div className="map-fabs">
            <button className="fab" onClick={() => setBaseLayer((l) => (l === "sat" ? "street" : "sat"))} title="החלפת שכבה">
              {baseLayer === "sat" ? "🗺️" : "🛰️"}
              <small>{baseLayer === "sat" ? "מפה" : "תצ\"א"}</small>
            </button>
            <button className="fab" onClick={() => mapRef.current?.locate()} title="המיקום שלי">
              📍<small>מיקומי</small>
            </button>
            {activeScene && (
              <button className="fab" onClick={() => mapRef.current?.fitScene(activeScene)} title="מרכז זירה">
                🎯<small>זירה</small>
              </button>
            )}
          </div>
          {!activeScene && !draft && !selected && (
            <div className="hint">לחיצה ארוכה על המפה או על "פתיחת זירה" לסימון מוקד נפילה</div>
          )}
        </div>

        {showList && (
          <div className="list-wrap">
            {activeScene ? (
              <ListView
                inScene={inScene}
                statusOf={statusOf}
                onOpen={(b) => selectBuilding(b)}
                onQuick={(b, s) => {
                  if (statusOf(b.id)?.status === s) return;
                  void doSetStatus(b, s);
                }}
                onShowOnMap={(b) => {
                  setView("map");
                  setTimeout(() => selectBuilding(b, true), 50);
                }}
              />
            ) : (
              <div className="empty-state">
                <p>אין זירה פעילה.</p>
                <p className="muted">פתח זירה כדי לראות את רשימת המבנים ברדיוס הסריקה.</p>
              </div>
            )}
          </div>
        )}
      </main>

      {/* ---------- סרגל פעולות תחתון (אזור האגודל) ---------- */}
      <nav className="bottombar">
        {!isWide && (
          <button className="bb" onClick={() => setView((v) => (v === "map" ? "list" : "map"))}>
            <span>{view === "map" ? "📋" : "🛰️"}</span>
            {view === "map" ? "רשימה" : "מפה"}
          </button>
        )}
        <button
          className="bb bb-main"
          onClick={() => {
            setView("map");
            const c = mapRef.current?.getCenter();
            if (c) startDraft(c.lat, c.lng);
          }}
        >
          <span>💥</span>פתיחת זירה בנקודה
        </button>
        <button className="bb bb-wa" disabled={!activeScene} onClick={copyWhatsApp}>
          <span>📋</span>העתק לוואטסאפ
        </button>
      </nav>

      {/* ---------- גיליונות ---------- */}
      {selected && !draft && (
        <BuildingSheet
          building={selected}
          scene={activeScene}
          status={statusOf(selected.id)}
          onClose={() => setSelectedId(null)}
          onSetStatus={(s, extra) => doSetStatus(selected, s, extra)}
          onOpenSceneHere={(b) => startDraft(b.lat, b.lng)}
        />
      )}
      {draft && (
        <SceneSheet
          mode="create"
          lat={draft.lat}
          lng={draft.lng}
          suggestedName={draft.name}
          radius={draft.radius}
          inRadiusCount={draftCount}
          onRadius={(r) => setDraft((d) => (d ? { ...d, radius: r } : d))}
          onCreate={onCreateScene}
          onCancel={() => setDraft(null)}
        />
      )}
      {editScene && activeScene && (
        <SceneSheet
          mode="edit"
          scene={activeScene}
          inRadiusCount={inScene.length}
          onCancel={() => setEditScene(false)}
          onSave={async (patch) => {
            try {
              const s = await updateScene(activeScene.id, { ...patch, reporter: user.name, team: user.team });
              upsertScene(s);
              setEditScene(false);
              mapRef.current?.fitScene(s);
              showToast("הזירה עודכנה", "ok");
            } catch (e: any) {
              showToast(e.message, "err");
            }
          }}
          onCloseScene={async () => {
            try {
              const s = await updateScene(activeScene.id, { closed: true, reporter: user.name, team: user.team });
              upsertScene(s);
              setEditScene(false);
              setActiveSceneId(null);
              showToast("🏁 הזירה נסגרה", "ok");
            } catch (e: any) {
              showToast(e.message, "err");
            }
          }}
        />
      )}
      {pickerOpen && (
        <div className="sheet" role="dialog">
          <div className="sheet-handle" onClick={() => setPickerOpen(false)} />
          <div className="sheet-head">
            <h3>זירות פעילות ({openScenes.length})</h3>
            <button className="icon-btn" onClick={() => setPickerOpen(false)}>✕</button>
          </div>
          <div className="sheet-body">
            {openScenes.length === 0 && <p className="muted">אין זירות פתוחות כרגע.</p>}
            <ul className="scene-list">
              {openScenes.map((s) => {
                const list = buildingsInRadius(buildings, s.centerLat, s.centerLng, s.radius);
                const st = computeStats(list, (id) => sync.statuses.get(statusKey(s.id, id)));
                return (
                  <li key={s.id} className={s.id === activeScene?.id ? "on" : ""}>
                    <button
                      className="scene-item"
                      onClick={() => {
                        setActiveSceneId(s.id);
                        setPickerOpen(false);
                        mapRef.current?.fitScene(s);
                      }}
                    >
                      <b>💥 {s.name}</b>
                      <small>
                        {s.radius} מ' · נפתחה {fmtTime(s.createdAt)} ע"י צוות {s.team}
                      </small>
                      <small>
                        {st.scanned}/{st.total} נסרקו ({st.pct}%) · 🟡 {st.scanning} · 🔴 {st.damage}
                      </small>
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => {
                        setActiveSceneId(s.id);
                        setPickerOpen(false);
                        setEditScene(true);
                      }}
                      aria-label="ניהול"
                    >
                      ⚙️
                    </button>
                  </li>
                );
              })}
            </ul>
            <button
              className="btn btn-danger btn-lg"
              onClick={() => {
                setPickerOpen(false);
                setView("map");
                const c = mapRef.current?.getCenter();
                if (c) startDraft(c.lat, c.lng);
              }}
            >
              💥 זירה חדשה (במרכז המפה)
            </button>
          </div>
        </div>
      )}
      {importOpen && (
        <ImportModal protectedImport={importProtected} onDone={loadBuildings} onClose={() => setImportOpen(false)} />
      )}
      {toast && <div className={`toast ${toast.kind ?? ""}`}>{toast.text}</div>}
    </div>
  );
}
