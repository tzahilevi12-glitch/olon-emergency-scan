import { useState } from "react";
import { RadarBadge } from "./RadarBadge";
import type { Profile } from "./types";

/** מסך כניסה ראשי – סריקה בטוחה */
export function LoginScreen({
  initial, onSave, onCancel, forcedRole, notice,
}: {
  initial?: Profile | null;
  /** secret = קוד מאסטר (מפקד) או קוד משמרת (שטח). מחזיר הודעת שגיאה, או null בהצלחה */
  onSave(p: Profile, secret: string): Promise<string | null>;
  onCancel?(): void;
  forcedRole?: Profile["role"] | null;
  notice?: string | null;
}) {
  // forcedRole: כניסה דרך /command או /field – מדלגים על מסך הבחירה
  const [role, setRole] = useState<Profile["role"] | null>(forcedRole ?? null);
  const [cmdName, setCmdName] = useState(initial?.role === "commander" ? initial.name : "");
  const f = initial?.role === "field" ? initial : null;
  const [name, setName] = useState(f?.name ?? "");
  const [partner, setPartner] = useState(f?.partner ?? "");
  const [team, setTeam] = useState(f?.team ?? "");
  const [unit, setUnit] = useState(f?.unit ?? "");
  const [pin, setPin] = useState("");
  // קישור הכניסה מהמפקד יכול לכלול את הקוד: /field?code=XXXX
  const [code, setCode] = useState(() => new URLSearchParams(window.location.search).get("code") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fieldOk = code.trim().length > 0 && [name, partner, team, unit].every((v) => v.trim().length > 0);
  const cmdOk = cmdName.trim().length > 1 && pin.trim().length > 0;

  const submit = async (p: Profile, secret: string) => {
    setBusy(true);
    setError(null);
    const err = await onSave(p, secret.trim());
    setBusy(false);
    if (err) setError(err);
  };
  const errBox = error && (
    <div className="login-error" role="alert">
      ⛔ {error}
    </div>
  );

  return (
    <div className={`landing landing-hero ${role ? "has-role" : ""}`}>
      {/* תמונת הפתיחה: חצי מסך במחשב, באנר עליון בנייד */}
      <div className="hero" aria-hidden>
        <picture>
          <source type="image/webp" srcSet="/assets/safe_scan_hero-900.webp 900w, /assets/safe_scan_hero.webp 1600w" sizes="(min-width: 1024px) 55vw, 100vw" />
          <img className="hero-img" src="/assets/safe_scan_hero.jpg" alt="" decoding="async" fetchPriority="high" />
        </picture>
        <div className="hero-shade" />
        {/* קו סריקה ופעימות מעל המכ"ם שבתמונה */}
        <div className="hero-radar radar-pulse-point">
          <div className="radar-sweep-element" />
        </div>
        <div className="hero-fall radar-pulse-point" />
      </div>
      <div className="landing-inner">
        {notice && (
          <div className="shift-notice" role="alert">
            {notice}
          </div>
        )}
        <header className="landing-title">
          <RadarBadge />
          <h1>סריקה בטוחה</h1>
          <h2>מערכת ניהול וסריקות חירום בשטח</h2>
          <div className="landing-city">חולון</div>
        </header>

        {!role && (
          <div className="landing-actions">
            <button className="mega-btn mega-cmd" onClick={() => setRole("commander")}>
              <span className="mega-ico">🎖️</span>
              <span className="mega-txt">
                <b>פאנל חפ"ק מפקד כוח</b>
                <small>פתיחת זירות · שיגור כוחות · פיקוד ושליטה</small>
              </span>
            </button>
            <button className="mega-btn mega-field" onClick={() => setRole("field")}>
              <span className="mega-ico">🚓</span>
              <span className="mega-txt">
                <b>כוחות בשטח</b>
                <small>סריקת מבנים · דיווח התייצבות במוקד</small>
              </span>
            </button>
            {onCancel && (
              <button className="land-link" onClick={onCancel}>
                ← חזרה למערכת
              </button>
            )}
            <a className="admin-reset-link" href="/admin-reset">
              🔐 איפוס סיסמא אדמין
            </a>
          </div>
        )}

        {role === "commander" && (
          <form
            className="land-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (cmdOk && !busy) void submit({ role: "commander", name: cmdName.trim() }, pin);
            }}
          >
            <h3>🎖️ כניסת מפקד כוח</h3>
            <label>
              שם מלא של מפקד המשמרת
              <input autoFocus value={cmdName} onChange={(e) => setCmdName(e.target.value)} placeholder='לדוגמה: רס"ר צחי לוי' />
            </label>
            <label>
              🔐 קוד מאסטר למפקדים
              <input
                type="password"
                inputMode="text"
                autoComplete="current-password"
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  setError(null);
                }}
                placeholder="••••"
              />
            </label>
            {errBox}
            <button className="mega-submit" disabled={!cmdOk || busy} type="submit">
              {busy ? "מתחבר…" : "כניסה לחפ\"ק"}
            </button>
            <button type="button" className="land-link" onClick={() => (forcedRole ? (window.location.href = "/") : setRole(null))}>
              ← חזרה
            </button>
          </form>
        )}

        {role === "field" && (
          <form
            className="land-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (fieldOk && !busy)
                void submit({ role: "field", name: name.trim(), partner: partner.trim(), team: team.trim(), unit: unit.trim() }, code);
            }}
          >
            <h3>🚓 ציוות כוחות בשטח</h3>
            <label className="code-field">
              🔑 קוד משמרת (מהמפקד) *
              <input
                autoFocus
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setError(null);
                }}
                placeholder="הקוד שקיבלתם מהמפקד"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                dir="ltr"
              />
            </label>
            {errBox}
            <div className="grid2">
              <label>
                שם מלא *
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="דני כהן" autoComplete="name" />
              </label>
              <label>
                שם שותף *
                <input value={partner} onChange={(e) => setPartner(e.target.value)} placeholder="רון לוי" />
              </label>
              <label>
                מספר ציוות *
                <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="7" />
              </label>
              <label>
                מספר ניידת *
                <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="חולון 402" />
              </label>
            </div>
            <p className="land-note">הפרטים יוצמדו אוטומטית לכל דיווח סריקה והתייצבות בזירה.</p>
            <button className="mega-submit field" disabled={!fieldOk || busy} type="submit">
              {busy ? "בודק קוד…" : "כניסה לממשק סריקה"}
            </button>
            <button type="button" className="land-link" onClick={() => (forcedRole ? (window.location.href = "/") : setRole(null))}>
              ← חזרה
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
