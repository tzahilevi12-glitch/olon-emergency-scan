import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Building, Profile, Scene, Status, StatusRow } from "./types";
import { SIM_BANNER, awaitingReplacement, hotLabel, profileLabel } from "./types";
import { MapView, type BaseLayer, type DraftSector, type MapHandle } from "./MapView";
import { SearchBar } from "./SearchBar";
import { LoginScreen } from "./LoginScreen";
import { BuildingSheet } from "./BuildingSheet";
import { FallCard } from "./FallCard";
import { SceneEditor, type SceneDraft } from "./SceneEditor";
import { CommandPanel, forceLabel, unitScene, type C2Tab } from "./CommandPanel";
import { ListView } from "./ListView";
import { MobileScanList } from "./MobileScanList";
import { ShiftCodeBox } from "./ShiftCodeBox";
import { ImportModal } from "./ImportModal";
import {
  ApiError, checkAuth, getToken, loginCommander, loginField, setAuthLostHandler, setToken, createScene, endAllShifts, endShift, fetchBuildings, fetchConfig, setBuildingStatus, setClearance,
  setForce, setSimDamage, setSimulation, shiftHeartbeat, startShift, updateScene,
} from "./api";
import {
  applyOptimistic, confirmStatus, revertOptimistic, setBuildingsChangedHandler, startSync, statusKey, stopSync, syncNow,
  upsertScene, useSync,
} from "./store";
import { addressLabel, computeNoAddrSerials, fmtTime, isStreetCenter, nearestAddressed, sectorMembers } from "./geo";
import { computeStats, sceneStatus, unionMembers, useOps } from "./ops";
import { buildCommanderSummary, buildStatusMessage, copyText } from "./whatsapp";
import { MiniTimer, SceneTimer, fmtDur, sceneTimes } from "./timer";
import { distanceM, fmtDist } from "./geo";

type MTab = "map" | "list" | "falls" | "status" | "reports";

const LS = { profile: "hs.profile", layer: "hs.layer", labels: "hs.labels", scope: "hs.scope" };

/**
 * ההתחברות נשמרת ב-sessionStorage בלבד (לאותה לשונית): כל פתיחה חדשה של הקישור
 * מתחילה בטופס הרישום. חיבורים ישנים שנשמרו ב-localStorage נמחקים.
 */
const loadProfile = (): Profile | null => {
  localStorage.removeItem(LS.profile);
  const route = routeRoleFromPath();
  try {
    const p = JSON.parse(sessionStorage.getItem(LS.profile) ?? "null");
    // כניסה דרך /field או /command עם חיבור של תפקיד אחר – מנקים ומתחילים מחדש
    if (route && p?.role !== route) {
      sessionStorage.removeItem(LS.profile);
      setToken(null);
      return null;
    }
    // בלי אסימון גישה תקף אין כניסה (גם לחיבורים שנשמרו לפני מנגנון קוד המשמרת)
    if (!getToken()) {
      sessionStorage.removeItem(LS.profile);
      return null;
    }
    if (p?.role === "commander" && p.name) return p;
    if (p?.role === "field" && p.name && p.partner && p.team && p.unit) return p;
    return null;
  } catch {
    return null;
  }
};

// תצוגת תלת-ממד לתרגיל – נטענת רק כשנפתחת (MapLibre כבד)
const Sim3DView = lazy(() => import("./Sim3DView"));

function routeRoleFromPath(): Profile["role"] | null {
  const p = window.location.pathname.replace(/\/+$/, "").toLowerCase();
  if (p === "/command") return "commander";
  if (p === "/field") return "field";
  return null;
}

export function App() {
  const [profile, setProfile] = useState<Profile | null>(loadProfile);
  // נתיב ישיר: /command = פאנל חפ"ק מפקד כוח, /field = כוחות בשטח, / = מסך בחירה
  const [routeRole] = useState(routeRoleFromPath);
  const [editProfile, setEditProfile] = useState(false);
  const [c2Tab, setC2Tab] = useState<C2Tab>("falls");
  const [view3d, setView3d] = useState(false);
  const auto3dDone = useRef(false);
  const [shiftNotice, setShiftNotice] = useState<string | null>(null);
  // כל הנקודות מהשרת (כולל "מרכז רחוב" לחיפוש) – ומבנים לסריקה בלבד
  const [allBuildings, setBuildings] = useState<Building[]>([]);
  const buildings = useMemo(() => allBuildings.filter((b) => !isStreetCenter(b)), [allBuildings]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const sync = useSync();
  const ops = useOps(buildings, sync.scenes, sync.statuses);
  // מספור #1, #2… למבנים ללא מספר בית בגזרות (משמש את המפה, הרשימות והחלונית)
  const noAddrSerials = useMemo(() => computeNoAddrSerials(buildings, ops.sectorIds), [buildings, ops.sectorIds]);
  const [scope, setScope] = useState<string>(() => localStorage.getItem(LS.scope) ?? "all");
  // מובייל: לשונית פעילה בסרגל הניווט התחתון
  const [mtab, setMtab] = useState<MTab>("map");
  const [sheetFall, setSheetFall] = useState(false); // גיליון מבנה שנפתח ישירות במצב "נפילה ודאית"
  const [reportKind, setReportKind] = useState<"report" | "status">("report");
  const [baseLayer, setBaseLayer] = useState<BaseLayer>(() => (localStorage.getItem(LS.layer) as BaseLayer) || "sat");
  const [labelsOverlay, setLabelsOverlay] = useState(() => localStorage.getItem(LS.labels) !== "0");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openSceneId, setOpenSceneId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SceneDraft | null>(null);
  const [picking, setPicking] = useState(false);
  const [scenesSheet, setScenesSheet] = useState(false);
  const [arrivalSheet, setArrivalSheet] = useState(false);
  const [ackFalls, setAckFalls] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem("hs.ackFalls") ?? "[]")); } catch { return new Set(); }
  });
  const [myPos, setMyPos] = useState<{ lat: number; lng: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importProtected, setImportProtected] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind?: "err" | "ok" } | null>(null);
  const [isWide, setIsWide] = useState(() => window.matchMedia("(min-width: 900px)").matches);
  const mapRef = useRef<MapHandle>(null);
  const toastTimer = useRef<number>(0);
  const isCmd = profile?.role === "commander";
  const mobile = !isWide;
  /** "map" = מפה; "panel" = הלשונית הראשית של הרשימות (שטח: רשימת סריקה, מפקד: סטטוס וכוחות) */
  const setView = (v: "map" | "panel") => setMtab(v === "map" ? "map" : isCmd ? "status" : "list");
  const view = mtab === "map" ? "map" : "panel";

  const showToast = useCallback((text: string, kind?: "err" | "ok") => {
    setToast({ text, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  /** מיקום המשתמש (למרחק ממבנים ומוקדים) – נשלף לפי צורך, לא במעקב רציף */
  const refreshPos = useCallback(() => {
    navigator.geolocation?.getCurrentPosition(
      (p) => setMyPos({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }
    );
  }, []);

  // מבנה שנפתח בנייד – רענון המיקום להצגת המרחק
  useEffect(() => {
    if (selectedId && !window.matchMedia("(min-width: 900px)").matches) refreshPos();
  }, [selectedId, refreshPos]);

  /* ---------- טעינה ---------- */
  const loadBuildings = useCallback(() => {
    fetchBuildings()
      .then((b) => {
        setBuildings(b);
        setLoadError(null);
      })
      .catch((e) => setLoadError(e.message ?? "שגיאה בטעינת כתובות"));
  }, []);

  // נתונים נטענים רק אחרי כניסה מאושרת (השרת חוסם הכל בלי אסימון)
  const loggedIn = !!profile;
  useEffect(() => {
    if (!loggedIn) {
      stopSync();
      setBuildings([]);
      return;
    }
    loadBuildings();
    startSync();
    setBuildingsChangedHandler(loadBuildings);
    fetchConfig().then((c) => setImportProtected(c.importProtected)).catch(() => {});
  }, [loggedIn, loadBuildings]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const onMq = () => setIsWide(mq.matches);
    mq.addEventListener("change", onMq);
    return () => mq.removeEventListener("change", onMq);
  }, []);

  useEffect(() => localStorage.setItem(LS.layer, baseLayer), [baseLayer]);
  useEffect(() => localStorage.setItem(LS.labels, labelsOverlay ? "1" : "0"), [labelsOverlay]);
  useEffect(() => localStorage.setItem(LS.scope, scope), [scope]);

  /* ---------- משמרת: רישום, דופק, סיום ---------- */
  const saveProfile = useCallback((p: Profile | null) => {
    if (p) sessionStorage.setItem(LS.profile, JSON.stringify(p));
    else {
      sessionStorage.removeItem(LS.profile);
      setToken(null); // יציאה = ביטול הגישה במכשיר
    }
    setProfile(p);
  }, []);

  /** המשמרת הסתיימה (ע"י החפ"ק או ע"י הצוות) – חזרה למסך הרישום */
  const shiftEnded = useCallback(
    (notice: string | null) => {
      saveProfile(null);
      setShiftNotice(notice);
      setSelectedId(null);
      setOpenSceneId(null);
      setArrivalSheet(false);
      setMenuOpen(false);
      if (window.location.pathname !== "/field") window.history.replaceState(null, "", "/field");
    },
    [saveProfile]
  );

  // הגישה נפסלה בשרת (קוד משמרת הוחלף / קוד מאסטר עודכן / פג תוקף) – חזרה לטופס ההזדהות
  useEffect(() => {
    setAuthLostHandler((message, reason) => {
      const wasField = JSON.parse(sessionStorage.getItem(LS.profile) ?? "null")?.role === "field";
      saveProfile(null);
      setSelectedId(null);
      setOpenSceneId(null);
      setArrivalSheet(false);
      setMenuOpen(false);
      setDraft(null);
      setShiftNotice(reason === "code_changed" ? "🔑 קוד המשמרת הוחלף — נדרשת כניסה מחדש" : `🔒 ${message}`);
      if (wasField && window.location.pathname !== "/field") window.history.replaceState(null, "", "/field");
    });
    return () => setAuthLostHandler(() => {});
  }, [saveProfile]);
  // בפתיחה עם חיבור שמור – בדיקה שהגישה עדיין בתוקף (401 מחזיר לטופס)
  useEffect(() => {
    if (getToken()) checkAuth().catch(() => {});
  }, []);

  // דופק כל 30 שניות: מעדכן "נראה לאחרונה", ומגלה אם החפ"ק סיים את המשמרת
  useEffect(() => {
    if (profile?.role !== "field") return;
    let alive = true;
    const beat = async () => {
      try {
        const r = await shiftHeartbeat(profile, profile.shiftId);
        if (!alive) return;
        if (r.ended) shiftEnded("🏁 המשמרת הסתיימה ע\"י החפ\"ק");
        else if (r.unit && r.unit.id !== profile.shiftId) saveProfile({ ...profile, shiftId: r.unit.id });
      } catch {
        /* אין רשת – ננסה שוב בדופק הבא */
      }
    };
    // מיד אחרי רישום הבקשה startShift בדרך – הדופק הראשון מושהה כדי לא לרשום פעמיים
    const first = setTimeout(beat, profile.shiftId ? 0 : 8000);
    const t = setInterval(beat, 30000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [profile, shiftEnded, saveProfile]);

  // סנכרון חי (SSE): המשמרת של המכשיר הזה סומנה כמסתיימת
  const myShiftId = profile?.role === "field" ? profile.shiftId : undefined;
  const myShiftEnded = myShiftId ? !!sync.teams.get(myShiftId)?.endedAt : false;
  useEffect(() => {
    if (myShiftEnded) shiftEnded("🏁 המשמרת הסתיימה ע\"י החפ\"ק");
  }, [myShiftEnded, shiftEnded]);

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

  // "נפילה ודאית" חדשות שהמפקד טרם אישר שראה – קופצות בראש המסך
  const fallAlerts = useMemo(() => {
    if (profile?.role !== "commander") return [];
    const out: { b: Building; st: StatusRow; key: string }[] = [];
    for (const [id, st] of ops.statusById) {
      if (st.status !== "DAMAGE") continue;
      const key = `${id}@${st.updatedAt}`;
      const b = byId.get(id);
      if (b && !ackFalls.has(key)) out.push({ b, st, key });
    }
    return out.sort((a, c) => c.st.updatedAt.localeCompare(a.st.updatedAt));
  }, [profile?.role, ops.statusById, byId, ackFalls]);
  const prevAlertCount = useRef(0);
  useEffect(() => {
    if (fallAlerts.length > prevAlertCount.current) {
      const n = fallAlerts[0];
      showToast(`🔴 נפילה ודאית: ${addressLabel(n.b)} (${n.st.unit ?? n.st.reporter})`, "err");
      navigator.vibrate?.([300, 120, 300]);
    }
    prevAlertCount.current = fallAlerts.length;
  }, [fallAlerts, showToast]);
  const ackFall = (key: string) =>
    setAckFalls((prev) => {
      const next = new Set(prev).add(key);
      localStorage.setItem("hs.ackFalls", JSON.stringify([...next].slice(-300)));
      return next;
    });
  const selectedScenes = selected ? (ops.buildingScenes.get(selected.id) ?? []).map((id) => sync.scenes.get(id)!).filter(Boolean) : [];
  const openScene = openSceneId ? sync.scenes.get(openSceneId) ?? null : null;
  // סימולציה / תרגיל
  const sim = sync.sim;
  const drillScenes = useMemo(() => ops.scenes.filter((x) => x.isDrill), [ops.scenes]);
  useEffect(() => {
    if (!sim.active) {
      setView3d(false);
      auto3dDone.current = false;
    } else if (drillScenes.length && !auto3dDone.current) {
      // כניסה במצב תרגיל עם זירה פעילה – פתיחה אוטומטית בתלת-ממד (גם לכוחות בשטח)
      auto3dDone.current = true;
      setView3d(true);
    }
  }, [sim.active, drillScenes.length]);

  // כוחות פעילים בשטח (ללא משמרות שהסתיימו)
  const teams = useMemo(
    () => [...sync.teams.values()].filter((t) => !t.endedAt).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    [sync.teams]
  );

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

  // הנפילה הפעילה של הצוות: הגזרה שנבחרה, או המוקד שהצוות משויך אליו, או החדשה ביותר
  const fieldScene: Scene | null =
    profile?.role === "field"
      ? scopeScene ??
        ops.scenes.find((x) => x.forceUnit === profile.unit && x.forceTeam === profile.team) ??
        ops.scenes[0] ??
        null
      : null;

  /* ---------- פעולות ---------- */
  const doSetStatus = useCallback(
    async (b: Building, status: Status | null, extra?: { tags?: string[]; note?: string }, force = false): Promise<boolean> => {
      if (!profile) return false;
      const sceneIds = ops.buildingScenes.get(b.id) ?? [];
      if (!sceneIds.length) {
        // הרחבת שטח – דיווח על כתובת מחוץ לגזרה: השרת מצרף אותה לזירה של הכוח / הקרובה
        if (!status || !ops.scenes.length) {
          showToast("המבנה אינו בגזרת סריקה פעילה", "err");
          return false;
        }
        try {
          const rows = await setBuildingStatus(profile, b.id, {
            sceneIds: [], extend: true, extendSceneId: fieldScene?.id, status, tags: extra?.tags, note: extra?.note,
          });
          confirmStatus(rows);
          showToast(
            status === "CLEAR" ? `➕🟢 הרחבת שטח: ${addressLabel(b)} – נסרק - אין נפילה` : `➕🔴 הרחבת שטח – נפילה ודאית דווחה לחפ"ק: ${addressLabel(b)}`,
            "ok"
          );
          return true;
        } catch (e) {
          showToast(e instanceof ApiError ? e.message : "שגיאת תקשורת – הדיווח לא נשמר, נסה שוב", "err");
          return false;
        }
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
        if (status === "CLEAR") showToast(`🟢 ${addressLabel(b)} – נסרק - אין נפילה`, "ok");
        else if (status === "DAMAGE") showToast(`🔴 נפילה ודאית דווחה לחפ"ק: ${addressLabel(b)}`, "ok");
        else showToast(`↩️ הסימון אופס: ${addressLabel(b)}`);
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
    [profile, ops.buildingScenes, ops.scenes, fieldScene?.id, sync.statuses, showToast]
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
      if (s.isDrill && !draft.sceneId) {
        setScope(s.id);
        setView3d(true);
        auto3dDone.current = true;
      }
      showToast(draft.sceneId ? "הזירה עודכנה" : `${s.isDrill ? "🧪 תרגיל – " : "💥 "}נפתחה זירה: ${s.address ?? s.name}`, "ok");
      void syncNow();
    } catch (e: any) {
      showToast(e.message ?? "שגיאה בשמירת זירה", "err");
    }
  };

  const selectBuilding = (b: Building, fly = false) => {
    if (draft) return;
    if (isStreetCenter(b)) {
      // רחוב ללא מספרי בתים ממופים – ממקדים את המפה במרכז הרחוב
      setOpenSceneId(null);
      setSelectedId(null);
      if (!isWide) setView("map");
      mapRef.current?.flyTo(b.lat, b.lng, 18);
      mapRef.current?.highlight(b);
      showToast(
        profile?.role === "commander"
          ? `📍 ${b.street} – אין מספרי בתים ממופים. לפתיחת זירה: ➕ ובחירת הרחוב בחיפוש`
          : `📍 ${b.street} – מרכז הרחוב (אין מספרי בתים ממופים)`
      );
      return;
    }
    setOpenSceneId(null);
    setSheetFall(false);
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
    if (ok) showToast("📋 הדיווח הועתק – הדבק בקבוצת המפקדים", "ok");
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };

  /** סטטוס נפילה בוואטסאפ – פותח את וואטסאפ עם הודעה מעוצבת (וגם מעתיק) */
  const sendStatus = () => {
    if (!profile) return;
    const scenes = scopeScene ? [scopeScene] : ops.scenes;
    if (!scenes.length) return showToast("אין מוקדי נפילה פעילים", "err");
    const text = buildStatusMessage({
      scenes,
      membersOf: (id) => ops.members.get(id) ?? [],
      statusOf: (sid, bid) => sceneStatus(sync.statuses, sid, bid),
      commander: profile.name,
    });
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
    void copyText(text).then((ok) => ok && showToast("💬 הסטטוס נפתח בוואטסאפ (והועתק)", "ok"));
  };

  /** "טיפול באזור נפילה קיים" – דיווח התייצבות */
  const openArrival = () => {
    setSelectedId(null);
    setOpenSceneId(null);
    if (mobile) setMtab("falls");
    else setArrivalSheet(true);
    refreshPos();
  };

  /** סיום משמרת ע"י הצוות עצמו */
  const fieldEndShift = async () => {
    if (!profile || profile.role !== "field") return;
    const busy = ops.scenes.some((x) => x.forceUnit === profile.unit && x.forceTeam === profile.team && x.forceStatus !== "NONE");
    if (!confirm("לסיים את המשמרת? הצוות יוסר מרשימת הכוחות הפעילים בחפ\"ק" + (busy ? ", והזירה שבטיפולכם תחזור להמתין לכוח מחליף." : ".")))
      return;
    try {
      if (profile.shiftId) await endShift(profile, profile.shiftId);
      void syncNow();
      shiftEnded("🏁 המשמרת הסתיימה – תודה! ניתן להירשם מחדש למשמרת הבאה");
    } catch (e: any) {
      showToast(e?.message ?? "שגיאת תקשורת – נסה שוב", "err");
    }
  };
  const commanderExit = () => {
    if (confirm("לצאת מפאנל החפ\"ק? (ניתן להיכנס מחדש עם שם מפקד)")) saveProfile(null);
  };
  const reportArrival = async (sc: Scene) => {
    if (!profile) return;
    try {
      const s = await setForce(profile, sc.id, { action: "arrive" });
      upsertScene(s);
      setScope(s.id);
      setArrivalSheet(false);
      if (mobile) setMtab("list");
      mapRef.current?.fitScene(s);
      const t = sceneTimes(s, Date.now());
      showToast(`📍 התייצבות דווחה ב${s.address ?? s.name} · כוח הגיע תוך ${fmtDur(t.arrivalMs)}`, "ok");
      void syncNow();
    } catch (e: any) {
      showToast(e?.message ?? "שגיאה", "err");
    }
  };

  /* ---------- מסך כניסה ---------- */
  const routeMismatch = !!routeRole && profile?.role !== routeRole;
  if (!profile || editProfile || routeMismatch)
    return (
      <LoginScreen
        initial={profile}
        forcedRole={routeRole ?? (shiftNotice ? "field" : null)}
        notice={shiftNotice}
        onSave={async (p, secret) => {
          try {
            const r = p.role === "commander" ? await loginCommander(p.name, secret) : await loginField(secret, p.name);
            setToken(r.token);
            if (r.defaultPin) setTimeout(() => showToast("⚠️ קוד הכניסה למפקדים הוא ברירת המחדל (1234) – יש להחליפו (COMMANDER_PIN ב-Render)", "err"), 800);
          } catch (e: any) {
            return e instanceof ApiError ? e.message : "אין חיבור לשרת – נסה שוב";
          }
          saveProfile(p);
          setEditProfile(false);
          setShiftNotice(null);
          // רישום הכוח כ"פעיל בשטח" (משמרת חדשה, או חידוש משמרת קיימת של אותה ניידת + ציוות)
          if (p.role === "field")
            startShift(p)
              .then((u) => saveProfile({ ...p, shiftId: u.id }))
              .catch(() => showToast("הרישום למשמרת לא הושלם – ננסה שוב אוטומטית", "err"));
          // הכתובת משקפת את התפקיד – רענון / שמירה למסך הבית יחזירו לאותו פאנל
          const target = p.role === "commander" ? "/command" : "/field";
          // הכתובת משקפת את התפקיד; הקוד (?code=) לא נשאר בשורת הכתובת
          if (window.location.pathname !== target || window.location.search) window.history.replaceState(null, "", target);
          return null;
        }}
        onCancel={profile && !routeMismatch ? () => setEditProfile(false) : undefined}
      />
    );

  const connClass = !sync.online ? "off" : sync.live ? "live" : "poll";
  const connText = !sync.online ? "אין חיבור" : sync.live ? "מסונכרן בזמן אמת" : "סנכרון כל 3 שניות";
  const showPanel = isWide || mtab !== "map";
  const showMap = isWide || mtab === "map";
  const hot = ops.hot.filter((s) => !s.clearedAt);
  const sheetOpen = !!(selected || openScene || draft || scenesSheet || arrivalSheet);
  const show3d = view3d && !picking;
  // הזירה שמוצגת בבר העליון במובייל
  const headScene: Scene | null = isCmd ? scopeScene ?? hot[0] ?? ops.scenes[0] ?? null : fieldScene;
  // כפתור "🎯 לזירה": הזירה הנבחרת (מפקד) או הזירה של הצוות (שטח)
  const focusScene: Scene | null = isCmd ? scopeScene : scopeScene ?? fieldScene;
  const pendingCount = stats.pending;

  /** בחירת היקף: כל העיר / זירה אחת */
  const scopeChips = (allLabel: string) => (
    <div className="c2-scope chips scroll pad">
      <button className={`chip ${!scopeScene ? "on" : ""}`} onClick={() => setScope("all")}>
        {allLabel}
      </button>
      {ops.scenes.map((s) => (
        <button key={s.id} className={`chip ${scopeScene?.id === s.id ? "on" : ""} ${s.forceStatus === "NONE" && !s.clearedAt ? "chip-hot" : ""}`} onClick={() => setScope(s.id)}>
          {s.isDrill ? "🧪" : s.clearedAt ? "✅" : s.forceStatus === "NONE" ? "🚨" : "💥"} {s.address ?? s.name}
        </button>
      ))}
    </div>
  );

  /** כרטיסי מוקדי נפילה עם "הגעתי למוקד" – לשונית במובייל, גיליון במחשב */
  const fallCards = () => (
    <>
      {ops.scenes.length === 0 && <div className="empty-state">אין מוקדי נפילה פעילים כרגע.</div>}
      {[...ops.scenes]
        .map((sc) => ({ sc, d: myPos ? distanceM(myPos.lat, myPos.lng, sc.centerLat, sc.centerLng) : null }))
        .sort((a, b) =>
          a.d !== null && b.d !== null ? a.d - b.d : Number(b.sc.forceStatus === "NONE") - Number(a.sc.forceStatus === "NONE")
        )
        .map(({ sc, d }) => {
          const isHot = sc.forceStatus === "NONE" && !sc.clearedAt;
          const mine = profile.role === "field" && sc.forceUnit === profile.unit && sc.forceTeam === profile.team && sc.forceStatus === "ARRIVED";
          return (
            <div key={sc.id} className={`fall-row fall-card-m ${isHot ? "hot" : ""} ${sc.clearedAt ? "cleared" : ""}`}>
              <button className="fcm-head" onClick={() => openFall(sc.id)}>
                <b>{sc.isDrill ? "🧪" : sc.clearedAt ? "✅" : isHot ? "🚨" : "💥"} {sc.address ?? sc.name}</b>
                <span className="fcm-dist">{d !== null ? `📍 ${fmtDist(d)} ממך` : fmtTime(sc.createdAt)}</span>
              </button>
              <SceneTimer scene={sc} compact />
              <div className={`fall-force ${isHot ? "hot" : ""}`}>{isHot ? "⚠️ אין כוח במוקד" : sc.clearedAt ? "✅ זוכה ע\"י חבלן" : `🚓 ${forceLabel(sc)}`}</div>
              {mine ? (
                <div className="row-btns">
                  <span className="pill-ok">✓ אתם רשומים במוקד</span>
                  <button className="btn btn-ghost" onClick={() => { setScope(sc.id); setArrivalSheet(false); setMtab("list"); }}>
                    📋 לרשימת הסריקה
                  </button>
                </div>
              ) : (
                <button className="btn btn-arrive btn-lg fcm-arrive" onClick={() => reportArrival(sc)}>
                  📍 הגעתי למוקד הנפילה
                </button>
              )}
              <button className="fcm-map" onClick={() => { setMtab("map"); setArrivalSheet(false); setTimeout(() => mapRef.current?.fitScene(sc), 60); }}>
                🗺️ הצג במפה
              </button>
            </div>
          );
        })}
    </>
  );

  const reportScenes = scopeScene ? [scopeScene] : ops.scenes;
  const reportPreview =
    mobile && mtab === "reports" && reportScenes.length && profile
      ? (reportKind === "report" ? buildCommanderSummary : buildStatusMessage)({
          scenes: reportScenes,
          membersOf: (id) => ops.members.get(id) ?? [],
          statusOf: (sid, bid) => sceneStatus(sync.statuses, sid, bid),
          commander: profile.name,
        })
      : "";

  const toggleSim = async () => {
    const next = !sim.active;
    if (
      !confirm(
        next
          ? "להפעיל מצב סימולציה / תרגיל?\nכל המסכים (כולל כוחות בשטח) יציגו באנר תרגיל, וכל נפילה חדשה תיפתח כזירת תרגיל עם הדמיית תלת-ממד."
          : `לסיים את התרגיל?${drillScenes.length ? `\n${drillScenes.length} זירות התרגיל ייסגרו.` : ""}`
      )
    )
      return;
    try {
      const r = await setSimulation(profile, next);
      showToast(next ? "🧪 מצב סימולציה / תרגיל הופעל" : `התרגיל הסתיים${r.closed ? ` · ${r.closed} זירות תרגיל נסגרו` : ""}`, "ok");
      void syncNow();
    } catch (e: any) {
      showToast(e?.message ?? "שגיאה", "err");
    }
  };

  return (
    <div className={`app ${isWide ? "wide" : "mobile"} role-${profile.role}`}>
      {/* ---------- בר עליון ---------- */}
      <header className={`topbar ${mobile ? "m-top" : ""}`}>
        {mobile ? (
          <>
            <div className="m-head">
              <button className="m-id" onClick={() => setMenuOpen((v) => !v)} aria-label="תפריט">
                <span className={`conn ${connClass}`} title={connText} />
                <span className="m-id-tx">
                  <b>{isCmd ? `🎖️ ${profile.name}` : `🚓 ${profile.unit}`}</b>
                  <small>{isCmd ? "חפ\"ק מפקד כוח" : `ציוות ${profile.team}`} ▾</small>
                </span>
              </button>
              {headScene ? (
                <button className={`m-timer ${headScene.forceStatus === "NONE" && !headScene.clearedAt ? "hot" : ""}`} onClick={() => openFall(headScene.id)}>
                  <span className="m-timer-addr">{headScene.isDrill ? "🧪" : "💥"} {headScene.address ?? headScene.name}</span>
                  <span className="m-timer-row">
                    <MiniTimer scene={headScene} />
                    {(() => {
                      const st = sceneStats(headScene.id);
                      return st.total ? <span className={`m-count ${st.pending ? "" : "done"}`} title="נסרקו מתוך מבני הגזרה">{st.scanned}/{st.total}</span> : null;
                    })()}
                  </span>
                </button>
              ) : (
                <span className="m-timer none">אין נפילה פעילה</span>
              )}
              {isCmd && (
                <button className="m-addfall" onClick={() => startDraft(null, null)} disabled={!!draft} title="הוספת נפילה חדשה לסריקה">
                  <span>➕</span>
                  <small>נפילה</small>
                </button>
              )}
              <button className="m-exit" onClick={isCmd ? commanderExit : fieldEndShift} title={isCmd ? "יציאה" : "סיום משמרת"}>
                <span>{isCmd ? "🚪" : "🏁"}</span>
                <small>{isCmd ? "יציאה" : "סיום"}</small>
              </button>
            </div>
            {sim.active && <div className="m-sim" role="alert">🧪 מצב תרגיל פעיל · אינו אירוע אמת</div>}
          </>
        ) : (
          <>
        {sim.active && (
            <div className="sim-banner" role="alert">
              🧪 {SIM_BANNER}
            </div>
          )}
          <div className="topbar-row">
            <SearchBar buildings={allBuildings} onSelect={(b) => selectBuilding(b, true)} />
            {isCmd && (
              <button className="btn top-addfall" onClick={() => startDraft(null, null)} disabled={!!draft}>
                ➕ הוספת נפילה לסריקה
              </button>
            )}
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
                    {s.address ?? s.name} · {awaitingReplacement(s) ? "ממתין לכוח מחליף" : fmtTime(s.createdAt)}
                  </button>
                ))}
              </div>
            </div>
          )}
  
          {isCmd ? (
            <div className="ops-banner cmd-banner">
              <div className="ops-id" onClick={() => setEditProfile(true)}>
                <span className={`conn ${connClass}`} title={connText} />
                <div>
                  <small>חפ"ק מפקד כוח</small>
                  <b>🎖️ {profile.name}</b>
                </div>
              </div>
              <button
                className={`sim-toggle ${sim.active ? "on" : ""}`}
                onClick={toggleSim}
                title="מצב סימולציה / תרגיל"
              >
                <span>🧪</span>
                <small>{sim.active ? "תרגיל פעיל" : "מצב סימולציה / תרגיל"}</small>
              </button>
              <ShiftCodeBox profile={profile} compact onToast={showToast} />
              <button
                className={`units-chip ${teams.length ? "" : "empty"}`}
                onClick={() => {
                  setC2Tab("units");
                  if (!isWide) setView("panel");
                }}
              >
                <b>🚓 {teams.length}</b>
                <small>ניידות בשטח</small>
              </button>
              <div className="ops-timers">
                {ops.scenes.length === 0 && <span className="muted small">אין מוקדי נפילה פעילים</span>}
                {ops.scenes.map((sc) => (
                  <button key={sc.id} className={`timer-chip ${sc.forceStatus === "NONE" && !sc.clearedAt ? "hot" : ""} ${sc.completedAt ? "done" : ""}`} onClick={() => openFall(sc.id)}>
                    <b>{sc.address ?? sc.name}</b>
                    <SceneTimer scene={sc} compact />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="ops-banner field-banner">
              <div className="ops-id" onClick={() => setEditProfile(true)}>
                <span className={`conn ${connClass}`} title={connText} />
                <div>
                  <small>ציוות {profile.team} · {profile.name} & {profile.partner}</small>
                  <b>🚓 {profile.unit}</b>
                </div>
              </div>
              {fieldScene ? (
                <button className={`timer-chip big ${fieldScene.forceStatus === "NONE" && !fieldScene.clearedAt ? "hot" : ""} ${fieldScene.completedAt ? "done" : ""}`} onClick={() => openFall(fieldScene.id)}>
                  <b>💥 {fieldScene.address ?? fieldScene.name}</b>
                  <SceneTimer scene={fieldScene} compact />
                </button>
              ) : (
                <span className="muted small">אין נפילה פעילה</span>
              )}
            </div>
          )}
          <div className="stats stats-row">
            <div className="stat"><b>{stats.total}</b><small>בגזרה</small></div>
            <div className="stat s-yellow"><b>{stats.pending}</b><small>ממתינים</small></div>
            <div className="stat s-green"><b>{stats.clear}</b><small>אין נפילה</small></div>
            <div className="stat s-red"><b>{stats.damage}</b><small>נפילה ודאית</small></div>
            <div className="stat s-pct"><b>{stats.pct}%</b><small>נסרק</small></div>
          </div>
          <div className="progress" title={`${stats.scanned} מתוך ${stats.total}`}>
            <span className="p-green" style={{ width: `${(stats.clear / Math.max(1, stats.total)) * 100}%` }} />
            <span className="p-red" style={{ width: `${(stats.damage / Math.max(1, stats.total)) * 100}%` }} />
          </div>
          </>
        )}

        {fallAlerts.length > 0 && (
          <div className="fall-alert-strip" role="alert">
            <b>🔴 נפילה ודאית דווחה מהשטח:</b>
            <div className="hot-list">
              {fallAlerts.map(({ b, st, key }) => (
                <span key={key} className="fa-item">
                  <button onClick={() => { selectBuilding(b, true); ackFall(key); }}>
                    {addressLabel(b)} · {st.unit ?? st.reporter} · {fmtTime(st.updatedAt)}
                    {st.note ? ` · 📝 ${st.note}` : ""}
                  </button>
                  <button className="fa-ack" title="ראיתי" onClick={() => ackFall(key)}>✓</button>
                </span>
              ))}
            </div>
          </div>
        )}

        {menuOpen && (
          <div className="menu" onClick={() => setMenuOpen(false)}>
            <div className="menu-user">{isCmd ? "🎖️" : "🚓"} {profileLabel(profile)}{!isCmd && <div className="small">{profile.name}, {profile.partner}</div>}</div>
            <button onClick={() => setEditProfile(true)}>{isCmd ? "🔄 החלפת מפקד / משמרת" : "✏️ עדכון פרטי ציוות"}</button>
            {isCmd && <button onClick={() => startDraft(null, null)}>➕ הוספת זירת נפילה חדשה</button>}
            {isCmd && (
              <button onClick={() => (mobile ? setMtab("status") : setC2Tab("units"))}>🔑 קוד משמרת לכוחות</button>
            )}
            {isCmd && <button onClick={copySummary}>📋 העתק סיכום למפקדים (וואטסאפ)</button>}
            <button onClick={() => setScenesSheet(true)}>💥 רשימת מוקדי נפילה</button>
            {isCmd && <button onClick={() => setImportOpen(true)}>📥 ייבוא / עדכון קובץ כתובות</button>}
            <button onClick={() => setLabelsOverlay((v) => !v)}>
              {labelsOverlay ? "🏷️ הסתר שמות רחובות מעל התצ\"א" : "🏷️ הצג שמות רחובות מעל התצ\"א"}
            </button>
            {profile.role === "field" ? (
              <button className="menu-danger" onClick={fieldEndShift}>
                🏁 סיום משמרת / יציאה
              </button>
            ) : (
              <button onClick={() => saveProfile(null)}>🚪 יציאה</button>
            )}
            <div className="menu-foot muted small">
              {buildings.length.toLocaleString("he-IL")} מבנים במערכת · {connText}
            </div>
          </div>
        )}
      </header>

      {loadError && <div className="banner err">⚠️ {loadError} <button onClick={loadBuildings}>נסה שוב</button></div>}
      {!sync.online && <div className="banner warn">⚠️ אין חיבור לשרת – מנסה להתחבר מחדש…</div>}

      <main className="main">
        <div className={"map-wrap" + (show3d ? " is3d" : "")} style={{ display: showMap ? undefined : "none" }}>
          <MapView
            ref={mapRef}
            buildings={buildings}
            scenes={ops.scenes}
            focusSceneId={openSceneId ?? scopeScene?.id ?? null}
            inSceneIds={ops.sectorIds}
            extIds={ops.extIds}
            serials={noAddrSerials}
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
          {mobile && (
            <div className="m-map-top">
              <SearchBar buildings={allBuildings} onSelect={(b) => selectBuilding(b, true)} />
              <div className="m-legend">
                <span>🟡 ממתין</span>
                <i>|</i>
                <span>🟢 נסרק</span>
                <i>|</i>
                <span>🔴 נפילה ודאית</span>
              </div>
            </div>
          )}
          <div className="map-fabs">
            {mobile && isCmd && (
              <button className={`fab fab-sim ${sim.active ? "on" : ""}`} onClick={toggleSim} title="מצב תרגיל">
                🧪<small>{sim.active ? "תרגיל פעיל" : "מצב תרגיל"}</small>
              </button>
            )}
            <button className={`fab fab-3d ${view3d ? "on" : ""}`} onClick={() => setView3d((v) => !v)} title="תצוגת 3D / 2D">
              🧊<small>{view3d ? "תצוגת 2D" : "תצוגת 3D"}</small>
            </button>
            <button className="fab" onClick={() => setBaseLayer((l) => (l === "sat" ? "street" : "sat"))} title="החלפת שכבה">
              {baseLayer === "sat" ? "🗺️" : "🛰️"}
              <small>{baseLayer === "sat" ? "מפה" : "תצ\"א"}</small>
            </button>
            <button className="fab fab-gps" onClick={() => { mapRef.current?.locate(); refreshPos(); }} title="המיקום שלי">
              📍<small>המיקום שלי</small>
            </button>
            {ops.scenes.length > 0 && (
              <button
                className="fab fab-scene"
                onClick={() =>
                  focusScene
                    ? mapRef.current?.fitScene(focusScene)
                    : mapRef.current?.fitPoints(ops.scenes.map((x) => ({ lat: x.centerLat, lng: x.centerLng })))
                }
                title={focusScene ? "חזרה לזירה" : "כל המוקדים"}
              >
                🎯<small>{focusScene ? "לזירה" : "מוקדים"}</small>
              </button>
            )}
          </div>
          {mobile && isCmd && !draft && (
            <button className="m-add-fall" onClick={() => startDraft(null, null)}>
              ➕ הגדרת נפילה וסריקה
            </button>
          )}
          {show3d && (
            <Suspense fallback={<div className="sim3d sim3d-loading">טוען תצוגת תלת-ממד…</div>}>
              <Sim3DView
                buildings={buildings}
                scenes={ops.scenes}
                focusSceneId={openSceneId ?? scopeScene?.id ?? null}
                inSceneIds={ops.sectorIds}
                statusById={ops.statusById}
                onBuildingClick={(b) => { setSheetFall(false); setSelectedId(b.id); }}
                onSceneClick={(id) => openFall(id, false)}
                onClose={() => setView3d(false)}
                drillMode={sim.active}
              />
            </Suspense>
          )}
          {picking && <div className="hint pick">👆 לחץ על המפה במקום הנפילה</div>}
          <div className="map-legend desk-only">
            <span><i className="lg-y" />ממתין לסריקה</span>
            <span><i className="lg-g" />נסרק - אין נפילה</span>
            <span><i className="lg-r" />נפילה ודאית</span>
          </div>
          {!picking && !ops.scenes.length && !sheetOpen && (
            <div className="hint">{isCmd ? "אין מוקדי נפילה. ➕ הוספת זירה או לחיצה ארוכה על המפה" : "אין מוקדי נפילה פעילים כרגע"}</div>
          )}
        </div>

        {showPanel && (
          <div className={`list-wrap ${mobile ? "m-page" : ""}`}>
            {mobile && mtab === "falls" ? (
              <div className="m-falls">
                <div className="m-page-head">
                  <h2>💥 מוקדי נפילה פעילים ({ops.scenes.length})</h2>
                  <small className="muted">בחר את המוקד שאליו הגעתם – שעון ההמתנה לכוח ייעצר וזמן ההגעה יתועד</small>
                </div>
                {fallCards()}
              </div>
            ) : mobile && mtab === "reports" ? (
              <div className="m-reports">
                <div className="m-page-head">
                  <h2>📤 דיווחים</h2>
                  <small className="muted">היקף הדיווח:</small>
                </div>
                {scopeChips(`🏙️ כל העיר (${ops.scenes.length})`)}
                <div className="rep-btns">
                  <button className="rep-btn rep-copy" disabled={!reportScenes.length} onClick={copySummary}>
                    <span>📋</span>העתק דיווח
                  </button>
                  <button className="rep-btn rep-wa" disabled={!reportScenes.length} onClick={sendStatus}>
                    <span>💬</span>סטטוס נפילה בוואטסאפ
                  </button>
                </div>
                <div className="rep-preview-head">
                  <b>👁️ תצוגה מקדימה</b>
                  <div className="seg small-seg">
                    <button className={reportKind === "report" ? "on" : ""} onClick={() => setReportKind("report")}>העתק דיווח</button>
                    <button className={reportKind === "status" ? "on" : ""} onClick={() => setReportKind("status")}>סטטוס וואטסאפ</button>
                  </div>
                </div>
                <pre className="rep-preview">{reportPreview || "אין מוקדי נפילה פעילים – אין מה לדווח."}</pre>
              </div>
            ) : mobile && !isCmd ? (
              <div className="m-list">
                {ops.scenes.length > 1 && scopeChips("כל הגזרות")}
                {scopeScene && (
                  <button className="fall-mini" onClick={() => openFall(scopeScene.id)}>
                    💥 {scopeScene.address ?? scopeScene.name} · {scopeScene.clearedAt ? "✅ זוכה ע\"י חבלן" : forceLabel(scopeScene)} ◀
                  </button>
                )}
                {ops.scenes.length ? (
                  <MobileScanList
                    inScene={scopeMembers}
                    statusOf={statusOfScope}
                    onClear={(b) => void doSetStatus(b, "CLEAR")}
                    onFall={(b) => {
                      setOpenSceneId(null);
                      setSheetFall(true);
                      setSelectedId(b.id);
                      refreshPos();
                    }}
                    onOpen={(b) => {
                      setSheetFall(false);
                      selectBuilding(b);
                    }}
                    onFocus={(b) => {
                      setSheetFall(false);
                      setMtab("map");
                      setTimeout(() => selectBuilding(b, true), 60);
                    }}
                  />
                ) : (
                  <div className="empty-state">אין גזרות סריקה פעילות כרגע.</div>
                )}
              </div>
            ) : isCmd ? (
              <CommandPanel
                stacked={mobile}
                intro={
                  mobile ? (
                    <>
                    <ShiftCodeBox profile={profile} onToast={showToast} />
                    <div className="m-stats">
                      <div className="stat"><b>{stats.total}</b><small>בגזרה</small></div>
                      <div className="stat s-yellow"><b>{stats.pending}</b><small>ממתינים</small></div>
                      <div className="stat s-green"><b>{stats.clear}</b><small>אין נפילה</small></div>
                      <div className="stat s-red"><b>{stats.damage}</b><small>נפילה ודאית</small></div>
                      <div className="stat s-pct"><b>{stats.pct}%</b><small>נסרק</small></div>
                    </div>
                    </>
                  ) : c2Tab === "units" ? (
                    <ShiftCodeBox profile={profile} onToast={showToast} />
                  ) : undefined
                }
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
                units={teams}
                tab={c2Tab}
                onTabChange={setC2Tab}
                onEndShift={async (u) => {
                  const sc = unitScene(u, ops.scenes);
                  if (!confirm(`לסיים משמרת ל-${u.unit} · ציוות ${u.teamNo} (${u.name}, ${u.partner})?${sc ? `\nהשיוך לזירה ${sc.address ?? sc.name} יוסר והזירה תחזור להתריע "ממתין לכוח מחליף".` : ""}`))
                    return;
                  try {
                    const r = await endShift(profile, u.id);
                    showToast(`🏁 ${u.unit} הוצא מהשטח${r.released ? ` · ${r.released} זירות ממתינות לכוח מחליף` : ""}`, "ok");
                    void syncNow();
                  } catch (e: any) {
                    showToast(e?.message ?? "שגיאה", "err");
                  }
                }}
                onEndAllShifts={async () => {
                  if (!confirm(`חילוף משמרת: להוציא את כל ${teams.length} הכוחות מהשטח?\nכל השיוכים לזירות יוסרו והזירות יחזרו להתריע "ממתין לכוח מחליף".`)) return;
                  try {
                    const r = await endAllShifts(profile);
                    showToast(`🔄 המשמרת נוקתה: ${r.ended} כוחות הוצאו${r.released ? ` · ${r.released} זירות ממתינות לכוח מחליף` : ""}`, "ok");
                    void syncNow();
                  } catch (e: any) {
                    showToast(e?.message ?? "שגיאה", "err");
                  }
                }}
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

      {/* ---------- סרגל תחתון: מובייל – 3 לשוניות ניווט; מחשב – פעולות ---------- */}
      {mobile ? (
        <nav className="m-tabs" role="tablist">
          {(isCmd
            ? [
                { k: "map" as MTab, ic: "🗺️", label: "מפה וזירות", badge: 0, alert: false },
                { k: "status" as MTab, ic: "📊", label: "סטטוס וכוחות", badge: hot.length || stats.damage, alert: hot.length > 0 || stats.damage > 0 },
                { k: "reports" as MTab, ic: "📤", label: "דיווחים", badge: 0, alert: false },
              ]
            : [
                { k: "map" as MTab, ic: "🗺️", label: "מפה", badge: 0, alert: false },
                { k: "list" as MTab, ic: "📋", label: "רשימת סריקה", badge: pendingCount, alert: false },
                { k: "falls" as MTab, ic: "💥", label: "מוקדי נפילה", badge: hot.length || ops.scenes.length, alert: hot.length > 0 },
              ]
          ).map((t) => (
            <button
              key={t.k}
              role="tab"
              aria-selected={mtab === t.k}
              className={`m-tab ${mtab === t.k ? "on" : ""}`}
              onClick={() => {
                setMtab(t.k);
                setSelectedId(null);
                setMenuOpen(false);
                if (t.k === "falls") refreshPos();
              }}
            >
              <span className="m-tab-ic">
                {t.ic}
                {t.badge > 0 && <i className={`m-badge ${t.alert ? "alert" : ""}`}>{t.badge > 99 ? "99+" : t.badge}</i>}
              </span>
              {t.label}
            </button>
          ))}
        </nav>
      ) : (
        <nav className={`bottombar ${isCmd ? "cmd-bar" : "field-bar"}`}>
          {isCmd ? (
            <>
              <button className="bb bb-cmd bb-sector" onClick={() => startDraft(null, null)}>
                <span>🎯</span>הגדר רדיוס / רחובות לסריקה
              </button>
              <button className="bb bb-cmd bb-report" disabled={!ops.scenes.length} onClick={copySummary}>
                <span>📋</span>העתק דיווח
              </button>
              <button className="bb bb-cmd bb-wa" disabled={!ops.scenes.length} onClick={sendStatus}>
                <span>💬</span>סטטוס נפילה בוואטסאפ
              </button>
            </>
          ) : (
            <>
              <button className="bb bb-arrive" onClick={openArrival}>
                <span>🚓</span>טיפול באזור נפילה קיים
              </button>
            </>
          )}
        </nav>
      )}

      {/* ---------- גיליונות ---------- */}
      {selected && !draft && !openScene && (
        <BuildingSheet
          building={selected}
          profile={profile}
          scenes={selectedScenes}
          status={ops.statusById.get(selected.id)}
          onClose={() => { setSelectedId(null); setSheetFall(false); }}
          onSetStatus={(s, extra) => doSetStatus(selected, s, extra)}
          myPos={myPos}
          initialFall={sheetFall}
          onOpenSceneHere={isCmd ? (b) => startDraft(b.lat, b.lng) : undefined}
          isExt={ops.extIds.has(selected.id)}
          extendTarget={
            !isCmd && !selectedScenes.length && ops.scenes.length
              ? fieldScene ??
                [...ops.scenes].sort(
                  (a, c) => distanceM(a.centerLat, a.centerLng, selected.lat, selected.lng) - distanceM(c.centerLat, c.centerLng, selected.lat, selected.lng)
                )[0]
              : null
          }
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
          onClearance={(c) => sceneAction(() => setClearance(profile, openScene.id, c), c ? "✅ אישור חבלן הופץ לכל הכוחות" : "אישור החבלן בוטל")}
          onSimDamage={(lvl) => sceneAction(() => setSimDamage(profile, openScene.id, lvl), "🧪 רמת הנזק בהדמיה עודכנה")}
          onShow3d={() => {
            setScope(openScene.id);
            setView3d(true);
          }}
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
          searchBuildings={allBuildings}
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
                  <div className={`fall-force ${isHot ? "hot" : ""}`}>{isHot ? `⚠️ ${hotLabel(s)}` : s.clearedAt ? "✅ זוכה ע\"י חבלן" : `🚓 ${forceLabel(s)}`}</div>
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
      {arrivalSheet && (
        <div className="sheet" role="dialog">
          <div className="sheet-handle" onClick={() => setArrivalSheet(false)} />
          <div className="sheet-head">
            <div>
              <h3>🚓 טיפול באזור נפילה קיים</h3>
              <div className="muted small">בחר את המוקד שאליו הגעתם – שעון ההמתנה לכוח ייעצר וזמן ההגעה יתועד</div>
            </div>
            <button className="icon-btn" onClick={() => setArrivalSheet(false)}>✕</button>
          </div>
          <div className="sheet-body">{fallCards()}</div>
        </div>
      )}
      {importOpen && <ImportModal protectedImport={importProtected} onDone={loadBuildings} onClose={() => setImportOpen(false)} />}
      {toast && <div className={`toast ${toast.kind ?? ""}`}>{toast.text}</div>}
    </div>
  );
}

