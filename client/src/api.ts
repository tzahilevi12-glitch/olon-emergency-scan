import type { Building, HistoryEvent, Scene, Status, StatusRow } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any) {
    super(message);
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `שגיאה ${res.status}`, data);
  return data as T;
}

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
}

export const fetchSync = (since: number) => req<SyncResponse>(`/api/sync?since=${since}`);

export const createScene = (body: {
  name?: string; lat: number; lng: number; radius: number; reporter: string; team: string;
}) => req<Scene>("/api/scenes", { method: "POST", body: JSON.stringify(body) });

export const updateScene = (id: string, body: Record<string, unknown>) =>
  req<Scene>(`/api/scenes/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });

export const fetchAllScenes = () => req<Scene[]>("/api/scenes?all=1");

export const setStatus = (
  sceneId: string,
  buildingId: string,
  body: { status: Status | null; tags?: string[]; note?: string; reporter: string; team: string; force?: boolean }
) =>
  req<StatusRow>(
    `/api/scenes/${encodeURIComponent(sceneId)}/buildings/${encodeURIComponent(buildingId)}/status`,
    { method: "POST", body: JSON.stringify(body) }
  );

export const fetchHistory = (sceneId: string, buildingId: string) =>
  req<HistoryEvent[]>(
    `/api/scenes/${encodeURIComponent(sceneId)}/buildings/${encodeURIComponent(buildingId)}/history`
  );

export const fetchSceneLog = (sceneId: string) =>
  req<HistoryEvent[]>(`/api/scenes/${encodeURIComponent(sceneId)}/log`);

export async function importFile(text: string, opts: { format: string; mode: string; token?: string }) {
  const res = await fetch(`/api/import?format=${opts.format}&mode=${opts.mode}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain; charset=utf-8", ...(opts.token ? { "x-admin-token": opts.token } : {}) },
    body: text,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `שגיאה ${res.status}`, data);
  return data as { imported: number; withAddress: number; deleted: number; total: number };
}

export const fetchConfig = () => req<{ importProtected: boolean }>("/api/config");
