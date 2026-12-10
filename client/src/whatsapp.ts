import type { Building, Scene, StatusRow } from "./types";
import { AGENCIES, AGENCY_STATUS, CLEARANCE_TEXT } from "./types";
import { addressLabel, fmtDateTime, fmtTime, mapsUrl, sortByAddress } from "./geo";
import { computeStats, streetProgress, type Member } from "./ops";
import { reporterLine } from "./BuildingSheet";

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
  L.push(`🚨 *סיכום אירוע נפילות – חולון*`);
  L.push(`🕒 נכון ל: ${fmtDateTime(Date.now())} · מפקד: ${opts.commander}`);
  L.push(`💥 מוקדי נפילה פעילים: ${scenes.length}`);

  const hot = scenes.filter((s) => s.forceStatus === "NONE" && !s.clearedAt);
  if (hot.length) {
    L.push("");
    L.push(`⚠️ *זירות ללא כוח (${hot.length}):*`);
    for (const s of hot) L.push(`   🚨 ${s.address ?? s.name} (נפתחה ${fmtTime(s.createdAt)})`);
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
    if (s.forceStatus === "NONE") L.push(`🚓 כוח: ⚠️ טרם הגיע כוח לכתובת`);
    else
      L.push(
        `🚓 כוח ${s.forceStatus === "ARRIVED" ? "במקום" : "בדרך"}: ${[s.forceUnit, s.forceTeam && `ציוות ${s.forceTeam}`, s.forceMembers].filter(Boolean).join(" · ")}`
      );
    const called = AGENCIES.filter((a) => s[a.key] !== "NOT_CALLED");
    L.push(`📞 גורמים: ${called.length ? called.map((a) => `${a.label} – ${AGENCY_STATUS[s[a.key]].short}`).join(" | ") : "לא זומנו גורמים"}`);
    L.push(s.clearedAt ? `✅ *${CLEARANCE_TEXT}* (${s.clearedBy}, ${fmtTime(s.clearedAt)})` : `⏳ טרם התקבל אישור חבלן`);
    L.push(`📊 *סריקה: ${stats.scanned} מתוך ${stats.total} מבנים (${stats.pct}%)* · 🔵 ${stats.scanning} בסריקה · 🟡 ${stats.pending} ממתינים`);
    const streets = streetProgress(list, st).filter((r) => r.street !== "מבנים ללא כתובת" || r.stats.total);
    if (streets.length) L.push(`🛣️ רחובות: ${streets.map((r) => `${r.street} ${r.stats.scanned}/${r.stats.total}`).join(" · ")}`);

    const damaged = list.filter(({ b }) => st(b.id)?.status === "DAMAGE").sort((a, b) => sortByAddress(a.b, b.b));
    if (damaged.length) {
      L.push(`🔴 *חריגים (${damaged.length}):*`);
      damaged.forEach(({ b }, j) => {
        const r = st(b.id)!;
        L.push(`   ${j + 1}. *${addressLabel(b)}*${r.tags.length ? ` – ${r.tags.join(", ")}` : ""}`);
        if (r.note) L.push(`      📝 ${r.note}`);
        L.push(`      👤 ${reporterLine(r)} · ${fmtTime(r.updatedAt)}`);
      });
    } else L.push(`✅ אין חריגים מדווחים`);

    const pending = list.filter(({ b }) => !st(b.id)?.status).map((m) => m.b).sort(sortByAddress);
    if (pending.length) {
      L.push(`📋 *משימות להמשך (${pending.length} ממתינים):*`);
      L.push("   " + compactAddresses(pending.slice(0, MAX_PENDING)) + (pending.length > MAX_PENDING ? ` ועוד ${pending.length - MAX_PENDING}` : ""));
    }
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
