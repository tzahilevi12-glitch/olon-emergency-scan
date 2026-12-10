import { useState } from "react";
import { importFile } from "./api";

export function ImportModal({ protectedImport, onDone, onClose }: { protectedImport: boolean; onDone(): void; onClose(): void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const text = await file.text();
      const format = /\.csv$/i.test(file.name) ? "csv" : /\.(geo)?json$/i.test(file.name) ? "geojson" : "auto";
      const r = await importFile(text, { format, mode, token: token || undefined });
      setMsg({
        ok: true,
        text: `יובאו ${r.imported} מבנים (${r.withAddress} עם כתובת מלאה)${r.deleted ? `, נמחקו ${r.deleted}` : ""}. סה"כ במערכת: ${r.total}.`,
      });
      onDone();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide">
        <h2>📥 ייבוא / עדכון קובץ כתובות</h2>
        <p className="muted small">
          נתמכים קבצי <b>GeoJSON</b> (שדות <code>addr:street:he</code> / <code>addr:street</code>, <code>addr:housenumber</code>) או{" "}
          <b>CSV</b> עם עמודות: <code>street</code> (או "רחוב"), <code>housenumber</code> (או "מספר"), <code>lat</code>, <code>lng</code>,
          ואופציונלית <code>id</code>, <code>name</code>.
        </p>
        <label className="file-pick">
          <input type="file" accept=".geojson,.json,.csv,text/csv,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <span>{file ? `📄 ${file.name} (${Math.round(file.size / 1024)} KB)` : "בחירת קובץ…"}</span>
        </label>
        <div className="seg">
          <button className={mode === "merge" ? "on" : ""} onClick={() => setMode("merge")}>
            מיזוג (הוספה ועדכון)
          </button>
          <button className={mode === "replace" ? "on" : ""} onClick={() => setMode("replace")}>
            החלפה מלאה
          </button>
        </div>
        {mode === "replace" && (
          <div className="muted small">בהחלפה מלאה יימחקו מבנים שאינם בקובץ (למעט מבנים שכבר דווחו בזירות).</div>
        )}
        {protectedImport && (
          <label>
            קוד מנהל
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
        )}
        {msg && <div className={msg.ok ? "alert ok" : "alert err"}>{msg.text}</div>}
        <button className="btn btn-primary btn-lg" disabled={!file || busy} onClick={run}>
          {busy ? "מייבא…" : "ייבוא"}
        </button>
        <button className="btn btn-ghost" onClick={onClose}>
          סגירה
        </button>
      </div>
    </div>
  );
}
