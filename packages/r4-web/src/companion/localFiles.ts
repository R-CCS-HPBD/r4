/**
 * Deterministic intake inventory for a browser directory selection.
 *
 * Only supplied File objects matching the optional root-relative selections
 * are read. Hashing stays in the browser; no bytes or inventory entries are
 * sent anywhere by this helper.
 */

import { IncrementalSha256 } from "./sha256";

export interface LocalFileInventoryEntry {
  path: string;
  size: number;
  sha256: string;
}

interface SelectedFile {
  file: File;
  path: string;
}

function commonSelectedRoot(paths: string[]): string | null {
  const firstPath = paths[0];
  if (!firstPath) return null;
  const separator = firstPath.indexOf("/");
  if (separator <= 0) return null;
  const root = firstPath.slice(0, separator);
  return paths.every((path) => path.startsWith(`${root}/`)) ? root : null;
}

function comparePaths(left: SelectedFile, right: SelectedFile): number {
  if (left.path < right.path) return -1;
  if (left.path > right.path) return 1;
  return 0;
}

function normalizeSelection(selection: string): string {
  if (!selection) throw new Error("selection must not be empty");
  if (selection.startsWith("/")) {
    throw new Error(`selection must be root-relative, not absolute: ${selection}`);
  }
  const parts = selection.split("/");
  if (parts.includes("..")) {
    throw new Error(`selection must not contain parent traversal: ${selection}`);
  }
  return parts.filter((part) => part && part !== ".").join("/");
}

function isSelected(path: string, selections: string[]): boolean {
  return selections.some(
    (selection) => selection === "" || path === selection || path.startsWith(`${selection}/`),
  );
}

const READ_CHUNK_SIZE = 64 * 1024;

async function hashFile(file: File): Promise<string> {
  const hash = new IncrementalSha256();
  const read = file.arrayBuffer;
  for (let offset = 0; offset < file.size; offset += READ_CHUNK_SIZE) {
    const end = Math.min(offset + READ_CHUNK_SIZE, file.size);
    // Borrow Blob's reader for the slice so File-specific read errors still surface.
    const bytes = await read.call(file.slice(offset, end));
    hash.update(new Uint8Array(bytes));
  }
  return hash.digestHex();
}

/** Return sorted path/size/SHA-256 entries for the selected regular files. */
export async function collectLocalFiles(
  files: ArrayLike<File> | Iterable<File>,
  selections: Iterable<string> = [],
): Promise<LocalFileInventoryEntry[]> {
  const requested = Array.from(selections, normalizeSelection);
  const selection = Array.from(files, (file) => ({
    file,
    selectionPath: file.webkitRelativePath || file.name,
  }));
  const root = commonSelectedRoot(selection.map(({ selectionPath }) => selectionPath));
  const selected: SelectedFile[] = selection.map(({ file, selectionPath }) => ({
    file,
    path: root ? selectionPath.slice(root.length + 1) : selectionPath,
  }));
  const filtered = requested.length > 0
    ? selected.filter(({ path }) => isSelected(path, requested))
    : selected;
  filtered.sort(comparePaths);

  const inventory: LocalFileInventoryEntry[] = [];
  for (const { file, path } of filtered) {
    inventory.push({ path, size: file.size, sha256: await hashFile(file) });
  }
  return inventory;
}
