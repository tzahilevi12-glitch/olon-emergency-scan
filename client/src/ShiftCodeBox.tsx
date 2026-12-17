import { useCallback, useEffect, useState } from "react";
import type { Profile } from "./types";
import { ApiError, changeShiftCode, fetchShiftCode, type ShiftCodeInfo } from "./api";
import { onShiftCodeChanged } from "./store";
import { copyText } from "./whatsapp";
import { fmtTime } from "./geo";

/** הודעה מוכנה לכוחות: קישור כניסה ישיר + קוד המשמרת */
export function shiftInviteText(code: string) {
  const link = `${window.location.origin}/field?code=${encodeURIComponent(code)}`;
  return [
    "🚓 *כניסה ל\"סריקה בטוחה\" – חולון*",
    "",
    `🔑 קוד משמרת: *${code}*`,
    `🔗 קישור כניסה: ${link}`,
    "",
    "יש למלא שם, שותף, מספר ציוות ומספר ניידת.",
    "⚠️ אין להעביר את הקוד לגורמים שאינם בכוח.",
  ].join("\n");
}

/** תיבת ניהול "קוד משמרת פעיל לכוחות" – למפקד בלבד */
export function ShiftCodeBox({
  profile,
  compact = false,
  onToast,
}: {
  profile: Profile;
  compact?: boolean;
  onToast(text: string, kind?: "ok" | "err"): void;
}) {
  const [info, setInfo] = useState<ShiftCodeInfo | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(true);
  const [open, setOpen] = useState(!compact);

  const load = useCallback(() => {
    fetchShiftCode()
      .then(setInfo)
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
    // מפקד אחר החליף קוד – רענון
    return onShiftCodeChanged(load);
  }, [load]);

  const change = async () => {
    const typed = draft.trim();
    if (!confirm(`להחליף את קוד המשמרת${typed ? ` ל-"${typed}"` : " לקוד אקראי חדש"}?\nכל המכשירים בשטח שנכנסו עם הקוד הנוכחי ינותקו ויידרשו להיכנס מחדש עם הקוד החדש.`))
      return;
    setBusy(true);
    try {
      const r = await changeShiftCode(profile, typed || null);
      setInfo(r);
      setDraft("");
      setShow(true);
      onToast(`🔑 קוד המשמרת הוחלף: ${r.code}${r.disconnected ? ` · ${r.disconnected} מכשירים נותקו` : ""}`, "ok");
    } catch (e) {
      onToast(e instanceof ApiError ? e.message : "שגיאה בהחלפת הקוד", "err");
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    if (!info) return;
    const text = shiftInviteText(info.code);
    const ok = await copyText(text);
    if (ok) onToast("📋 הקוד והקישור הועתקו – הדבק בקבוצת הכוחות", "ok");
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };

  if (compact && !open)
    return (
      <button className="scb-chip" onClick={() => setOpen(true)} title="קוד משמרת פעיל לכוחות">
        🔑 <small>קוד משמרת</small> <b dir="ltr">{info?.code ?? "…"}</b>
      </button>
    );

  return (
    <div className={`scb ${compact ? "scb-pop" : ""}`}>
      <div className="scb-head">
        <b>🔑 קוד משמרת פעיל לכוחות</b>
        {compact && (
          <button className="scb-x" onClick={() => setOpen(false)} aria-label="סגור">
            ✕
          </button>
        )}
      </div>
      <div className="scb-code-row">
        <button className="scb-code" dir="ltr" onClick={() => setShow((v) => !v)} title="הצג / הסתר">
          {info ? (show ? info.code : "•".repeat(info.code.length)) : "…"}
        </button>
        <button className="scb-share" disabled={!info} onClick={share}>
          📋 העתק קוד + קישור לוואטסאפ
        </button>
      </div>
      {info && (
        <div className="scb-meta">
          עודכן {fmtTime(info.updatedAt)}
          {info.updatedBy ? ` ע"י ${info.updatedBy}` : " (קוד ראשוני)"}
        </div>
      )}
      <div className="scb-change">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/\s/g, ""))}
          placeholder="קוד חדש (4–12 תווים) – או ריק לקוד אקראי"
          maxLength={12}
          dir="ltr"
          autoCapitalize="characters"
          autoComplete="off"
        />
        <button className="scb-btn" disabled={busy || (draft.length > 0 && draft.length < 4)} onClick={change}>
          {busy ? "מחליף…" : "🔄 החלף קוד משמרת"}
        </button>
      </div>
      {info?.defaultPin && (
        <div className="scb-warn">⚠️ קוד הכניסה למפקדים הוא ברירת המחדל (1234). יש להגדיר COMMANDER_PIN בשרת (Render → Environment).</div>
      )}
    </div>
  );
}
