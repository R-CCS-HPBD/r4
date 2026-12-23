export interface LocalFileRecord {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly lastModified: number;
  readonly sha256: string;
}

export interface LocalFileMetadata {
  readonly size: number;
  readonly type: string;
  readonly lastModified: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface LocalFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<LocalFileMetadata>;
}

export interface LocalDirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterable<LocalFileSystemHandleLike>;
}

export type LocalFileSystemHandleLike = LocalFileHandleLike | LocalDirectoryHandleLike;

/** Inventory metadata and SHA-256 digests only: no uploads, handle persistence, or network access. */
export async function collectLocalFiles(root: LocalDirectoryHandleLike): Promise<LocalFileRecord[]> {
  const records: LocalFileRecord[] = [];
  await collectDirectory(root, "", records);
  records.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return records;
}

async function collectDirectory(
  directory: LocalDirectoryHandleLike,
  parentPath: string,
  records: LocalFileRecord[],
): Promise<void> {
  for await (const entry of directory.values()) {
    const path = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      await collectDirectory(entry, path, records);
      continue;
    }

    const file = await entry.getFile();
    const digest = await sha256(file);
    records.push({
      path,
      name: entry.name,
      size: file.size,
      type: file.type,
      lastModified: file.lastModified,
      sha256: digest,
    });
  }
}

async function sha256(file: LocalFileMetadata): Promise<string> {
  const bytes = await file.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
