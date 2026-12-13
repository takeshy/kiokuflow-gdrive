import { messages } from "./i18n";
import React, { useEffect, useState } from "react";
import { EXCLUDE_PATTERNS_KEY } from "./sync";
import type { PluginAPI } from "./types";

export function DriveSyncSettings({ api }: { api: PluginAPI }) {
  const t = messages(api.language);
  const [mode, setMode] = useState("review");
  const [patterns, setPatterns] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void (async () => {
      const mode = await api.storage?.get("mergeMode");
      if (mode === "auto" || mode === "off") setMode(mode);
      const value = await api.storage?.get(EXCLUDE_PATTERNS_KEY) as string[] | null;
      setPatterns(Array.isArray(value) ? value.join("\n") : "");
    })();
  }, [api]);

  const save = async () => {
    const list = patterns.split("\n").map((line) => line.trim()).filter(Boolean);
    await api.storage?.set(EXCLUDE_PATTERNS_KEY, list);
    await api.storage?.set("mergeMode", mode);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  return <section className="gdrive-sync">
    <header><span className="gdrive-logo">G</span><div><strong>{t.sync}</strong><small>{t.settings}</small></div></header>
    <div className="gdrive-form">
      <label>{t.title}
        <select value={mode} onChange={e => setMode(e.target.value)}>
          <option value="off">{t.off}</option><option value="review">{t.review}</option><option value="auto">{t.auto}</option>
        </select>
      </label>
      <small>{t.help}</small>
      <label>
        <span>{t.patterns}</span>
        <textarea rows={6} value={patterns} onChange={(event) => setPatterns(event.target.value)} placeholder={"node_modules/\n*.tmp"} />
      </label>
      <small>{t.patternsHelp}</small>
      <button type="button" onClick={() => void save()}>{saved ? t.saved : t.save}</button>
    </div>
  </section>;
}
