import { messages, ConflictError } from "./i18n";
import type { MergePreview } from "./markdownMerge";
import { createTwoFilesPatch } from "diff";
import React, { useEffect, useMemo, useState } from "react";
import { DuplicateRemoteError, isTextPath, WorkspaceDriveSync, type DuplicateGroup, type ConflictPreview } from "./sync";
import type { ConflictInfo, PluginAPI, SyncProgress, SyncStatus } from "./types";
import { showToast } from "./toast";
import { refreshDriveDecorations } from "./decorations";
import { sharedClient } from "./client";
import { DriveComparison, openDriveDiffViewer, type DriveDiffDirection } from "./DiffViewer";

function canMerge(c: ConflictInfo) {
  return c.kind === "edit" && c.remoteName === c.path && /\.(md|markdown)$/i.test(c.path);
}

function mergeKey(c: ConflictInfo) {
  return JSON.stringify([c.id, c.path, c.remoteChecksum]);
}

type PreviewDirection = "push" | "pull";
type PreviewItem = { path: string; type: "new" | "modified" | "deleted" | "conflict" };

function previewItems(status: SyncStatus, direction: PreviewDirection): PreviewItem[] {
  const items = new Map<string, PreviewItem["type"]>();
  const add = (paths: string[], type: PreviewItem["type"]) => paths.forEach((path) => items.set(path, type));
  if (direction === "push") {
    add(status.localOnly, "new"); add(status.localChanges, "modified"); add(status.localDeletes, "deleted");
  } else {
    add(status.remoteOnly, "new"); add(status.remoteChanges, "modified"); add(status.remoteDeletes, "deleted");
  }
  add(status.conflicts.map((conflict) => conflict.path), "conflict");
  return [...items].map(([path, type]) => ({ path, type })).sort((a, b) => a.path.localeCompare(b.path));
}

function previewBlockReason(t: ReturnType<typeof messages>, status: SyncStatus, direction: PreviewDirection): string | null {
  if (status.conflicts.length) return t.blocked;
  if (direction === "push" && (status.remoteChanges.length || status.remoteOnly.length || status.remoteDeletes.length)) return t.pending;
  return null;
}

type StatKey = "local" | "remote" | "pushDeletes" | "pullDeletes";
function statItems(status: SyncStatus, key: StatKey): PreviewItem[] {
  const items = new Map<string, PreviewItem["type"]>();
  const add = (paths: string[], type: PreviewItem["type"]) => paths.forEach((path) => items.set(path, type));
  if (key === "local") { add(status.localOnly, "new"); add(status.localChanges, "modified"); }
  else if (key === "remote") { add(status.remoteOnly, "new"); add(status.remoteChanges, "modified"); }
  else if (key === "pushDeletes") add(status.localDeletes, "deleted");
  else add(status.remoteDeletes, "deleted");
  return [...items].map(([path, type]) => ({ path, type })).sort((a, b) => a.path.localeCompare(b.path));
}

function hasLocalFile(status: SyncStatus, path: string): boolean {
  if (status.localDeletes.includes(path) || status.remoteOnly.includes(path)) return false;
  return !status.conflicts.some((conflict) => conflict.path === path && conflict.kind === "localDeleteRemoteEdit");
}

function changeDiffDirection(status: SyncStatus, path: string): DriveDiffDirection {
  const localChange = status.localChanges.includes(path) || status.localOnly.includes(path) || status.localDeletes.includes(path);
  const remoteChange = status.remoteChanges.includes(path) || status.remoteOnly.includes(path) || status.remoteDeletes.includes(path);
  return localChange && !remoteChange ? "drive-to-local" : "local-to-drive";
}

function ChangeButtons({ api, status, item, busy }: { api: PluginAPI; status: SyncStatus; item: PreviewItem; busy: boolean }) {
  const t = messages(api.language);
  return <div className="gdrive-change-buttons">
    {isTextPath(item.path) ? <button type="button" className="secondary" disabled={busy} onClick={() => openDriveDiffViewer(api, item.path, changeDiffDirection(status, item.path))}>{t.diff}</button> : null}
    {hasLocalFile(status, item.path) && api.selectFile ? <button type="button" className="secondary" disabled={busy} onClick={() => api.selectFile?.(item.path)}>{t.open}</button> : null}
  </div>;
}

export function DriveSyncView({ api }: { api: PluginAPI }) {
  const t = messages(api.language);
  const statLabels = { local: t.localChanges, remote: t.remoteChanges, pushDeletes: t.pushDeletes, pullDeletes: t.pullDeletes };
  const countStatus = (value: SyncStatus) => t.count(value.localChanges.length + value.localOnly.length,
    value.remoteChanges.length + value.remoteOnly.length, value.conflicts.length);
  const client = useMemo(() => {
    try { return sharedClient(api); }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  }, [api]);
  const [connection, setConnection] = useState<Awaited<ReturnType<WorkspaceDriveSync["connection"]>>>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [duplicateContents, setDuplicateContents] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [preview, setPreview] = useState<PreviewDirection | null>(null);
  const [statDetail, setStatDetail] = useState<StatKey | null>(null);
  const [conflictPreviews, setConflictPreviews] = useState<Record<string, { open: boolean; loading?: boolean; value?: ConflictPreview; error?: string }>>({});
  const [mode, setMode] = useState("off");
  const [merges, setMerges] = useState<Record<string, MergePreview | null>>({});
  const [skipConflictBackups, setSkipConflictBackups] = useState(false);

  useEffect(() => {
    if (typeof client === "string") return;
    void api.storage?.get("mergeMode").then(value => setMode(value === "off" || value === "auto" ? value : "review"));
    setUnlocked(client.isUnlocked());
    void client.connection().then(setConnection).catch((error) => setMessage(String(error)));
  }, [client]);

  if (typeof client === "string") return <section className="gdrive-sync">
    <header><span className="gdrive-logo">G</span><div><strong>{t.sync}</strong><small>{t.subtitle}</small></div></header>
    <p className="gdrive-message danger">{client}</p>
  </section>;

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setMessage(""); setProgress(null);
    try { await action(); } catch (error) {
      setPreview(null);
      if (error instanceof DuplicateRemoteError) {
        setMessage(t.dupHelp);
        setDuplicates(error.groups); setDuplicateContents({}); setStatus(null); setPreview(null); setStatDetail(null);
        return;
      }
      setMessage(error instanceof Error ? error.message : String(error));
    }
    finally { setBusy(false); setProgress(null); }
  };

  const refresh = async (automatic = false) => {
    let next = await client.status(); setDuplicates([]);
    setMerges({});
    const saved = await api.storage?.get("mergeMode");
    setMode(saved === "off" || saved === "auto" ? saved : "review");
    if (automatic && saved === "auto") {
      for (const conflict of next.conflicts.filter(canMerge)) {
        const key = mergeKey(conflict);
        try {
          const merge = await client.proposeMerge(conflict);
          if (merge.automatic) await client.resolveConflicts([{ conflict, choice: "local", merge }]);
          else setMerges(prev => ({ ...prev, [key]: merge }));
        } catch {
          setMerges(prev => ({ ...prev, [key]: null }));
        }
      }
      next = await client.status();
    }
    setStatus(next); setPreview(null); setStatDetail(null); setMessage(countStatus(next));
    await refreshDriveDecorations(api);
  };

  const prepare = async (direction: PreviewDirection) => {
    const next = await client.status(); setDuplicates([]);
    setStatus(next); setPreview(direction); setStatDetail(null); setMessage(countStatus(next));
  };

  const toggleStatDetail = (key: StatKey) => { setPreview(null); setStatDetail((current) => (current === key ? null : key)); };

  const push = async () => {
    if (!status) return;
    const deletions = status.localDeletes.length;
    if (deletions && !window.confirm(t.pushConfirm(deletions))) return;
    showToast(t.summary("Push", await client.push(deletions > 0, status)));
    setStatus(await client.status()); setPreview(null); setStatDetail(null);
    await refreshDriveDecorations(api);
  };

  const pull = async () => {
    if (!status) return;
    const deletions = status.remoteDeletes.length;
    showToast(t.summary("Pull", await client.pull(deletions > 0, setProgress, status)));
    setStatus(await client.status()); setPreview(null); setStatDetail(null);
    await refreshDriveDecorations(api);
  };

  const fullPull = async () => {
    if (!window.confirm(t.fullConfirm)) return;
    showToast(t.summary(t.fullPull, await client.fullPull(true, setProgress)));
    setStatus(await client.status()); setDuplicates([]); setPreview(null); setStatDetail(null);
    await refreshDriveDecorations(api);
  };

  const resolve = async (targets: ConflictInfo[], choice: "local" | "remote", merge?: MergePreview) => {
    const resolved = await client.resolveConflicts(targets.map((conflict) => ({ conflict, choice, merge, backup: !skipConflictBackups })))
      .catch(error => {
        if (error instanceof DuplicateRemoteError || error instanceof ConflictError) throw error;
        throw new ConflictError(t.applyError);
      });
    const next = await client.status(); setDuplicates([]); setStatus(next);
    setConflictPreviews({});
    setMessage(t.resolved(resolved) + " " + countStatus(next));
    await refreshDriveDecorations(api);
  };

  const toggleConflictPreview = async (conflict: ConflictInfo) => {
    const key = `${conflict.kind}:${conflict.path}`;
    const current = conflictPreviews[key];
    if (current?.open) { setConflictPreviews((values) => ({ ...values, [key]: { ...current, open: false } })); return; }
    if (current?.value) { setConflictPreviews((values) => ({ ...values, [key]: { ...current, open: true } })); return; }
    setConflictPreviews((values) => ({ ...values, [key]: { open: true, loading: true } }));
    try {
      const value = await client.conflictPreview(conflict);
      setConflictPreviews((values) => ({ ...values, [key]: { open: true, value } }));
    } catch (error) {
      setConflictPreviews((values) => ({ ...values, [key]: { open: true, error: error instanceof ConflictError ? error.message : t.diffError } }));
    }
  };

  return <section className="gdrive-sync">
    <header><span className="gdrive-logo">G</span><div><strong>{t.sync}</strong><small>{t.subtitle}</small></div></header>
    {!connection ? <div className="gdrive-form">
      <p>{t.connectHelp}</p>
      <label><span>{t.token}</span><textarea rows={5} value={token} onChange={(event) => setToken(event.target.value)} disabled={busy} /></label>
      <button type="button" disabled={busy || !token.trim()} onClick={() => void run(async () => { const saved = await client.setup(token); setConnection(saved); setToken(""); setMessage(t.connected + " · " + saved.workspace.name); })}>{t.connect}</button>
    </div> : !unlocked ? <div className="gdrive-form">
      <p>{t.connected} · <strong>{connection.workspace.name}</strong></p>
      <label><span>{t.password}</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} /></label>
      <button type="button" disabled={busy || !password} onClick={() => void run(async () => { await client.unlock(password); setPassword(""); setUnlocked(true); setMessage(t.unlocked); })}>{t.unlock}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { await client.reset(); setConnection(null); setStatus(null); showToast(t.resetDone); })}>{t.reset}</button>
    </div> : <div className="gdrive-actions">
      <div className="gdrive-workspace"><span>{t.workspace}</span><strong>{connection.workspace.name}</strong><small>{connection.workspace.path}</small></div>
      {duplicates.length ? <div className="gdrive-preview gdrive-conflicts">
        <div className="gdrive-preview-header"><strong>{t.duplicates}</strong><span>{t.paths(duplicates.length)}</span></div>
        <p>{t.dupHelp}</p>
        {duplicates.map((group) => <div key={group.path}>
          <strong>{group.path}</strong>
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
            const contents = await client.duplicatePreview(group);
            setDuplicateContents((previous) => ({ ...previous, ...contents }));
          })}>{t.viewAll}</button>
          <ul>{group.files.map(({ id, file }) => <li key={id} className="is-conflict">
            <div className="gdrive-conflict-file"><span>{file.name}</span><small>ID: {id}</small>
              <small>{t.updated} · {file.modifiedTime || t.unknown} · {t.size} · {file.size ?? t.unknown} · MD5 · {file.md5Checksum || t.unknown}</small>
            </div>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await client.resolveDuplicate(group, id);
              setDuplicateContents({});
              await refresh();
            })}>{t.keepCopy}</button>
            {duplicateContents[id] !== undefined ? <div className="gdrive-conflict-detail"><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "24rem", overflow: "auto" }}>{duplicateContents[id]}</pre></div> : null}
          </li>)}</ul>
        </div>)}
      </div> : null}
      {status && <div className="gdrive-status-grid">
        <button type="button" className={statDetail === "local" ? "is-open" : ""} onClick={() => toggleStatDetail("local")}>{t.localChanges} <b>{status.localChanges.length + status.localOnly.length}</b></button>
        <button type="button" className={statDetail === "remote" ? "is-open" : ""} onClick={() => toggleStatDetail("remote")}>{t.remoteChanges} <b>{status.remoteChanges.length + status.remoteOnly.length}</b></button>
        <button type="button" className={statDetail === "pushDeletes" ? "is-open" : ""} onClick={() => toggleStatDetail("pushDeletes")}>{t.pushDeletes} <b>{status.localDeletes.length}</b></button>
        <button type="button" className={statDetail === "pullDeletes" ? "is-open" : ""} onClick={() => toggleStatDetail("pullDeletes")}>{t.pullDeletes} <b>{status.remoteDeletes.length}</b></button>
        <span className={status.conflicts.length ? "danger" : ""}>{t.conflicts} <b>{status.conflicts.length}</b></span>
      </div>}
      {status && statDetail ? <div className="gdrive-preview">
        <div className="gdrive-preview-header"><strong>{statLabels[statDetail]}</strong><span>{t.files(statItems(status, statDetail).length)}</span></div>
        {statItems(status, statDetail).length ? <ul>{statItems(status, statDetail).map((item) => <li key={`${item.type}:${item.path}`} className={`is-${item.type}`}><span className="gdrive-preview-type">{t[item.type]}</span><span>{item.path}</span><ChangeButtons api={api} status={status} item={item} busy={busy} /></li>)}</ul> : <p>{t.noFiles}</p>}
      </div> : null}
      {status?.conflicts.length ? <div className="gdrive-preview gdrive-conflicts">
        <div className="gdrive-preview-header"><strong>{t.conflicts}</strong><span>{t.files(status.conflicts.length)}</span></div>
        <p>{t.backupIntro}<code>KiokuFlow/conflict-backups/</code>{t.backupEnd}</p>
        <label className="gdrive-conflict-backup-option">
          <input type="checkbox" checked={skipConflictBackups} disabled={busy} onChange={(event) => setSkipConflictBackups(event.target.checked)} />
          <span>{t.skipBackup}</span>
        </label>
        <ul>{status.conflicts.map((conflict) => {
          const key = `${conflict.kind}:${conflict.path}`;
          const comparison = conflictPreviews[key];
          const id = mergeKey(conflict);
          const proposal = merges[id];
          return <li key={key} className="is-conflict">
            <div className="gdrive-conflict-file"><span>{conflict.path}</span><small>{t[conflict.kind]}</small></div>
            <div className="gdrive-conflict-buttons">
              <button type="button" className="secondary" disabled={busy || comparison?.loading} onClick={() => void toggleConflictPreview(conflict)}>{comparison?.open ? t.hideDiff : comparison?.value ? t.showDiff : t.viewDiff}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => resolve([conflict], "local"))}>{t.keepLocal}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => resolve([conflict], "remote"))}>{t.keepRemote}</button>
            </div>
            {mode !== "off" && canMerge(conflict) && <div className="gdrive-conflict-detail">
              <small>{t.hint}</small>
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                const merge = await client.proposeMerge(conflict).catch(error => {
                  if (error instanceof ConflictError || error instanceof DuplicateRemoteError) throw error;
                  throw new ConflictError(t.failed);
                });
                setMerges(prev => ({ ...prev, [id]: merge }));
              })}>{t.suggest}</button>
              {proposal === null && <small>{t.autoFailed}</small>}
              {proposal && <div>
                <textarea aria-label={t.result} rows={6} style={{ width: "100%" }} value={proposal.content}
                  onChange={event => {
                    const content = event.target.value;
                    setMerges(prev => ({ ...prev, [id]: { ...proposal, content } }));
                  }} />
                {(["local", "remote"] as const).map(side => <details key={side}><summary>{t[side]} → {t.result}</summary>
                  <pre style={{ overflow: "auto", maxHeight: "18rem" }}>{createTwoFilesPatch(t[side], t.result, proposal[side], proposal.content).replace(/^\\ No newline at end of file$/gm, t.noNewline)}</pre>
                </details>)}
                <button type="button" disabled={busy || !proposal.content.trim()}
                  onClick={() => void run(() => resolve([conflict], "local", proposal))}>{t.apply}</button>
              </div>}
            </div>}
            {comparison?.open ? <div className="gdrive-conflict-detail">
              {comparison.loading ? <p>{t.loading}</p> : comparison.error ? <p className="danger">{comparison.error}</p> : comparison.value ? <DriveComparison language={api.language} value={comparison.value} /> : null}
            </div> : null}
          </li>;
        })}</ul>
        <div className="gdrive-preview-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => resolve(status.conflicts, "local"))}>{t.allLocal}</button>
          <button type="button" disabled={busy} onClick={() => void run(() => resolve(status.conflicts, "remote"))}>{t.allRemote}</button>
        </div>
      </div> : null}
      {status && preview ? <div className="gdrive-preview">
        <div className="gdrive-preview-header"><strong>{preview === "push" ? t.pushTo : t.pullTo}</strong><span>{t.files(previewItems(status, preview).length)}</span></div>
        {previewItems(status, preview).length ? <ul>{previewItems(status, preview).map((item) => <li key={`${item.type}:${item.path}`} className={`is-${item.type}`}><span className="gdrive-preview-type">{t[item.type]}</span><span>{item.path}</span><ChangeButtons api={api} status={status} item={item} busy={busy} /></li>)}</ul> : <p>{t.noSync}</p>}
        {previewBlockReason(t, status, preview) ? <p className="danger">{previewBlockReason(t, status, preview)}</p> : null}
        <div className="gdrive-preview-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(null)}>{t.cancel}</button>
          <button type="button" disabled={busy || !!previewBlockReason(t, status, preview)} onClick={() => void run(preview === "push" ? push : pull)}>{preview === "push" ? t.confirmPush : t.confirmPull}</button>
        </div>
      </div> : null}
      <div className="gdrive-buttons">
        <button type="button" disabled={busy || !!preview} onClick={() => void run(() => refresh(true))}>{t.check}</button>
        <button type="button" disabled={busy || !!preview} onClick={() => void run(() => prepare("pull"))}>Pull</button>
        <button type="button" disabled={busy || !!preview} onClick={() => void run(() => prepare("push"))}>Push</button>
        <button type="button" className="secondary" disabled={busy || !!preview} onClick={() => void run(fullPull)}>{t.fullPull}</button>
      </div>
      <small>{t.syncNote}</small>
    </div>}
    {busy && <p className="gdrive-message">{progress ? `${progress.phase === "pull" ? "Pull" : progress.phase === "delete" ? t.delete : t.snapshot} ${progress.completed} / ${progress.total}${progress.path ? `: ${progress.path}` : ""}` : t.working}</p>}
    {message && <p className="gdrive-message">{message}</p>}
  </section>;
}
