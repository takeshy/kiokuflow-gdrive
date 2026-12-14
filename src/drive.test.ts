/// <reference lib="deno.ns" />
import { assertEquals } from "jsr:@std/assert";
import { conflictBackupName, isUserExcludedPath, metaFromFiles, writeSyncMeta, type DriveFile } from "./drive.ts";
import type { HTTPRequest, HTTPResponse, PluginAPI, SyncMeta } from "./types.ts";

const rootFiles: DriveFile[] = [
  { id: "doc1", name: "notes/a.md", mimeType: "text/markdown", md5Checksum: "m1", modifiedTime: "t1", createdTime: "c1", size: "3" },
];

const existingMeta: SyncMeta = {
  lastUpdatedAt: "2026-01-01T00:00:00.000Z",
  files: {
    doc1: { name: "notes/a.md", mimeType: "text/markdown", md5Checksum: "m0", modifiedTime: "t0", shared: true, webViewLink: "https://drive.google.com/x" },
    gdoc: { name: "Planning", mimeType: "application/vnd.google-apps.document", md5Checksum: "", modifiedTime: "t0" },
  },
};

function driveMock(): { api: PluginAPI; writes: string[] } {
  const writes: string[] = [];
  const ok = (body: string): HTTPResponse => ({ status: 200, headers: {}, body, bodyBase64: "" });
  const api: PluginAPI = {
    language: "en",
    registerView() {},
    network: {
      async request(request: HTTPRequest): Promise<HTTPResponse> {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/upload/")) {
          writes.push(request.body ?? "");
          return ok(JSON.stringify({ id: "meta" }));
        }
        if (url.pathname.endsWith("/files/meta") && url.searchParams.get("alt") === "media") return ok(writes.at(-1) ?? JSON.stringify(existingMeta));
        if ((url.searchParams.get("q") ?? "").includes("_sync-meta.json")) {
          return ok(JSON.stringify({ files: [{ id: "meta", name: "_sync-meta.json", mimeType: "application/json", modifiedTime: "t0" }] }));
        }
        return ok(JSON.stringify({ files: rootFiles }));
      },
    },
  };
  return { api, writes };
}

Deno.test("conflict backups use the shared reversible timestamped names", () => {
  const now = new Date("2026-07-19T01:02:03.000Z");
  assertEquals(conflictBackupName("notes/a.md", now), "notes%2Fa_20260719_010203_000.md");
  assertEquals(conflictBackupName("README", now), "README_20260719_010203_000");
});

Deno.test("user exclude patterns support folder prefixes and glob wildcards", () => {
  const patterns = ["drafts/", "*.tmp", "notes/secret-?.md"];
  assertEquals(isUserExcludedPath("drafts/a.md", patterns), true);
  assertEquals(isUserExcludedPath("drafts", patterns), true);
  assertEquals(isUserExcludedPath("notes/drafts/a.md", patterns), false);
  assertEquals(isUserExcludedPath("scratch.tmp", patterns), true);
  assertEquals(isUserExcludedPath("nested/scratch.tmp", patterns), true);
  assertEquals(isUserExcludedPath("notes/secret-1.md", patterns), true);
  assertEquals(isUserExcludedPath("notes/secret-12.md", patterns), false);
  assertEquals(isUserExcludedPath("notes/a.md", patterns), false);
  assertEquals(isUserExcludedPath("notes/a.md", []), false);
});

Deno.test("writeSyncMeta keeps sharing state and Google Workspace entries", async () => {
  const { api, writes } = driveMock();
  await writeSyncMeta(api, "token", "root", metaFromFiles(rootFiles));

  assertEquals(writes.length, 1);
  const written = JSON.parse(writes[0]) as SyncMeta;
  assertEquals(written.files.doc1.md5Checksum, "m1");
  assertEquals(written.files.doc1.shared, true);
  assertEquals(written.files.doc1.webViewLink, "https://drive.google.com/x");
  assertEquals(written.files.gdoc.name, "Planning");
});

import { pullFile, pushFile } from "./transfer.ts";
import { DRIVE_CHUNK_BYTES } from "kiokuflow-sync-core/drive";
import type { WorkspaceFilesAPI } from "./types.ts";

Deno.test("pull and push above 64 MiB use bounded Workspace and Drive requests", async () => {
  const size = 64 * 1024 * 1024 + 1;
  const block = new Uint8Array(DRIVE_CHUNK_BYTES);
  const md5 = "279f6c15a48c009464bece2b1bb75a70"; // 64 MiB + one zero byte
  const base64 = btoa("\0".repeat(DRIVE_CHUNK_BYTES));
  const local = {path:"blob.zip", size, md5, binary:true, modTime:1, createdTime:1};
  const remote = {...existingMeta.files.doc1, name:local.path, size:String(size), md5Checksum:md5};
  let received = 0;
  let sent = 0;
  const files = {
    async writeChunks(path: string, previous: string, chunks: AsyncIterable<Uint8Array>) {
      assertEquals([path, previous], [local.path, ""]);
      for await (const chunk of chunks) {
        assertEquals(chunk.length, Math.min(size - received, DRIVE_CHUNK_BYTES));
        received += chunk.length;
      }
    },
    async readChunk(_path: string, offset: number, length: number, expectedSize: number) {
      assertEquals(expectedSize, size);
      assertEquals(offset, sent);
      return length === 1 ? "AA==" : base64;
    },
  } as WorkspaceFilesAPI;
  const {api} = driveMock();
  api.network!.request = async (req): Promise<HTTPResponse> => {
    const empty = {body:"", bodyBase64:"", headers:{}};
    if (req.method === "GET") {
      const end = Math.min(received + DRIVE_CHUNK_BYTES, size) - 1;
      assertEquals(req.headers!.Range, `bytes=${received}-${end}`);
      return {...empty, status:206, headers:{"content-range":`bytes ${received}-${end}/${size}`}, bodyBase64:received === end ? "AA==" : base64};
    }
    if (req.method === "PATCH") return {...empty, status:200, headers:{location:"https://www.googleapis.com/upload/test"}};
    assertEquals(req.method, "PUT");
    sent += atob(req.bodyBase64!).length;
    return sent === size ? {...empty, status:200, body:JSON.stringify({...remote,id:"id"})}
      : {...empty, status:308, headers:{range:`bytes=0-${sent-1}`}};
  };
  await pullFile(api, files, async () => "token", "id", remote);
  await pushFile(api, files, async () => "token", "root", local, "id");
  assertEquals([received, sent], [size, size]);
});
