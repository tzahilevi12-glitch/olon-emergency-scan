import { useSyncExternalStore } from "react";
import { ApiError, authLost, fetchSync, getToken } from "./api";
import type { Scene, SimState, StatusRow, Team } from "./types";

/**
 * מאגר סנכרון צוותי:
 *  - Polling כל 3 שניות ל-/api/sync?since=...
 *  - ערוץ SSE (/api/events) שמקפיץ סנכרון מיידי כשמכשיר אחר מעדכן
 */
export interface SyncState {
  scenes: Map<string, Scene>; // זירות פתוחות
  statuses: Map<string, StatusRow>; // key = sceneId|buildingId
  teams: Map<string, Team>; // צוותי שטח פעילים
  sim: SimState; // מצב סימולציה / תרגיל
  online: boolean;
  live: boolean; // SSE מחובר
  lastSync: number;
}

const POLL_MS = 3000;
export const statusKey = (sceneId: string, buildingId: string) => `${sceneId}|${buildingId}`;

let state: SyncState = { scenes: new Map(), statuses: new Map(), teams: new Map(), sim: { active: false, startedAt: null, startedBy: null }, online: true, live: false, lastSync: 0 };
const listeners = new Set<() => void>();
let since = 0;
let inflight: Promise<void> | null = null;
let again = false;
// עדכונים אופטימיים ממתינים – לא לדרוס אותם בתוצאת סנכרון ישנה
const pending = new Map<string, StatusRow>();

function emit(next: Partial<SyncState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function syncNow(): Promise<void> {
  if (!getToken()) return Promise.resolve(); // לא מחובר – אין גישה לנתונים
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    try {
      const res = await fetchSync(since);
      const scenes = res.full ? new Map<string, Scene>() : new Map(state.scenes);
      for (const s of res.scenes) {
        if (s.closedAt) scenes.delete(s.id);
        else scenes.set(s.id, s);
      }
      const statuses = res.full ? new Map<string, StatusRow>() : new Map(state.statuses);
      for (const r of res.statuses) {
        const k = statusKey(r.sceneId, r.buildingId);
        const cur = statuses.get(k);
        if (cur && !cur.pending && new Date(cur.updatedAt) > new Date(r.updatedAt)) continue;
        if (r.status === null) statuses.delete(k);
        else statuses.set(k, r);
      }
      for (const [k, p] of pending) {
        if (p.status === null) statuses.delete(k);
        else statuses.set(k, p);
      }
      // ניקוי סטטוסים של זירות שנסגרו
      for (const [k, r] of statuses) if (!scenes.has(r.sceneId)) statuses.delete(k);
      // כוחות בשטח: נשמרים גם רשומות של משמרות שהסתיימו (endedAt) – כך מכשיר השטח מזהה שהוצא ע"י החפ"ק
      const teams = res.full ? new Map<string, Team>() : new Map(state.teams);
      for (const t of res.units ?? []) teams.set(t.id, t);
      since = res.serverTime;
      emit({ scenes, statuses, teams, sim: res.sim ?? state.sim, online: true, lastSync: Date.now() });
    } catch (e) {
      // 401 מטופל ע"י מנגנון ההתחברות (חזרה למסך הכניסה) – זו לא תקלת רשת
      if (!(e instanceof ApiError && e.status === 401)) emit({ online: false });
    } finally {
      inflight = null;
      if (again) {
        again = false;
        void syncNow();
      }
    }
  })();
  return inflight;
}

export function applyOptimistic(row: StatusRow) {
  const k = statusKey(row.sceneId, row.buildingId);
  pending.set(k, { ...row, pending: true });
  const statuses = new Map(state.statuses);
  if (row.status === null) statuses.delete(k);
  else statuses.set(k, { ...row, pending: true });
  emit({ statuses });
}

export function confirmStatus(rows: StatusRow[]) {
  const statuses = new Map(state.statuses);
  for (const row of rows) {
    const k = statusKey(row.sceneId, row.buildingId);
    pending.delete(k);
    if (row.status === null) statuses.delete(k);
    else statuses.set(k, row);
  }
  emit({ statuses });
}

export function revertOptimistic(previous: { sceneId: string; buildingId: string; row: StatusRow | undefined }[]) {
  const statuses = new Map(state.statuses);
  for (const p of previous) {
    const k = statusKey(p.sceneId, p.buildingId);
    pending.delete(k);
    if (p.row) statuses.set(k, p.row);
    else statuses.delete(k);
  }
  emit({ statuses });
  void syncNow();
}

export const getState = () => state;

export function upsertScene(scene: Scene) {
  const scenes = new Map(state.scenes);
  if (scene.closedAt) scenes.delete(scene.id);
  else scenes.set(scene.id, scene);
  emit({ scenes });
}

let started = false;
let onBuildingsChanged: (() => void) | null = null;
export function setBuildingsChangedHandler(fn: () => void) {
  onBuildingsChanged = fn;
}

let pollTimer: number | undefined;
let es: EventSource | null = null;
let reconnectTimer: number | undefined;
const shiftCodeListeners = new Set<() => void>();
/** האזנה להחלפת קוד משמרת (נשלח למפקדים בלבד). מחזיר פונקציית ביטול */
export function onShiftCodeChanged(fn: () => void) {
  shiftCodeListeners.add(fn);
  return () => void shiftCodeListeners.delete(fn);
}

function onVisible() {
  if (document.visibilityState === "visible") void syncNow();
}
function onOnline() {
  void syncNow();
}

/** מתחיל סנכרון (אחרי כניסה מאושרת). קריאה חוזרת – ללא השפעה */
export function startSync() {
  if (started) return;
  started = true;
  void syncNow();
  pollTimer = window.setInterval(() => void syncNow(), POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);

  let timer: number | undefined;
  const connect = () => {
    const token = getToken();
    if (!started || !token) return;
    es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    es.onopen = () => emit({ live: true });
    es.addEventListener("change", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void syncNow(), 100);
    });
    es.addEventListener("buildings", () => onBuildingsChanged?.());
    es.addEventListener("shift-code", () => shiftCodeListeners.forEach((f) => f()));
    // השרת סגר את החיבור כי קוד המשמרת הוחלף
    es.addEventListener("auth", (ev) => {
      es?.close();
      es = null;
      let reason = "code_changed";
      try {
        reason = JSON.parse((ev as MessageEvent).data).reason ?? reason;
      } catch {
        /* ברירת מחדל */
      }
      authLost(
        reason === "pin_changed" ? "קוד הכניסה למפקדים עודכן — נדרשת כניסה מחדש" : "קוד המשמרת הוחלף — נדרשת כניסה מחדש",
        reason
      );
    });
    es.onerror = () => {
      emit({ live: false });
      // הדפדפן מתחבר מחדש אוטומטית; אם נסגר לגמרי (למשל 401) – ננסה שוב, והסנכרון יגלה אם הגישה נפסלה
      if (es && es.readyState === EventSource.CLOSED) {
        es = null;
        reconnectTimer = window.setTimeout(connect, 5000);
        void syncNow();
      }
    };
  };
  if ("EventSource" in window) connect();
}

/** יציאה / ניתוק: עצירת הסנכרון וניקוי כל הנתונים מהזיכרון */
export function stopSync() {
  started = false;
  clearInterval(pollTimer);
  clearTimeout(reconnectTimer);
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener("online", onOnline);
  es?.close();
  es = null;
  since = 0;
  pending.clear();
  emit({ scenes: new Map(), statuses: new Map(), teams: new Map(), sim: { active: false, startedAt: null, startedBy: null }, live: false, online: true, lastSync: 0 });
}

export function useSync(): SyncState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state
  );
}
