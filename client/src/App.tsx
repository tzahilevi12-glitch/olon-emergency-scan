import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgencyKey, AgencyStatus, Building, Profile, Scene, Status, StatusRow } from "./types";
import { profileLabel } from "./types";
import { MapView, type BaseLayer, type DraftSector, type MapHandle } from "./MapView";
import { SearchBar } from "./SearchBar";
import { LoginScreen } from "./LoginScreen";
import { BuildingSheet } from "./BuildingSheet";
import { FallCard } from "./FallCard";
import { SceneEditor, type SceneDraft } from "./SceneEditor";
import { CommandPanel, forceLabel } from "./CommandPanel";
import { ListView } from "./ListView";
import { ImportModal } from "./ImportModal";
import {
  ApiError, createScene, fetchBuildings, fetchConfig, heartbeat, setAgency, setBuildingStatus, setClearance,
  setForce, updateScene,
} from "./api";
import {
  applyOptimistic, confirmStatus, revertOptimistic, setBuildingsChangedHandler, startSync, statusKey, syncNow,
  upsertScene, useSync,
} from "./store";
import { addressLabel, fmtTime, nearestAddressed, sectorMembers } from "./geo";
import { computeStats, sceneStatus, unionMembers, useOps } from "./ops";
import { buildCommanderSummary, copyText } from "./whatsapp";

const LS = { profile: "hs.profile", layer: "hs.layer", labels: "hs.labels", scope: "hs.scope" };

const loadProfile = (): Profile | null => {
  try {
    const p = JSON.parse(localStorage.getItem(LS.profile) ?? "null");
    if (p?.role === "commander" && p.name) return p;
    if (p?.role === "field" && p.name && p.partner && p.team && p.unit) return p;
    return null;
  } catch {
    return null;
  }
};

export function App() {
  const [profile, setProfile] = useState<Profile | null>(loadProfile);
  const [editProfile, setEditProfile] = useState(false);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const sync = useSync();
  const ops = useOps(buildings, sync.scenes, sync.statuses);
  const [scope, setScope] = useState<string>(() => localStorage.getItem(LS.scope) ?? "all");
  const [view, setView] = useState<"map" | "panel">("map");
  const [baseLayer, setBaseLayer] = useState<BaseLayer>(() => (localStorage.getItem(LS.layer) as BaseLayer) || "sat");
  const [labelsOverlay, setLabelsOverlay] = useState(() => localStorage.getItem(LS.labels) !== "0");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openSceneId, setOpenSceneId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SceneDraft | null>(null);
  const [picking, setPicking] = useState(false);
  const [scenesSheet, setScenesSheet] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importProtected, setImportProtected] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind?: "err" | "ok" } | null>(null);
  const [isWide, setIsWide] = useState(() => window.matchMedia("(min-width: 900px)").matches);
  const mapRef = useRef<MapHandle>(null);
  const toastTimer = useRef<number>(0);
  const isCmd = profile?.role === "commander";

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
  useEffect(() => localStorage.setItem(LS.scope, scope), [scope]);

  // דופק צוות שטח – לרשימת הצוותים הזמינים אצל המפקד
  useEffect(() => {
    if (profile?.role !== "field") return;
    const beat = () => heartbeat(profile).catch(() => {});
    beat();
    const t = setInterval(beat, 60000);
    return () => clearInterval(t);
  }, [profile]);

  // זירה שנסגרה – חזרה לתצוגת כל העיר
  useEffect(() => {
    if (sync.lastSync && scope !== "all" && !sync.scenes.has(scope)) setScope("all");
    if (openSceneId && sync.lastSync && !sync.scenes.has(openSceneId)) setOpenSceneId(null);
  }, [sync.lastSync, sync.scenes, scope, openSceneId]);

  // בפתיחה – למקד את המפה על מוקדי הנפילה
  const didFit = useRef(false);
  useEffect(() => {
    if (didFit.current || !ops.scenes.length || !buildings.length) return;
    didFit.current = true;
    setTimeout(() => {
      const s = scope !== "all" ? sync.scenes.get(scope) : null;
      if (s) mapRef.current?.fitScene(s);
      else if (ops.scenes.length === 1) mapRef.current?.fitScene(ops.scenes[0]);
      else mapRef.current?.fitPoints(ops.scenes.map((x) => ({ lat: x.centerLat, lng: x.centerLng })));
    }, 150);
  }, [ops.scenes, buildings.length, scope, sync.scenes]);

  /* ---------- נגזרות ---------- */
  const scopeScene = scope !== "all" ? sync.scenes.get(scope) ?? null : null;
  const scopeMembers = useMemo(() => unionMembers(ops, scopeScene ? [scopeScene.id] : undefined), [ops, scopeScene]);
  const statusOfScope = useCallback(
    (id: string) => (scopeScene ? sceneStatus(sync.statuses, scopeScene.id, id) : ops.statusById.get(id)),
    [scopeScene, sync.statuses, ops.statusById]
  );
  const stats = useMemo(() => computeStats(scopeMembers, statusOfScope), [scopeMembers, statusOfScope]);
  const sceneStats = useCallback(
    (id: string) => computeStats(ops.members.get(id) ?? [], (bid) => sceneStatus(sync.statuses, id, bid)),
    [ops.members, sync.statuses]
  );

  const byId = useMemo(() => new Map(buildings.map((b) => [b.id, b])), [buildings]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;
  const selectedScenes = selected ? (ops.buildingScenes.get(selected.id) ?? []).map((id) => sync.scenes.get(id)!).filter(Boolean) : [];
  const openScene = openSceneId ? sync.scenes.get(openSceneId) ?? null : null;
  const teams = useMemo(() => [...sync.teams.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)), [sync.teams]);

  const draftSector: DraftSector | null =
    draft && draft.lat !== null && draft.lng !== null
      ? { lat: draft.lat, lng: draft.lng, radius: draft.radius, streets: draft.streets }
      : null;
  const draftCount = useMemo(
    () =>
      draftSector
        ? sectorMembers(buildings, { centerLat: draftSector.lat, centerLng: draftSector.lng, radius: draftSector.radius, streets: draftSector.streets }).length
        : 0,
    [draftSector?.lat, draftSector?.lng, draftSector?.radius, draftSector?.streets, buildings]
  );

  /* ---------- פעולות ---------- */
  const doSetStatus = useCallback(
    async (b: Building, status: Status | null, extra?: { tags?: string[]; note?: string }, force = false): Promise<boolean> => {
      if (!profile) return false;
      const sceneIds = ops.buildingScenes.get(b.id) ?? [];
      if (!sceneIds.length) {
        showToast("המבנה אינו בגזרת סריקה פעילה", "err");
        return false;
      }
      const prev = sceneIds.map((sceneId) => ({ sceneId, buildingId: b.id, row: sync.statuses.get(statusKey(sceneId, b.id)) }));
      const now = new Date().toISOString();
      const f = profile.role === "field" ? profile : null;
      for (const sceneId of sceneIds)
        applyOptimistic({
          sceneId, buildingId: b.id, status, tags: extra?.tags ?? [], note: extra?.note ?? null,
          reporter: profile.name, partner: f?.partner ?? null, team: f?.team ?? "מפקד", unit: f?.unit ?? null, updatedAt: now,
        });
      try {
        const rows = await setBuildingStatus(profile, b.id, { sceneIds, status, tags: extra?.tags, note: extra?.note, force });
        confirmStatus(rows);
        if (status === "CLEAR") showToast(`🟢 ${addressLabel(b)} – נסרק תקין`, "ok");
        else if (status === "DAMAGE") showToast(`🔴 חריג נשמר: ${addressLabel(b)}`, "ok");
        else if (status === "SCANNING") showToast(`🔵 ${addressLabel(b)} – בסריקה`, "ok");
        else showToast(`↩️ הסטטוס בוטל: ${addressLabel(b)}`);
        return true;
      } catch (e) {
        revertOptimistic(prev);
        if (e instanceof ApiError && e.status === 409 && e.data?.conflict) {
          if (confirm(`${e.message}\nלסמן בכל זאת שגם הצוות שלך סורק?`)) return doSetStatus(b, status, extra, true);
          return false;
        }
        showToast(e instanceof ApiError ? e.message : "שגיאת תקשורת – הדיווח לא נשמר, נסה שוב", "err");
        return false;
      }
    },
    [profile, ops.buildingScenes, sync.statuses, showToast]
  );

  /** קריאה לשרת שמחזירה זירה מעודכנת */
  const sceneAction = useCallback(
    async (fn: () => Promise<Scene>, okText?: string) => {
      try {
        const s = await fn();
        upsertScene(s);
        if (okText) showToast(okText, "ok");
        void syncNow();
      } catch (e: any) {
        showToast(e?.message ?? "שגיאה", "err");
        throw e;
      }
    },
    [showToast]
  );

  const startDraft = useCallback(
    (lat: number | null, lng: number | null) => {
      const near = lat !== null && lng !== null ? nearestAddressed(buildings, lat, lng, 60) : null;
      const address = near ? addressLabel(near.building) : "";
      setSelectedId(null);
      setOpenSceneId(null);
      setDraft({ lat, lng, address, name: address ? `נפילה – ${address}` : "", radius: 200, streets: [] });
      setPicking(lat === null);
      setView("map");
    },
    [buildings]
  );

  const submitDraft = async () => {
    if (!profile || !draft || draft.lat === null || draft.lng === null) return;
    const body = {
      name: draft.name.trim() || undefined,
      address: draft.address.trim() || null,
      lat: draft.lat,
      lng: draft.lng,
      radius: draft.radius,
      streets: draft.streets,
    };
    try {
      const s = draft.sceneId ? await updateScene(profile, draft.sceneId, body) : await createScene(profile, body);
      upsertScene(s);
      setDraft(null);
      setPicking(false);
      setOpenSceneId(s.id);
      mapRef.current?.fitScene(s);
      showToast(draft.sceneId ? "הזירה עודכנה" : `💥 נפתחה זירה: ${s.address ?? s.name}`, "ok");
      void syncNow();
    } catch (e: any) {
      showToast(e.message ?? "שגיאה בשמירת זירה", "err");
    }
  };

  const selectBuilding = (b: Building, fly = false) => {
    if (draft) return;
    setOpenSceneId(null);
    setSelectedId(b.id);
    if (fly) {
      if (!isWide) setView("map");
      mapRef.current?.flyTo(b.lat, b.lng, 19);
      mapRef.current?.highlight(b);
    }
  };

  const openFall = (id: string, fly = true) => {
    setSelectedId(null);
    setScenesSheet(false);
    setOpenSceneId(id);
    const s = sync.scenes.get(id);
    if (s && fly) {
      if (!isWide) setView("map");
      mapRef.current?.fitScene(s);
    }
  };

  const copySummary = async () => {
    if (!profile) return;
    const scenes = scopeScene ? [scopeScene] : ops.scenes;
    if (!scenes.length) return showToast("אין מוקדי נפילה פעילים", "err");
    const text = buildCommanderSummary({
      scenes,
      membersOf: (id) => ops.members.get(id) ?? [],
      statusOf: (sid, bid) => sceneStatus(sync.statuses, sid, bid),
      commander: profile.name,
    });
    const ok = await copyText(text);
    if (ok) showToast("📋 הסיכום הועתק – הדבק בקבוצת המפקדים", "ok");
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };

  /* ---------- מסך כניסה ---------- */
  if (!profile || editProfile)
    return (
      <LoginScreen
        initial={profile}
        onSave={(p) => {
          localStorage.setItem(LS.profile, JSON.stringify(p));
          setProfile(p);
          setEditProfile(false);
        }}
        onCancel={profile ? () => setEditProfile(false) : undefined}
      />
    );

  const connClass = !sync.online ? "off" : sync.live ? "live" : "poll";
  const connText = !sync.online ? "אין חיבור" : sync.live ? "מסונכרן בזמן אמת" : "סנכרון כל 3 שניות";
  const showPanel = isWide || view === "panel";
  const showMap = isWide || view === "map";
  const hot = ops.hot.filter((s) => !s.clearedAt);
  const sheetOpen = !!(selected || openScene || draft || scenesSheet);

  return (
    <div className={`app ${isWide ? "wide" : ""} role-${profile.role}`}>
      {/* ---------- בר עליון ---------- */}
      <header className="topbar">
        <div className="topbar-row">
          <SearchBar buildings={buildings} onSelect={(b) => selectBuilding(b, true)} />
          <button className="icon-btn menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="תפריט">
            ☰
          </button>
        </div>

        {hot.length > 0 && (
          <div className="hot-strip">
            <b>🚨 {hot.length === 1 ? "זירה חמה ללא כוח:" : `${hot.length} זירות חמות ללא כוח:`}</b>
            <div className="hot-list">
              {hot.map((s) => (
                <button key={s.id} onClick={() => openFall(s.id)}>
                  {s.address ?? s.name} · {fmtTime(s.createdAt)}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="scene-bar">
          <button className="scene-chip" onClick={() => setEditProfile(true)} title="החלפת משתמש">
            <span className={`conn ${connClass}`} title={connText} />
            <b>{isCmd ? `🎖️ ${profile.name}` : `🚓 ${profile.unit}`}</b>
            <small>
              {isCmd ? "מפקד כוח" : `ציוות ${profile.team}`} · {scopeScene ? scopeScene.address ?? scopeScene.name : `${ops.scenes.length} מוקדים`}
            </small>
          </button>
          <div className="stats">
            <div className="stat"><b>{stats.total}</b><small>בגזרה</small></div>
            <div className="stat s-yellow"><b>{stats.pending}</b><small>ממתינים</small></div>
            <div className="stat s-blue"><b>{stats.scanning}</b><small>בסריקה</small></div>
            <div className="stat s-green"><b>{stats.clear}</b><small>תקין</small></div>
            <div className="stat s-red"><b>{stats.damage}</b><small>חריגים</small></div>
            <div className="stat s-pct"><b>{stats.pct}%</b><small>נסרק</small></div>
          </div>
        </div>
        <div className="progress" title={`${stats.scanned} מתוך ${stats.total}`}>
          <span className="p-green" style={{ width: `${(stats.clear / Math.max(1, stats.total)) * 100}%` }} />
          <span className="p-red" style={{ width: `${(stats.damage / Math.max(1, stats.total)) * 100}%` }} />
          <span className="p-blue" style={{ width: `${(stats.scanning / Math.max(1, stats.total)) * 100}%` }} />
        </div>

        {menuOpen && (
          <div className="menu" onClick={() => setMenuOpen(false)}>
            <div className="menu-user">{isCmd ? "🎖️" : "🚓"} {profileLabel(profile)}{!isCmd && <div className="small">{profile.name}, {profile.partner}</div>}</div>
            <button onClick={() => setEditProfile(true)}>{isCmd ? "🔄 החלפת מפקד / משמרת" : "✏️ עדכון פרטי ציוות"}</button>
            {isCmd && <button onClick={() => startDraft(null, null)}>➕ הוספת זירת נפילה חדשה</button>}
            {isCmd && <button onClick={copySummary}>📋 העתק סיכום למפקדים (וואטסאפ)</button>}
            <button onClick={() => setScenesSheet(true)}>💥 רשימת מוקדי נפילה</button>
            {isCmd && <button onClick={() => setImportOpen(true)}>📥 ייבוא / עדכון קובץ כתובות</button>}
            <button onClick={() => setLabelsOverlay((v) => !v)}>
              {labelsOverlay ? "🏷️ הסתר שמות רחובות מעל התצ\"א" : "🏷️ הצג שמות רחובות מעל התצ\"א"}
            </button>
            <button
              onClick={() => {
                localStorage.removeItem(LS.profile);
                setProfile(null);
              }}
            >
              🚪 יציאה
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
            scenes={ops.scenes}
            focusSceneId={openSceneId ?? scopeScene?.id ?? null}
            inSceneIds={ops.sectorIds}
            statusById={ops.statusById}
            baseLayer={baseLayer}
            showLabelsOverlay={labelsOverlay}
            draft={draftSector}
            pickMode={picking}
            onBuildingClick={(b) => {
              if (picking) return;
              selectBuilding(b);
            }}
            onMapClick={(lat, lng) => {
              if (!picking || !draft) return;
              const near = nearestAddressed(buildings, lat, lng, 60);
              const address = near ? addressLabel(near.building) : draft.address;
              setDraft({
                ...draft, lat, lng, address,
                name: draft.sceneId ? draft.name : address ? `נפילה – ${address}` : draft.name,
              });
              setPicking(false);
            }}
            onLongPress={(lat, lng) => {
              if (!isCmd) return;
              navigator.vibrate?.(30);
              if (draft) {
                const near = nearestAddressed(buildings, lat, lng, 60);
                setDraft({ ...draft, lat, lng, address: near ? addressLabel(near.building) : draft.address });
              } else startDraft(lat, lng);
            }}
            onSceneClick={(id) => openFall(id, false)}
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
            {ops.scenes.length > 0 && (
              <button
                className="fab"
                onClick={() =>
                  scopeScene
                    ? mapRef.current?.fitScene(scopeScene)
                    : mapRef.current?.fitPoints(ops.scenes.map((x) => ({ lat: x.centerLat, lng: x.centerLng })))
                }
                title="כל המוקדים"
              >
                🎯<small>מוקדים</small>
              </button>
            )}
          </div>
          {picking && <div className="hint pick">👆 לחץ על המפה במקום הנפילה</div>}
          {!picking && !ops.scenes.length && !sheetOpen && (
            <div className="hint">{isCmd ? "אין מוקדי נפילה. ➕ הוספת זירה או לחיצה ארוכה על המפה" : "אין מוקדי נפילה פעילים כרגע"}</div>
          )}
        </div>

        {showPanel && (
          <div className="list-wrap">
            {isCmd ? (
              <CommandPanel
                ops={ops}
                scope={scopeScene ? scopeScene.id : "all"}
                setScope={(s) => {
                  setScope(s);
                  const sc = sync.scenes.get(s);
                  if (sc && isWide) mapRef.current?.fitScene(sc);
                }}
                statusOf={statusOfScope}
                sceneStats={sceneStats}
                onOpenScene={(id) => openFall(id)}
                onFocusBuilding={(b) => selectBuilding(b, true)}
                onFocusPoints={(pts) => {
                  if (!isWide) setView("map");
                  setTimeout(() => mapRef.current?.fitPoints(pts), 50);
                }}
                onAddScene={() => startDraft(null, null)}
                onCopySummary={copySummary}
              />
            ) : (
              <div className="field-panel">
                <div className="c2-scope chips scroll pad">
                  <button className={`chip ${!scopeScene ? "on" : ""}`} onClick={() => setScope("all")}>
                    כל הגזרות
                  </button>
                  {ops.scenes.map((s) => (
                    <button key={s.id} className={`chip ${scopeScene?.id === s.id ? "on" : ""} ${s.forceStatus === "NONE" && !s.clearedAt ? "chip-hot" : ""}`} onClick={() => setScope(s.id)}>
                      {s.clearedAt ? "✅" : s.forceStatus === "NONE" ? "🚨" : "💥"} {s.address ?? s.name}
                    </button>
                  ))}
                </div>
                {scopeScene && (
                  <button className="fall-mini" onClick={() => openFall(scopeScene.id)}>
                    💥 {scopeScene.address ?? scopeScene.name} · {scopeScene.clearedAt ? "✅ זוכה ע\"י חבלן" : forceLabel(scopeScene)} ◀
                  </button>
                )}
                {ops.scenes.length ? (
                  <ListView
                    inScene={scopeMembers}
                    statusOf={statusOfScope}
                    onOpen={(b) => selectBuilding(b)}
                    onQuick={(b, s) => {
                      if (statusOfScope(b.id)?.status === s) return;
                      void doSetStatus(b, s);
                    }}
                    onShowOnMap={(b) => {
                      setView("map");
                      setTimeout(() => selectBuilding(b, true), 50);
                    }}
                  />
                ) : (
                  <div className="empty-state">אין גזרות סריקה פעילות כרגע.</div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* ---------- סרגל פעולות תחתון ---------- */}
      <nav className="bottombar">
        {!isWide && (
          <button className="bb" onClick={() => setView((v) => (v === "map" ? "panel" : "map"))}>
            <span>{view === "map" ? (isCmd ? "🎛️" : "📋") : "🛰️"}</span>
            {view === "map" ? (isCmd ? "פו\"ש" : "משימות") : "מפה"}
          </button>
        )}
        {isCmd ? (
          <>
            <button className="bb bb-main" onClick={() => startDraft(null, null)}>
              <span>➕</span>הוספת זירת נפילה
            </button>
            <button className="bb bb-wa" disabled={!ops.scenes.length} onClick={copySummary}>
              <span>📋</span>סיכום למפקדים
            </button>
          </>
        ) : (
          <button className={`bb bb-main ${hot.length ? "" : "bb-calm"}`} onClick={() => setScenesSheet(true)}>
            <span>💥</span>מוקדי נפילה ({ops.scenes.length})
          </button>
        )}
      </nav>

      {/* ---------- גיליונות ---------- */}
      {selected && !draft && !openScene && (
        <BuildingSheet
          building={selected}
          profile={profile}
          scenes={selectedScenes}
          status={ops.statusById.get(selected.id)}
          onClose={() => setSelectedId(null)}
          onSetStatus={(s, extra) => doSetStatus(selected, s, extra)}
          onOpenSceneHere={isCmd ? (b) => startDraft(b.lat, b.lng) : undefined}
        />
      )}
      {openScene && !draft && (
        <FallCard
          scene={openScene}
          profile={profile}
          stats={sceneStats(openScene.id)}
          teams={teams}
          onClose={() => setOpenSceneId(null)}
          onArrive={() => sceneAction(() => setForce(profile, openScene.id, { action: "arrive" }), "📍 ההגעה למוקד דווחה")}
          onCommanderArrived={() => sceneAction(() => setForce(profile, openScene.id, { action: "arrive" }), "הכוח סומן במקום")}
          onAssign={(f) => sceneAction(() => setForce(profile, openScene.id, { action: "assign", ...f }), f.arrived ? "הכוח שויך למוקד" : "🚨 כוח שוגר למוקד")}
          onClearForce={() => sceneAction(() => setForce(profile, openScene.id, { action: "clear" }), "שיוך הכוח בוטל")}
          onAgency={(k: AgencyKey, st: AgencyStatus) => sceneAction(() => setAgency(profile, openScene.id, k, st))}
          onClearance={(c) => sceneAction(() => setClearance(profile, openScene.id, c), c ? "✅ אישור חבלן הופץ לכל הכוחות" : "אישור החבלן בוטל")}
          onEdit={() => {
            const s = openScene;
            setOpenSceneId(null);
            setDraft({ sceneId: s.id, lat: s.centerLat, lng: s.centerLng, address: s.address ?? "", name: s.name, radius: s.radius, streets: s.streets });
          }}
          onCloseScene={async () => {
            await sceneAction(() => updateScene(profile, openScene.id, { closed: true }), "🏁 הזירה נסגרה");
            setOpenSceneId(null);
          }}
          onShowTasks={() => {
            setScope(openScene.id);
            setOpenSceneId(null);
            setView("panel");
          }}
        />
      )}
      {draft && (
        <SceneEditor
          draft={draft}
          buildings={buildings}
          inSectorCount={draftCount}
          picking={picking}
          onChange={setDraft}
          onTogglePick={() => setPicking((v) => !v)}
          onSubmit={submitDraft}
          onCancel={() => {
            setDraft(null);
            setPicking(false);
          }}
        />
      )}
      {scenesSheet && (
        <div className="sheet" role="dialog">
          <div className="sheet-handle" onClick={() => setScenesSheet(false)} />
          <div className="sheet-head">
            <h3>💥 מוקדי נפילה פעילים ({ops.scenes.length})</h3>
            <button className="icon-btn" onClick={() => setScenesSheet(false)}>✕</button>
          </div>
          <div className="sheet-body">
            {ops.scenes.length === 0 && <p className="muted">אין מוקדי נפילה פעילים.</p>}
            {ops.scenes.map((s) => {
              const st = sceneStats(s.id);
              const isHot = s.forceStatus === "NONE" && !s.clearedAt;
              return (
                <button key={s.id} className={`fall-row ${isHot ? "hot" : ""} ${s.clearedAt ? "cleared" : ""}`} onClick={() => openFall(s.id)}>
                  <div className="fall-row-top">
                    <b>{s.clearedAt ? "✅" : isHot ? "🚨" : "💥"} {s.address ?? s.name}</b>
                    <small>{fmtTime(s.createdAt)}</small>
                  </div>
                  <div className={`fall-force ${isHot ? "hot" : ""}`}>{isHot ? "⚠️ זירה חמה – טרם הגיע כוח!" : s.clearedAt ? "✅ זוכה ע\"י חבלן" : `🚓 ${forceLabel(s)}`}</div>
                  <small>נסרקו {st.scanned}/{st.total} ({st.pct}%) · 🔴 {st.damage}</small>
                </button>
              );
            })}
            {isCmd && (
              <button className="btn btn-danger btn-lg" onClick={() => { setScenesSheet(false); startDraft(null, null); }}>
                ➕ הוספת זירת נפילה חדשה
              </button>
            )}
          </div>
        </div>
      )}
      {importOpen && <ImportModal protectedImport={importProtected} onDone={loadBuildings} onClose={() => setImportOpen(false)} />}
      {toast && <div className={`toast ${toast.kind ?? ""}`}>{toast.text}</div>}
    </div>
  );
}

