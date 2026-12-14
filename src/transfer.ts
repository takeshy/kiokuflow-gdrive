import { downloadChunks, uploadChunks, DRIVE_CHUNK_BYTES, LARGE_FILE_BYTES } from "kiokuflow-sync-core/drive";
import { createMd5, md5Hash } from "kiokuflow-sync-core/hash";
import { guessMimeType, shouldTreatAsBinaryFile } from "kiokuflow-sync-core/files";
import { createRemote, driveTransport, readRemote, updateRemote } from "./drive";
import { readVerifiedFile } from "./workspace";
import { base64Buffer } from "./transport";
import type { FileSyncMeta, PluginAPI, WorkspaceFile, WorkspaceFilesAPI } from "./types";

const upgrade = "Update KiokuFlow Desktop for large workspace files.";
type Token = () => Promise<string>;

function reader(files: WorkspaceFilesAPI, file: WorkspaceFile) {
  return async (offset: number, length: number) => {
    if (!files.readChunk) throw new Error(upgrade);
    return new Uint8Array(base64Buffer(await files.readChunk(file.path, offset, length, file.size)));
  };
}

export async function* verifiedLocalChunks(files: WorkspaceFilesAPI, file: WorkspaceFile) {
  const read = reader(files, file);
  const hash = createMd5();
  for (let start = 0; start < file.size; start += DRIVE_CHUNK_BYTES) {
    const length = Math.min(DRIVE_CHUNK_BYTES, file.size - start);
    const bytes = await read(start, length);
    if (bytes.length !== length) throw new Error("Incomplete workspace read");
    hash.update(bytes);
    yield bytes;
  }
  if (hash.digest() !== file.md5) throw new Error(`Local file changed: ${file.path}`);
}

export async function verifyLocal(files: WorkspaceFilesAPI, file: WorkspaceFile) {
  if (file.size <= LARGE_FILE_BYTES || (!files.readChunk && file.size <= 64 * 1024 * 1024)) {
    await readVerifiedFile(files, file);
    return;
  }
  for await (const _chunk of verifiedLocalChunks(files, file)) { /* exhaust for checksum */ }
}

export async function pushFile(api: PluginAPI, files: WorkspaceFilesAPI, token: Token, parent: string, local: WorkspaceFile, id?: string) {
  const mimeType = guessMimeType(local.path);
  if (local.size > LARGE_FILE_BYTES && files.readChunk) {
    return uploadChunks(driveTransport(api), token, { ...local, name: local.path, id, parent, mimeType }, reader(files, local));
  }
  if (local.size > 64 * 1024 * 1024) throw new Error(upgrade);
  const content = await readVerifiedFile(files, local);
  return id ? updateRemote(api, await token(), id, content, mimeType)
    : createRemote(api, await token(), parent, local.path, content, mimeType);
}

export async function pullFile(
  api: PluginAPI, files: WorkspaceFilesAPI, token: Token, id: string, file: FileSyncMeta,
  local?: WorkspaceFile, path = local?.path ?? file.name,
) {
  const size = Number(file.size);
  let value: string | ArrayBuffer;
  if (size > LARGE_FILE_BYTES) {
    const chunks = downloadChunks(driveTransport(api), token, id, {size, md5: file.md5Checksum});
    if (files.writeChunks) return files.writeChunks(path, local?.md5 ?? "", chunks);
    // Older hosts only have a single-buffer write API. Bound the fallback.
    if (size > 96 * 1024 * 1024) throw new Error(upgrade);
    const bytes = new Uint8Array(size);
    let offset = 0;
    for await (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    value = bytes.buffer;
  } else {
    const content = await readRemote(api, await token(), id);
    if (path !== file.name && file.md5Checksum && md5Hash(new Uint8Array(content.buffer)) !== file.md5Checksum) {
      throw new Error("Drive file changed before backup");
    }
    value = shouldTreatAsBinaryFile(file.name) ? content.buffer : content.text;
  }
  if (local) {
    await verifyLocal(files, local);
    await files.update(path, value);
  } else await files.create(path, value);
}
