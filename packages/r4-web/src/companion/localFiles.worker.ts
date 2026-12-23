/// <reference lib="webworker" />

import { collectLocalFiles, type LocalFileInventoryEntry } from "./localFiles";

export interface LocalFilesWorkerRequest {
  files: Array<{ file: File; path: string }>;
  selections: string[];
}

export type LocalFilesWorkerResponse =
  | { inventory: LocalFileInventoryEntry[]; error?: never }
  | { inventory?: never; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<LocalFilesWorkerRequest>) => {
  try {
    const files = event.data.files.map(({ file, path }) => {
      Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
      return file;
    });
    const inventory = await collectLocalFiles(files, event.data.selections);
    const response: LocalFilesWorkerResponse = { inventory };
    scope.postMessage(response);
  } catch (error) {
    const response: LocalFilesWorkerResponse = {
      error: error instanceof Error ? error.message : String(error),
    };
    scope.postMessage(response);
  }
};
