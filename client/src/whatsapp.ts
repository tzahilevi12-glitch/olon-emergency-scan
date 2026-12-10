import type { Building, Scene, StatusRow } from "./types";
import { addressLabel, fmtDateTime, fmtTime, mapsUrl } from "./geo";

export interface SceneStats {
  total: number;
  clear: number;
  scanning: number;
  damage: number;
  none: number;
  scanned: number; // נסרקו (ירוק + אדום)
  pct: number;
}

export function computeStats(inScene: { b: Building }[], statusOf: (id: string) => StatusRow | undefined): SceneStats {
  let clear = 0, scanning = 0, damage = 0;
  for (const { b } of inScene) {
    const s = statusOf(b.id)?.status;
    if (s === "CLEAR") clear++;
    else if (s === "SCANNING") scanning++;
    else if (s === "DAMAGE") damage++;
  }
  const total = inScene.length;
  const scanned = clear + damage;
  return {
    total, clear, scanning, damage,
    none: total - clear - scanning - damage,
    scanned,
    pct: total ? Math.round((scanned / total) * 100) : 0,
  };
}

export function buildWhatsAppText(opts: {
  scene: Scene;
  focusLabel: string | null;
  stats: SceneStats;
  inScene: { b: Building; d: number }[];
  statusOf: (id: string) => StatusRow | undefined;
}): string {
  const { scene, focusLabel, stats, inScene, statusOf } = opts;
  const lines: string[] = [];
  lines.push(`🚨 *תמונת מצב – ${scene.name}*`);
  if (focusLabel) lines.push(`📍 מוקד: ${focusLabel}`);
  lines.push(`🗺️ ${mapsUrl(+scene.centerLat.toFixed(6), +scene.centerLng.toFixed(6))}`);
  lines.push(`⭕ רדיוס סריקה: ${scene.radius} מ'`);
  lines.push(`🕒 נכון ל: ${fmtDateTime(Date.now())}`);
  lines.push("");
  lines.push(`📊 *התקדמות: ${stats.scanned} מתוך ${stats.total} מבנים נסרקו (${stats.pct}%)*`);
  lines.push(`🟢 נסרקו ללא חריג: ${stats.clear}`);
  lines.push(`🟡 בסריקה כעת: ${stats.scanning}`);
  lines.push(`🔴 חריגים / פגיעות: ${stats.damage}`);
  lines.push(`⚪ טרם נסרקו: ${stats.none}`);

  const damaged = inScene
    .filter(({ b }) => statusOf(b.id)?.status === "DAMAGE")
    .sort((a, b) => addressLabel(a.b).localeCompare(addressLabel(b.b), "he") || (a.b.houseNum ?? 0) - (b.b.houseNum ?? 0));
  lines.push("");
  if (damaged.length) {
    lines.push(`🔴 *פירוט חריגים (${damaged.length}):*`);
    damaged.forEach(({ b }, i) => {
      const s = statusOf(b.id)!;
      lines.push(`${i + 1}. *${addressLabel(b)}*${b.name ? ` (${b.name})` : ""}`);
      if (s.tags.length) lines.push(`   ⚠️ ${s.tags.join(" | ")}`);
      if (s.note) lines.push(`   📝 ${s.note}`);
      lines.push(`   👤 צוות ${s.team} · ${s.reporter} · ${fmtTime(s.updatedAt)}`);
    });
  } else {
    lines.push("✅ אין חריגים מדווחים בזירה.");
  }
  return lines.join("\n");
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
