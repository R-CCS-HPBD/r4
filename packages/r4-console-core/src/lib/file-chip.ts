/**
 * File-kind chips of a user message (`[Image 1]`, `[PDF 1]`, `[SVG 1]`): a
 * copy of the classic shell's `packages/r4-tui-v3/src/lib/file-chip.ts`
 * detection (2026-12-24, next-shell parity row G37). The core imports
 * nothing outside `src/`, so the rule lives here too; the text itself is
 * never changed, only the chips are derived from it.
 */

const FILE_TOKEN = /(^|[\s@"'([{])([\w~.\-/\\]+\.(?:png|jpe?g|gif|bmp|webp|svg|pdf))(?=$|[\s"'()\]}>,.;:?])/gim;

const KIND_BY_EXT: Readonly<Record<string, string>> = {
  png: "Image",
  jpg: "Image",
  jpeg: "Image",
  gif: "Image",
  bmp: "Image",
  webp: "Image",
  svg: "SVG",
  pdf: "PDF",
};

export interface FileChip {
  path: string;
  kind: string;
}

function kindOf(path: string): string {
  const ext = /\.([a-z0-9]+)$/.exec(path.toLowerCase())?.[1] ?? "";
  return Object.hasOwn(KIND_BY_EXT, ext) ? (KIND_BY_EXT[ext] as string) : "File";
}

/** The image and PDF paths a text names, each once, in order. */
export function detectFileChips(text: string): FileChip[] {
  const seen = new Map<string, FileChip>();
  for (const match of text.matchAll(FILE_TOKEN)) {
    const path = match[2] as string;
    if (!seen.has(path)) seen.set(path, { path, kind: kindOf(path) });
  }
  return [...seen.values()];
}

/** `Image 1`, `Image 2`, `PDF 1`: one label per chip, numbered by kind. */
export function fileChipLabels(text: string): string[] {
  const counts = new Map<string, number>();
  return detectFileChips(text).map((chip) => {
    const n = (counts.get(chip.kind) ?? 0) + 1;
    counts.set(chip.kind, n);
    return `${chip.kind} ${n}`;
  });
}
