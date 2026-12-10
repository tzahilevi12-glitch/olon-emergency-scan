export type Status = "SCANNING" | "CLEAR" | "DAMAGE";

export interface Building {
  id: string;
  street: string | null;
  houseNumber: string | null;
  houseNum: number | null;
  lat: number;
  lng: number;
  name: string | null;
  nearLabel: string | null;
  levels: number | null;
}

export interface Scene {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  radius: number;
  createdBy: string;
  team: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface StatusRow {
  sceneId: string;
  buildingId: string;
  status: Status | null;
  tags: string[];
  note: string | null;
  reporter: string;
  team: string;
  updatedAt: string;
  pending?: boolean; // עדכון אופטימי שטרם אושר בשרת
}

export interface HistoryEvent {
  id: string;
  buildingId?: string;
  status: Status | null;
  tags: string[];
  note: string | null;
  reporter: string;
  team: string;
  createdAt: string;
}

export interface User {
  name: string;
  team: string;
}

export const RADII = [100, 250, 500] as const;
export const DAMAGE_TAGS = ["הדף / זכוכיות", "רסיסים", "פגיעה במבנה", "לכודים / נפגעים", "דליפת גז / חשמל"];

export const STATUS_META: Record<Status | "NONE", { label: string; short: string; emoji: string; color: string }> = {
  NONE: { label: "טרם נסרק", short: "טרם נסרק", emoji: "⚪", color: "#e5e7eb" },
  SCANNING: { label: "בתהליך סריקה כעת", short: "בסריקה", emoji: "🟡", color: "#facc15" },
  CLEAR: { label: "נסרק — ללא חריג", short: "נסרק", emoji: "🟢", color: "#22c55e" },
  DAMAGE: { label: "פגיעה ממשית / חריג", short: "חריג", emoji: "🔴", color: "#ef4444" },
};
