import type { Building, Scene, StatusRow } from "./types";
import { CLEARANCE_TEXT, awaitingReplacement } from "./types";
import { addressLabel, fmtDateTime, fmtTime, mapsUrl, sortByAddress } from "./geo";
import { computeStats, streetProgress, type Member } from "./ops";
import { reporterLine } from "./BuildingSheet";
import { timesText } from "./timer";

const MAX_PENDING = 40;

/** סיכום למפקדים (וואטסאפ) – כל מוקדי הנפילה */
export function buildCommanderSummary(opts: {
  scenes: Scene[];
  membersOf(sceneId: string): Member[];
  statusOf(sceneId: string, buildingId: string): StatusRow | undefined;
  commander: string;
}): string {
  const { scenes, membersOf, statusOf } = opts;
  const L: string[] = [];
  if (opts.scenes.some((x) => x.isDrill)) L.push(`🧪 *תרגיל - סימולציה / אינו אירוע אמת*`);
  L.push(`📋 *סריקה בטוחה – דוח התקדמות סריקות*`);
  L.push(`🕒 נכון ל: ${fmtDateTime(Date.now())} · מפקד: ${opts.commander}`);
  L.push(`💥 מוקדי נפילה פעילים: ${scenes.length}`);

  const hot = scenes.filter((s) => s.forceStatus === "NONE" && !s.clearedAt);
  if (hot.length) {
    L.push("");
    L.push(`⚠️ *זירות ללא כוח (${hot.length}):*`);
    for (const s of hot) L.push(`   🚨 ${s.address ?? s.name} (נפתחה ${fmtTime(s.createdAt)} · ${timesText(s).arrival.replace("⏱️ ", "")})`);
  }

  scenes.forEach((s, i) => {
    const list = membersOf(s.id);
    const st = (id: string) => statusOf(s.id, id);
    const stats = computeStats(list, st);
    L.push("");
    L.push(`━━━━━━━━━━━━`);
    L.push(`*${i + 1}. ${s.address ?? s.name}*${s.address && s.name !== `נפילה – ${s.address}` ? ` (${s.name})` : ""}`);
    L.push(`🗺️ ${mapsUrl(+s.centerLat.toFixed(6), +s.centerLng.toFixed(6))}`);
    L.push(
      `⭕ גזרה: ${[s.radius ? `רדיוס ${s.radius} מ'` : null, s.streets.length ? `רחובות ${s.streets.join(", ")}` : null].filter(Boolean).join(" + ")}`
    );
    if (s.forceStatus === "NONE") L.push(awaitingReplacement(s) ? `🚓 כוח: ⚠️ הכוח סיים משמרת – ממתין לכוח מחליף` : `🚓 כוח: ⚠️ טרם הגיע כוח לכתובת`);
    else
      L.push(
        `🚓 כוח ${s.forceStatus === "ARRIVED" ? "במקום" : "בדרך"}: ${[s.forceUnit, s.forceTeam && `ציוות ${s.forceTeam}`, s.forceMembers].filter(Boolean).join(" · ")}`
      );
    const tt = timesText(s);
    L.push(tt.arrival);
    L.push(tt.total);
    L.push(s.clearedAt ? `✅ *${CLEARANCE_TEXT}* (${s.clearedBy}, ${fmtTime(s.clearedAt)})` : `⏳ טרם התקבל אישור חבלן`);
    L.push(`📊 *סריקה: ${stats.scanned} מתוך ${stats.total} מבנים (${stats.pct}%)* · 🟢 ${stats.clear} נסרק - אין נפילה · 🔴 ${stats.damage} נפילה ודאית · 🟡 ${stats.pending} ממתינים`);
    const streets = streetProgress(list, st).filter((r) => r.street !== "מבנים ללא כתובת" || r.stats.total);
    if (streets.length) L.push(`🛣️ רחובות: ${streets.map((r) => `${r.street} ${r.stats.scanned}/${r.stats.total}`).join(" · ")}`);

    const damaged = list.filter(({ b }) => st(b.id)?.status === "DAMAGE").sort((a, b) => sortByAddress(a.b, b.b));
    if (damaged.length) {
      L.push(`🔴 *נפילה ודאית (${damaged.length}):*`);
      damaged.forEach(({ b, ext }, j) => {
        const r = st(b.id)!;
        L.push(`   ${j + 1}. *${addressLabel(b)}*${ext ? " ➕(הרחבת שטח)" : ""}${r.tags.length ? ` – ${r.tags.join(", ")}` : ""}`);
        if (r.note) L.push(`      📝 ${r.note}`);
        L.push(`      👤 ${reporterLine(r)} · ${fmtTime(r.updatedAt)}`);
      });
    } else L.push(`✅ לא דווחה נפילה ודאית במבנים`);

    const ext = list.filter((m) => m.ext);
    if (ext.length)
      L.push(
        `➕ *הרחבת שטח – דיווחי כוחות מחוץ לגזרה (${ext.length}):* ${ext
          .map(({ b }) => `${addressLabel(b)} ${st(b.id)?.status === "DAMAGE" ? "🔴" : st(b.id)?.status === "CLEAR" ? "🟢" : "🟡"}`)
          .join(" · ")}`
      );

    const pending = list.filter(({ b }) => !st(b.id)?.status).map((m) => m.b).sort(sortByAddress);
    if (pending.length) {
      L.push(`📋 *משימות להמשך (${pending.length} ממתינים):*`);
      L.push("   " + compactAddresses(pending.slice(0, MAX_PENDING)) + (pending.length > MAX_PENDING ? ` ועוד ${pending.length - MAX_PENDING}` : ""));
    }
  });
  return L.join("\n");
}

/** סטטוס נפילה לוואטסאפ – הודעה קצרה ומעוצבת: מוקדים, הגעת כוח ואישור חבלן */
export function buildStatusMessage(opts: {
  scenes: Scene[];
  membersOf(sceneId: string): Member[];
  statusOf(sceneId: string, buildingId: string): StatusRow | undefined;
  commander: string;
}): string {
  const L: string[] = [];
  if (opts.scenes.some((x) => x.isDrill)) L.push(`🧪 *תרגיל - סימולציה / אינו אירוע אמת*`);
  L.push(`🚨 *סריקה בטוחה – סטטוס נפילות*`);
  L.push(`🕒 ${fmtDateTime(Date.now())} | חפ"ק: ${opts.commander}`);
  const hot = opts.scenes.filter((s) => s.forceStatus === "NONE" && !s.clearedAt);
  L.push(`💥 מוקדים פעילים: *${opts.scenes.length}*${hot.length ? ` | ⚠️ ללא כוח: *${hot.length}*` : ""}`);
  opts.scenes.forEach((s, i) => {
    const stats = computeStats(opts.membersOf(s.id), (id) => opts.statusOf(s.id, id));
    const tt = timesText(s);
    L.push("");
    L.push(`${s.clearedAt ? "✅" : s.forceStatus === "NONE" ? "🔴" : "🟠"} *${i + 1}. ${s.address ?? s.name}* (${fmtTime(s.createdAt)})`);
    L.push(
      s.forceStatus === "NONE"
        ? awaitingReplacement(s)
          ? `🚓 ⚠️ *הכוח סיים משמרת – ממתין לכוח מחליף*`
          : `🚓 ⚠️ *טרם הגיע כוח* – ${tt.arrival.replace("⏱️ ", "")}`
        : `🚓 ${s.forceStatus === "ARRIVED" ? "במקום" : "בדרך"}: ${[s.forceUnit, s.forceTeam && `ציוות ${s.forceTeam}`].filter(Boolean).join(" · ")}${s.forceArrivedAt ? ` | ${tt.arrival.replace("⏱️ ", "")}` : ""}`
    );
    L.push(`📊 נסרקו ${stats.scanned}/${stats.total} (${stats.pct}%)${stats.damage ? ` | 🔴 נפילה ודאית: ${stats.damage}` : ""}`);
    L.push(tt.total);
    L.push(s.clearedAt ? `✅ *${CLEARANCE_TEXT}* (${s.clearedBy} ${fmtTime(s.clearedAt)})` : `⏳ ממתין לאישור חבלן`);
  });
  return L.join("\n");
}

/** "סוקולוב 2, 4, 6 | ביאליק 3" */
function compactAddresses(list: Building[]): string {
  const groups = new Map<string, string[]>();
  let noAddr = 0;
  for (const b of list) {
    if (!b.street || !b.houseNumber) {
      noAddr++;
      continue;
    }
    (groups.get(b.street) ?? groups.set(b.street, []).get(b.street)!).push(b.houseNumber);
  }
  const parts = [...groups.entries()].map(([s, nums]) => `${s} ${[...new Set(nums)].join(", ")}`);
  if (noAddr) parts.push(`${noAddr} מבנים ללא כתובת`);
  return parts.join(" | ");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}
