import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AdminReset } from "./AdminReset";
import "./styles.css";

// /admin-reset – איפוס חירום למנהל מערכת (לא מקושר מאף מסך)
const isAdminReset = window.location.pathname.replace(/\/+$/, "").toLowerCase() === "/admin-reset";

createRoot(document.getElementById("root")!).render(<StrictMode>{isAdminReset ? <AdminReset /> : <App />}</StrictMode>);
