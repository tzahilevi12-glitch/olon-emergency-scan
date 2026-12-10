export type Status = "SCANNING" | "CLEAR" | "DAMAGE";
export type ForceStatus = "NONE" | "ASSIGNED" | "ARRIVED";
export type AgencyStatus = "NOT_CALLED" | "EN_ROUTE" | "ON_SCENE";
export type AgencyKey = "eod" | "mda" | "fire" | "city";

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
  address: string | null;
  centerLat: number;
  centerLng: number;
  radius: number | null;
  streets: string[];
  createdBy: string;
  team: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  forceStatus: ForceStatus;
  forceUnit: string | null;
  forceTeam: string | null;
  forceMembers: string | null;
  forceBy: string | null;
  forceUpdatedAt: string | null;
  eod: AgencyStatus;
  mda: AgencyStatus;
  fire: AgencyStatus;
  city: AgencyStatus;
  clearedAt: string | null;
  clearedBy: string | null;
  forceArrivedAt: string | null; // הגעת כוח ראשון
  completedAt: string | null; // השלמת סריקת הגזרה / אישור חבלן
  // תרגיל / סימולציה
  isDrill: boolean;
  simDamage: SimDamage | null;
  simBuildingId: string | null;
}

export interface StatusRow {
  sceneId: string;
  buildingId: string;
  status: Status | null;
  tags: string[];
  note: string | null;
  reporter: string;
  partner: string | null;
  team: string;
  unit: string | null;
  updatedAt: string;
  pending?: boolean;
}

export interface HistoryEvent {
  id: string;
  status: Status | null;
  tags: string[];
  note: string | null;
  reporter: string;
  partner: string | null;
  team: string;
  unit: string | null;
  createdAt: string;
}

export interface SceneLogEvent {
  id: string;
  kind: string;
  text: string;
  actor: string;
  createdAt: string;
}

/** כוח פעיל בשטח (משמרת) */
export interface Team {
  id: string;
  unit: string;
  teamNo: string;
  name: string;
  partner: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  endedBy: string | null;
}

/** משתמש מחובר: מפקד כוח או צוות שטח */
export type Profile =
  | { role: "commander"; name: string }
  | { role: "field"; name: string; partner: string; team: string; unit: string; shiftId?: string };

export const RADII = [100, 200, 300, 500] as const;
export const DAMAGE_TAGS = ["הדף / זכוכיות", "רסיסים", "פגיעה במבנה", "לכודים / נפגעים", "דליפת גז / חשמל"];

export const AGENCIES: { key: AgencyKey; label: string; icon: string }[] = [
  { key: "eod", label: "חבלן", icon: "💣" },
  { key: "mda", label: "מד\"א", icon: "🚑" },
  { key: "fire", label: "כב\"ה", icon: "🚒" },
  { key: "city", label: "עירייה", icon: "🏛️" },
];
export const AGENCY_STATUS: Record<AgencyStatus, { label: string; short: string }> = {
  NOT_CALLED: { label: "לא זומן", short: "לא זומן" },
  EN_ROUTE: { label: "זומן – בדרך", short: "בדרך" },
  ON_SCENE: { label: "במקום", short: "במקום" },
};

/** מצב בניין בגזרה: NONE = ממתין לסריקה (צהוב) */
export const STATUS_META: Record<Status | "NONE", { label: string; short: string; emoji: string; color: string }> = {
  NONE: { label: "ממתין לסריקה", short: "ממתין", emoji: "🟡", color: "#facc15" },
  // SCANNING נשמר רק לתאימות לנתונים ישנים – אינו מוצע עוד בממשק
  SCANNING: { label: "בסריקה (ישן)", short: "בסריקה", emoji: "🔵", color: "#3b82f6" },
  CLEAR: { label: "נסרק - אין נפילה", short: "נסרק - אין נפילה", emoji: "🟢", color: "#22c55e" },
  DAMAGE: { label: "נפילה ודאית", short: "נפילה ודאית", emoji: "🔴", color: "#ef4444" },
};

export const CLEARANCE_TEXT = "האזור נסרק לאחר נפילה, אין חשש";

export const profileLabel = (p: Profile) =>
  p.role === "commander" ? `מפקד ${p.name}` : `${p.unit} · ציוות ${p.team}`;

/** זירה שהכוח שלה סיים משמרת ושוחרר – ממתינה לכוח מחליף */
export const awaitingReplacement = (s: Scene) => s.forceStatus === "NONE" && !!s.forceArrivedAt && !s.clearedAt;
export const hotLabel = (s: Scene) => (awaitingReplacement(s) ? "זירה חמה — ממתין לכוח מחליף" : "זירה חמה – טרם הגיע כוח!");

/* ---------- סימולציה / תרגיל ---------- */
export type SimDamage = "LIGHT" | "MEDIUM" | "SEVERE";
export interface SimState {
  active: boolean;
  startedAt: string | null;
  startedBy: string | null;
}
export const SIM_DAMAGE: { key: SimDamage; label: string; short: string }[] = [
  { key: "LIGHT", label: "פגיעה קלה (רסיסים / זכוכיות)", short: "קלה" },
  { key: "MEDIUM", label: "פגיעה בינונית (פגיעה בחזית / גג)", short: "בינונית" },
  { key: "SEVERE", label: "פגיעה קשה (הרס מבני / לכודים פוטנציאליים)", short: "קשה" },
];
export const SIM_BANNER = "תרגיל - סימולציה פעילה / אינו אירוע אמת";
