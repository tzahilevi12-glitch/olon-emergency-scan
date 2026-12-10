import type {
  AgencyKey, AgencyStatus, Building, HistoryEvent, Profile, Scene, SceneLogEvent, SimDamage, SimState, Status, StatusRow, Team,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any) {
    super(message);
  }
}

/* ---------- אסימון גישה (נשמר ללשונית בלבד, כמו פרטי ההתחברות) ---------- */
const TOKEN_KEY = "hs.token";
export const getToken = () => sessionStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY));

/** הגישה נפסלה (קוד משמרת הוחלף / פג תוקף) – האפליקציה מחזירה למסך הכניסה */
let onAuthLost: ((message: string, reason: string) => void) | null = null;
export function setAuthLostHandler(fn: (message: string, reason: string) => void) {
  onAuthLost = fn;
}
export function authLost(message: string, reason: string) {
  setToken(null);
  onAuthLost?.(message, reason);
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (res.status === 401 && token && !url.startsWith("/api/auth/")) authLost(data?.error ?? "נדרשת כניסה מחדש", data?.reason ?? "invalid");
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `שגיאה ${res.status}`, data);
  return data as T;
}

/* ---------- כניסה ובקרת גישה ---------- */
export interface AuthResult {
  token: string;
  role: "commander" | "field";
  exp: number;
  defaultPin?: boolean;
}
export const loginCommander = (name: string, pin: string) => post<AuthResult>("/api/auth/commander", { name, pin });
export const loginField = (code: string, name: string) => post<AuthResult>("/api/auth/field", { code, name });
export const checkAuth = () => req<{ ok: true; role: "commander" | "field" }>("/api/auth/check");

export interface ShiftCodeInfo {
  code: string;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
  defaultPin: boolean;
  disconnected?: number;
}
export interface AdminResetResult {
  ok: true;
  commanderPin: string | null;
  shiftCode: string;
  shiftCodeChanged: boolean;
  commandersDisconnected: number;
  fieldDisconnected: number;
}
export const adminReset = (key: string, commanderPin: string, shiftCode: string) =>
  post<AdminResetResult>("/api/admin/reset", { key, commanderPin: commanderPin || undefined, shiftCode: shiftCode || undefined });

export const fetchShiftCode = () => req<ShiftCodeInfo>("/api/shift-code");
export const changeShiftCode = (actor: Profile, code: string | null) => post<ShiftCodeInfo>("/api/shift-code", { code, actor });
const post = <T>(url: string, body: unknown) => req<T>(url, { method: "POST", body: JSON.stringify(body) });

export async function fetchBuildings(): Promise<Building[]> {
  const data = await req<{ items: any[][] }>("/api/buildings");
  return data.items.map(([id, street, houseNumber, houseNum, lat, lng, name, nearLabel, levels]) => ({
    id, street, houseNumber, houseNum, lat, lng, name, nearLabel, levels,
  }));
}

export interface SyncResponse {
  serverTime: number;
  full: boolean;
  scenes: Scene[];
  statuses: StatusRow[];
  units: Team[];
  sim?: SimState;
}

export const fetchSync = (since: number) => req<SyncResponse>(`/api/sync?since=${since}`);

const e = encodeURIComponent;

export const createScene = (actor: Profile, body: {
  name?: string; address?: string | null; lat: number; lng: number; radius: number | null; streets: string[];
}) => post<Scene>("/api/scenes", { ...body, actor });

export const updateScene = (actor: Profile, id: string, body: Record<string, unknown>) =>
  req<Scene>(`/api/scenes/${e(id)}`, { method: "PATCH", body: JSON.stringify({ ...body, actor }) });

export const setForce = (
  actor: Profile, id: string,
  body: { action: "assign" | "arrive" | "clear"; unit?: string; team?: string; members?: string; arrived?: boolean }
) => post<Scene>(`/api/scenes/${e(id)}/force`, { ...body, actor });

export const setAgency = (actor: Profile, id: string, agency: AgencyKey, status: AgencyStatus) =>
  post<Scene>(`/api/scenes/${e(id)}/agency`, { agency, status, actor });

export const setClearance = (actor: Profile, id: string, cleared: boolean) =>
  post<Scene>(`/api/scenes/${e(id)}/clearance`, { cleared, actor });

export const fetchSceneLog = (id: string) => req<SceneLogEvent[]>(`/api/scenes/${e(id)}/log`);

export const setBuildingStatus = (
  actor: Profile, buildingId: string,
  body: { sceneIds: string[]; status: Status | null; tags?: string[]; note?: string; force?: boolean }
) => post<StatusRow[]>(`/api/buildings/${e(buildingId)}/status`, { ...body, actor });

export const fetchHistory = (buildingId: string, sceneIds: string[]) =>
  req<HistoryEvent[]>(`/api/buildings/${e(buildingId)}/history?scenes=${e(sceneIds.join(","))}`);

/* ---------- משמרות / כוחות פעילים ---------- */
const fieldActor = (p: Profile) => {
  if (p.role !== "field") return p;
  const { shiftId: _s, ...rest } = p;
  return rest;
};
export const startShift = (actor: Profile) => post<Team>("/api/shifts/start", { actor: fieldActor(actor) });
export const shiftHeartbeat = (actor: Profile, shiftId?: string) =>
  post<{ ended: boolean; endedBy?: string | null; unit?: Team }>("/api/shifts/heartbeat", { actor: fieldActor(actor), shiftId });
export const endShift = (actor: Profile, id: string) =>
  post<{ ok: boolean; released: number }>(`/api/shifts/${e(id)}/end`, { actor: fieldActor(actor) });
export const endAllShifts = (actor: Profile) =>
  post<{ ok: boolean; ended: number; released: number }>("/api/shifts/end-all", { actor });

export async function importFile(text: string, opts: { format: string; mode: string; token?: string }) {
  const res = await fetch(`/api/import?format=${opts.format}&mode=${opts.mode}`, {
    method: "POST",
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(opts.token ? { "x-admin-token": opts.token } : {}),
    },
    body: text,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `שגיאה ${res.status}`, data);
  return data as { imported: number; withAddress: number; deleted: number; total: number };
}

export const fetchConfig = () => req<{ importProtected: boolean }>("/api/config");

/* ---------- סימולציה / תרגיל ---------- */
export const setSimulation = (actor: Profile, active: boolean) =>
  post<{ sim: SimState; closed: number }>("/api/sim", { actor, active });
export const setSimDamage = (actor: Profile, sceneId: string, level: SimDamage) =>
  post<Scene>(`/api/scenes/${e(sceneId)}/sim-damage`, { actor, level });
