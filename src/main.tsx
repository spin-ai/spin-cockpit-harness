import React from "react";
import { createRoot } from "react-dom/client";
import { migrateLocalStorage } from "./ui";
import App from "./App";
import "@xterm/xterm/css/xterm.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./wiki.css";
import "./design-system.css";
import "./weknora-kb.css";
import "./weknora-kb-overrides.css";

migrateLocalStorage();
createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);

// 首屏画完后的空闲时间预取非首屏页面 chunk：切设置 / 资料 / 人物时不用等加载，也不占启动关键路径
const prefetchIdle = () => {
  const loaders = [
    () => import("./components/Settings"),
    () => import("./components/ProjectHome"),
    () => import("./components/Persona"),
    () => import("./components/Memory"),
    () => import("./components/Bots"),
    () => import("./components/PluginMarket"),
    () => import("./components/Zhulong"),
    () => import("./components/Guide"),
    () => import("./components/Requirements"),
    () => import("./components/GitView"),
    () => import("./components/SceneWorkspace"),
  ];
  for (const load of loaders) void load().catch(() => {});
};
if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(prefetchIdle, { timeout: 2500 });
else setTimeout(prefetchIdle, 1200);
