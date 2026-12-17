/** רדאר זיהוי נפילה – SVG + CSS קל (קרן סריקה מסתובבת, טבעות פועמות ונקודת זיהוי) */
export function RadarBadge() {
  return (
    <div className="radar" aria-hidden="true">
      <svg viewBox="0 0 200 200" className="radar-svg">
        <defs>
          <radialGradient id="rdBg" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#052e1a" />
            <stop offset="100%" stopColor="#020b07" />
          </radialGradient>
          <linearGradient id="rdSweep" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#22c55e" stopOpacity="0" />
            <stop offset="100%" stopColor="#4ade80" stopOpacity="0.55" />
          </linearGradient>
        </defs>
        <circle cx="100" cy="100" r="96" fill="url(#rdBg)" stroke="#22c55e" strokeWidth="2.5" />
        {[72, 48, 24].map((r) => (
          <circle key={r} cx="100" cy="100" r={r} fill="none" stroke="#22c55e" strokeOpacity="0.35" strokeWidth="1.2" />
        ))}
        <line x1="4" y1="100" x2="196" y2="100" stroke="#22c55e" strokeOpacity="0.25" />
        <line x1="100" y1="4" x2="100" y2="196" stroke="#22c55e" strokeOpacity="0.25" />
        <g className="radar-sweep">
          <path d="M100 100 L196 100 A96 96 0 0 0 167.9 32.1 Z" fill="url(#rdSweep)" />
          <line x1="100" y1="100" x2="196" y2="100" stroke="#86efac" strokeWidth="2" />
        </g>
        {/* נקודת זיהוי נפילה */}
        <circle className="radar-ping" cx="138" cy="66" r="6" fill="none" stroke="#ef4444" strokeWidth="2" />
        <circle className="radar-blip" cx="138" cy="66" r="5" fill="#ef4444" />
        <circle cx="100" cy="100" r="3.5" fill="#86efac" />
      </svg>
    </div>
  );
}
