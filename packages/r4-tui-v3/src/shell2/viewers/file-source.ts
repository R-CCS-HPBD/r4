/**
 * Reading a file artifact from the local workspace (lane UX-S6b; kept by the
 * lane, not a worker task). An artifact's `ref` comes off the wire: a model
 * named it, and a remote session can name anything. The viewer reads only a
 * regular file that is inside the workspace root once every symlink is
 * resolved, reads at most `FILE_MAX_BYTES`, and refuses a binary file.
 *
 * The answer never throws: a refusal is a reason the viewer shows.
 */

import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { safeText } from "../../../../r4-console-core/src/render/index";

export type FileRead = { ok: true; text: string; truncated: boolean } | { ok: false; reason: string };

/** At most this many bytes of a file are read. */
export const FILE_MAX_BYTES = 1_000_000;
/** A NUL in this many first bytes marks a binary file. */
const BINARY_PROBE = 8_000;

function refuse(path: string, why: string): FileRead {
  return { ok: false, reason: `${safeText(path)}: ${why}` };
}

/** `child` is `root` or below it (both resolved). */
function inside(root: string, child: string): boolean {
  const rel = relative(root, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function resolved(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function readHead(real: string, size: number, maxBytes: number): Promise<Buffer> {
  // O_NOFOLLOW: the path was resolved; a symlink put there since is not followed.
  const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(Math.min(size, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * The text of `path` (relative to `root`, or absolute) when it is a regular
 * file inside `root`. Refused: an empty root or path, a path that does not
 * exist, one outside the root after symlinks, anything but a regular file,
 * a file with a NUL byte in its head. A file longer than `maxBytes` is read
 * up to it and marked `truncated`.
 */
export async function readWorkspaceFile(root: string, path: string, maxBytes = FILE_MAX_BYTES): Promise<FileRead> {
  const checked = await confined(root, path);
  return typeof checked === "string" ? readConfined(path, checked, maxBytes) : checked;
}

/** The resolved path of `path` when it is inside `root`, else the refusal. */
async function confined(root: string, path: string): Promise<string | FileRead> {
  if (root.trim() === "" || path.trim() === "") return refuse(path, "no file named");
  const realRoot = await resolved(root);
  const real = await resolved(resolve(root, path));
  if (realRoot === null || real === null) return refuse(path, "no such file");
  return inside(realRoot, real) ? real : refuse(path, "outside the workspace");
}

function firstLine(err: unknown): string {
  return err instanceof Error ? (err.message.split("\n")[0] ?? "unreadable") : "unreadable";
}

async function readConfined(path: string, real: string, maxBytes: number): Promise<FileRead> {
  try {
    const info = await stat(real);
    if (!info.isFile()) return refuse(path, "not a file");
    const head = await readHead(real, info.size, maxBytes);
    if (head.subarray(0, BINARY_PROBE).includes(0)) return refuse(path, "a binary file");
    return { ok: true, text: head.toString("utf8"), truncated: info.size > maxBytes };
  } catch (err) {
    return refuse(path, firstLine(err));
  }
}
