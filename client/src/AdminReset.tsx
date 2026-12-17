import { useEffect, useState } from "react";
import { ApiError, adminReset, type AdminResetResult } from "./api";
import { copyText } from "./whatsapp";

/** הודעת פרטי כניסה למפקד (אחרי איפוס) */
function commanderLoginText(r: AdminResetResult) {
  const o = window.location.origin;
  return [
    "🎖️ *סריקה בטוחה – פרטי כניסה לחפ\"ק מפקד כוח*",
    "",
    `🔗 כניסת מפקד: ${o}/command`,
    r.commanderPin ? `🔐 קוד כניסה למפקדים: *${r.commanderPin}*` : "🔐 קוד הכניסה למפקדים: ללא שינוי",
    "",
    `🚓 קוד משמרת לכוחות: *${r.shiftCode}*`,
    `🔗 כניסת כוחות: ${o}/field?code=${encodeURIComponent(r.shiftCode)}`,
    "",
    "⚠️ מידע רגיש – אין להעביר לגורמים שאינם מורשים.",
  ].join("\n");
}

/**
 * איפוס חירום למנהל מערכת בלבד – נגיש רק בהקלדת /admin-reset בכתובת.
 * לא מקושר מאף מסך, ולא שומר דבר במכשיר.
 */
export function AdminReset() {
  const [key, setKey] = useState("");
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AdminResetResult | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = "איפוס חירום – סריקה בטוחה";
    // לא לאנדקס את העמוד
    const m = document.createElement("meta");
    m.name = "robots";
    m.content = "noindex, nofollow";
    document.head.appendChild(m);
    return () => m.remove();
  }, []);

  const valid = (v: string) => v === "" || /^[\p{L}\p{N}]{4,12}$/u.test(v);
  const canSubmit = key.trim().length > 0 && (pin || code) && valid(pin) && valid(code) && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    const parts = [pin && "קוד הכניסה למפקדים", code && "קוד המשמרת לכוחות"].filter(Boolean).join(" ואת ");
    if (!confirm(`לאפס עכשיו את ${parts}?\nכל המחוברים עם הקוד הקודם ינותקו מיד.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await adminReset(key.trim(), pin.trim(), code.trim());
      setResult(r);
      setKey("");
      setPin("");
      setCode("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "אין חיבור לשרת – נסה שוב");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="landing admin-reset">
      <div className="landing-inner">
        <header className="landing-title">
          <div className="landing-badge">🛡️</div>
          <h1 className="ar-title">איפוס חירום</h1>
          <h2>מנהל מערכת בלבד</h2>
        </header>

        {result ? (
          <div className="land-form ar-ok" role="status">
            <h3>✅ הקודים אופסו בהצלחה</h3>
            <div className="ar-codes">
              {result.commanderPin && (
                <div>
                  <small>🔐 קוד כניסה חדש למפקדים</small>
                  <b dir="ltr">{result.commanderPin}</b>
                </div>
              )}
              <div>
                <small>🚓 קוד משמרת לכוחות{result.shiftCodeChanged ? " (חדש)" : " (ללא שינוי)"}</small>
                <b dir="ltr">{result.shiftCode}</b>
              </div>
            </div>
            <p className="ar-note">
              {result.commanderPin && `${result.commandersDisconnected} חיבורי מפקדים נותקו. `}
              {result.shiftCodeChanged && `${result.fieldDisconnected} מכשירים בשטח נותקו. `}
              הקודים בתוקף מיידית.
            </p>
            <button
              className="mega-submit ar-copy"
              onClick={async () => {
                const ok = await copyText(commanderLoginText(result));
                setCopied(ok);
                if (!ok) window.open(`https://wa.me/?text=${encodeURIComponent(commanderLoginText(result))}`, "_blank");
              }}
            >
              {copied ? "✓ הועתק – הדבק בהודעה למפקד" : "📋 העתק פרטי כניסה למפקד"}
            </button>
            <button className="land-link" onClick={() => { setResult(null); setCopied(false); }}>
              איפוס נוסף
            </button>
          </div>
        ) : (
          <form
            className="land-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            autoComplete="off"
          >
            <h3>🛡️ איפוס קודי גישה</h3>
            <label>
              סיסמת מנהל-על (Super Admin)
              <input
                type="password"
                autoFocus
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  setError(null);
                }}
                autoComplete="off"
                placeholder="••••••"
              />
            </label>
            <label>
              קוד כניסה חדש למפקדים <span className="ar-opt">(אופציונלי)</span>
              <input
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\s/g, ""))}
                maxLength={12}
                dir="ltr"
                placeholder="4–12 ספרות / אותיות"
                autoComplete="off"
              />
              {!valid(pin) && <small className="ar-bad">4–12 ספרות או אותיות, ללא סימנים</small>}
            </label>
            <label>
              קוד משמרת חדש לכוחות בשטח <span className="ar-opt">(אופציונלי)</span>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\s/g, ""))}
                maxLength={12}
                dir="ltr"
                autoCapitalize="characters"
                placeholder="4–12 ספרות / אותיות"
                autoComplete="off"
              />
              {!valid(code) && <small className="ar-bad">4–12 ספרות או אותיות, ללא סימנים</small>}
            </label>
            <p className="land-note">שדה ריק = הקוד הנוכחי נשאר ללא שינוי. יש למלא לפחות קוד אחד.</p>
            {error && (
              <div className="login-error" role="alert">
                ⛔ {error}
              </div>
            )}
            <button className="mega-submit ar-reset" disabled={!canSubmit} type="submit">
              {busy ? "מאפס…" : "🔴 אפס קודים עכשיו"}
            </button>
          </form>
        )}
        <a className="admin-reset-link" href="/">
          ← חזרה למסך הכניסה
        </a>
      </div>
    </div>
  );
}
