import express from "express";
import compression from "compression";
import path from "node:path";
import { existsSync } from "node:fs";
import { api } from "./routes.js";
import { applyAddressEnrichment, autoSeedIfEmpty, ensureExtraStreets } from "./seedCore.js";
import { usingDefaultSuperKey } from "./auth.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  compression({
    filter: (req, res) => !req.path.startsWith("/api/events") && compression.filter(req, res),
  })
);
app.use(express.json({ limit: "1mb" }));
app.use("/api", api);

const clientDir = path.resolve(process.cwd(), "dist");
if (existsSync(clientDir)) {
  app.use(express.static(clientDir, { maxAge: "1h", index: false }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(path.join(clientDir, "index.html"));
  });
}

const port = Number(process.env.PORT) || 3001;
app.listen(port, () => {
  console.log(`[server] מאזין על פורט ${port}`);
  if (usingDefaultSuperKey()) console.warn("[security] SUPER_ADMIN_KEY לא הוגדר – בשימוש ברירת המחדל. יש להגדיר מפתח חזק ב-Render!");
  if (!process.env.COMMANDER_PIN?.trim()) console.warn("[security] COMMANDER_PIN לא הוגדר – קוד המפקדים ההתחלתי הוא 1234");
  autoSeedIfEmpty()
    .then(() => ensureExtraStreets())
    .then(() => applyAddressEnrichment())
    .catch((e) => console.error("[seed] נכשל:", e));
});
