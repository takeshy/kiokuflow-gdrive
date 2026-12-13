/*! diff
BSD 3-Clause License

Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/
import { applyPatch, reversePatch, structuredPatch } from "diff";
import { createRemote, ensureFolder, listFolderFiles, readRemote, updateRemote } from "./drive";
import type { PluginAPI, Workspace, WorkspaceFilesAPI } from "./types";

export interface ConflictEdit {
  path: string;
  oldContent: string;
  newContent: string;
  backupPath: string;
}

function historyName(path: string): string {
  return path.replace(/%/g, "%25").replace(/\//g, "%2F") + ".history.json";
}

// KiokuFlow Web stores bare unified hunks in history/files.
function historyEntry({ oldContent, newContent }: ConflictEdit) {
  const patch = structuredPatch("original", "modified", oldContent, newContent, undefined, undefined, { context: 3 });
  if (!patch.hunks.length || applyPatch(newContent, reversePatch(patch)) !== oldContent) return null;
  const lines: string[] = [];
  const stats = { additions: 0, deletions: 0 };
  for (const hunk of patch.hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      lines.push(line);
      if (line.startsWith("+")) stats.additions++;
      if (line.startsWith("-")) stats.deletions++;
    }
  }
  return { id: crypto.randomUUID(), timestamp: new Date().toISOString(), source: "manual", diff: lines.join("\n"), stats };
}

export async function saveConflictHistory(
  api: PluginAPI, token: string, root: string, files: WorkspaceFilesAPI, workspace: Workspace, edits: ConflictEdit[],
): Promise<void> {
  const history = await ensureFolder(api, token, root, "history");
  const folder = await ensureFolder(api, token, history, "files");
  // One listing for the batch. Keep backups for duplicate requests or Drive names.
  const ids = new Map<string, string | null>();
  for (const { name, id } of await listFolderFiles(api, token, folder)) {
    ids.set(name, ids.has(name) ? null : id);
  }
  const seen = new Set<string>();
  for (const edit of edits) {
    const name = historyName(edit.path);
    if (seen.has(name)) ids.set(name, null);
    seen.add(name);
  }

  async function sameWorkspace() {
    const current = await files.current();
    return current?.id === workspace.id && current.path === workspace.path;
  }

  async function save(edit: ConflictEdit) {
    const name = historyName(edit.path);
    const id = ids.get(name);
    if (id === null) return;
    const entry = historyEntry(edit);
    if (!entry) return;
    const log = id
      ? JSON.parse((await readRemote(api, token, id)).text)
      : { version: 1, path: edit.path, entries: [] };
    if (log.version !== 1 || log.path !== edit.path || !Array.isArray(log.entries)) return;
    log.entries = [...log.entries.slice(-99), entry];
    const content = JSON.stringify(log);
    if (id) await updateRemote(api, token, id, content, "application/json");
    else await createRemote(api, token, folder, name, content, "application/json");

    // Desktop's file API follows the currently mounted workspace.
    if (await sameWorkspace() && await files.read(edit.backupPath) === edit.oldContent && await sameWorkspace()) {
      await files.delete(edit.backupPath);
    }
  }

  for (let i = 0; i < edits.length; i += 5) {
    await Promise.allSettled(edits.slice(i, i + 5).map(save));
  }
}
