import { messages } from "./i18n";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { sharedClient } from "./client";
import type { ConflictPreview } from "./sync";
import type { PluginAPI } from "./types";
import { lineDiff, splitDiffRows, type DiffLine } from "./diff";
import { showToast } from "./toast";

type DiffViewMode = "unified" | "split";
export type DriveDiffDirection = "local-to-drive" | "drive-to-local";
// Preserve the existing preference across the plugin rename.
const DIFF_VIEW_MODE_KEY = "gemihub-gdrive:diff-view-mode";

function savedDiffViewMode(): DiffViewMode {
  if (typeof window === "undefined") return "split";
  try { return window.localStorage.getItem(DIFF_VIEW_MODE_KEY) === "unified" ? "unified" : "split"; }
  catch { return "split"; }
}

function formatSize(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB"];
  let size = value / 1024, unit = units[0];
  for (let index = 1; index < units.length && size >= 1024; index++) {
    size /= 1024; unit = units[index];
  }
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${unit}`;
}

export function DriveComparison({ value, language, direction = "local-to-drive" }: { value: ConflictPreview; language: string; direction?: DriveDiffDirection }) {
  const t = messages(language);
  const [viewMode, setViewMode] = useState<DiffViewMode>(savedDiffViewMode);
  const selectViewMode = (mode: DiffViewMode) => {
    setViewMode(mode);
    try { window.localStorage.setItem(DIFF_VIEW_MODE_KEY, mode); } catch { /* Keep the in-memory selection. */ }
  };
  const before = direction === "drive-to-local" ? value.remote : value.local;
  const after = direction === "drive-to-local" ? value.local : value.remote;
  const beforeLabel = direction === "drive-to-local" ? t.remote : t.local;
  const afterLabel = direction === "drive-to-local" ? t.local : t.remote;
  if (value.binary) return <div className="gdrive-conflict-comparison">
    <p>{t.binary}</p>
    <div className="gdrive-binary-comparison">
      <strong>{t.local}</strong><span>{value.local.exists ? value.local.name : t.deleted}</span><span>{formatSize(value.local.size)}</span><code>{value.local.md5 || "—"}</code>
      <strong>{t.remote}</strong><span>{value.remote.exists ? value.remote.name : t.deleted}</span><span>{formatSize(value.remote.size)}</span><code>{value.remote.md5 || "—"}</code>
    </div>
  </div>;

  const lines = lineDiff(before.text ?? "", after.text ?? "", undefined, t.unchanged);
  return <div className="gdrive-conflict-comparison">
    <div className="gdrive-diff-toolbar">
      <div className="gdrive-diff-heading"><span>{beforeLabel}: {before.exists ? before.name : t.deleted}</span><span>{afterLabel}: {after.exists ? after.name : t.deleted}</span></div>
      <div className="gdrive-diff-mode" aria-label={t.layout}>
        <button type="button" className={viewMode === "unified" ? "active" : ""} onClick={() => selectViewMode("unified")}>{t.unified}</button>
        <button type="button" className={viewMode === "split" ? "active" : ""} onClick={() => selectViewMode("split")}>{t.split}</button>
      </div>
    </div>
    {viewMode === "unified" ? <UnifiedDiff lines={lines} t={t} /> : <SplitDiff lines={lines} t={t} />}
  </div>;
}

function UnifiedDiff({ lines, t }: { lines: DiffLine[]; t: ReturnType<typeof messages> }) {
  return <div className="gdrive-diff" role="table" aria-label={t.unified}>
    {lines.map((line, index) => line.kind === "gap"
      ? <div className="gdrive-diff-gap" key={`gap:${index}`}>⋯ {line.text} ⋯</div>
      : <div className={`gdrive-diff-line is-${line.kind}`} key={`${line.kind}:${index}`}>
        <span className="gdrive-diff-number">{line.oldLine ?? ""}</span><span className="gdrive-diff-number">{line.newLine ?? ""}</span>
        <span className="gdrive-diff-mark">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span><code>{line.text || " "}</code>
      </div>)}
  </div>;
}

function SplitDiff({ lines, t }: { lines: DiffLine[]; t: ReturnType<typeof messages> }) {
  return <div className="gdrive-diff is-split" role="table" aria-label={t.split}>
    {splitDiffRows(lines).map((row, index) => "gap" in row
      ? <div className="gdrive-diff-gap" key={`gap:${index}`}>⋯ {row.gap.text} ⋯</div>
      : <div className="gdrive-diff-split-row" key={`row:${index}`}>
        <SplitDiffCell line={row.left} side="local" />
        <SplitDiffCell line={row.right} side="drive" />
      </div>)}
  </div>;
}

function SplitDiffCell({ line, side }: { line: DiffLine | null; side: "local" | "drive" }) {
  return <div className={`gdrive-diff-split-cell is-${line?.kind ?? "empty"}`}>
    {line ? <React.Fragment><span className="gdrive-diff-number">{side === "local" ? line.oldLine ?? "" : line.newLine ?? ""}</span>
      <span className="gdrive-diff-mark">{line.kind === "removed" ? "−" : line.kind === "added" ? "+" : " "}</span><code>{line.text || " "}</code></React.Fragment> : <code> </code>}
  </div>;
}

function DriveDiffDialog({ api, path, direction, close }: { api: PluginAPI; path: string; direction: DriveDiffDirection; close: () => void }) {
  const t = messages(api.language);
  const [comparison, setComparison] = useState<ConflictPreview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void sharedClient(api).fileComparison(path).then((value) => {
      if (!cancelled) setComparison(value);
    }).catch(() => {
      if (!cancelled) setError(t.diffError);
    });
    return () => { cancelled = true; };
  }, [api, path, t]);
  return <div className="gdrive-diff-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="gdrive-diff-dialog" role="dialog" aria-modal="true" aria-label={t.compare + " · " + path}>
      <header><div><strong>{t.compare}</strong><small>{path}</small></div><button type="button" className="secondary" onClick={close}>{t.close}</button></header>
      <div className="gdrive-diff-dialog-body">
        {error ? <p className="danger">{error}</p> : comparison ? <DriveComparison language={api.language} value={comparison} direction={direction} /> : <p>{t.loading}</p>}
      </div>
    </section>
  </div>;
}

export function openDriveDiffViewer(api: PluginAPI, path: string, direction: DriveDiffDirection = "local-to-drive"): void {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const close = () => { root.unmount(); container.remove(); };
  root.render(<DriveDiffDialog api={api} path={path} direction={direction} close={close} />);
}

export async function resetFileToDrive(api: PluginAPI, path: string): Promise<void> {
  if (!window.confirm(`Replace the local state of “${path}” with its current Google Drive state? Local-only files will be deleted.`)) return;
  const result = await sharedClient(api).resetFileToDrive(path);
  api.fileTree?.refreshDecorations();
  showToast(result === "unchanged" ? "The file is already in the Google Drive state." : `Local file ${result} from Google Drive.`);
}

export function installDriveDiffActions(api: PluginAPI): () => void {
  const compareAction = {
    id: "compare-with-google-drive",
    label: messages(api.language).compare,
    when: (target: { scope: "workspace" | "files"; isDirectory: boolean }) => target.scope === "workspace" && !target.isDirectory,
    onClick: (target: { path: string }) => openDriveDiffViewer(api, target.path),
  };
  const resetAction = {
    id: "reset-to-google-drive",
    label: "Reset to Google Drive state",
    when: (target: { scope: "workspace" | "files"; isDirectory: boolean }) => target.scope === "workspace" && !target.isDirectory,
    onClick: (target: { path: string }) => resetFileToDrive(api, target.path),
  };
  const disposers = [
    api.fileTree?.registerContextMenuItem?.(compareAction),
    api.fileViewer?.registerAction?.(compareAction),
    api.fileTree?.registerContextMenuItem?.(resetAction),
    api.fileViewer?.registerAction?.(resetAction),
  ].filter((dispose): dispose is () => void => typeof dispose === "function");
  return () => disposers.forEach((dispose) => dispose());
}
