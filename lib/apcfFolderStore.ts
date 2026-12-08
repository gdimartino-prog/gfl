export interface ApcfFileHandle {
  kind: "file" | "directory";
  name: string;
  getFile?: () => Promise<File>;
}

export interface ApcfDirectoryHandle {
  kind: "directory";
  name: string;
  entries: () => AsyncIterableIterator<[string, ApcfFileHandle]>;
  queryPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
}

const DB_NAME = "gfl-apcf-sync";
const DB_VERSION = 1;
const STORE_NAME = "handles";

export function apcfFolderKey(leagueId: number): string {
  return `league-${leagueId}`;
}

export function isValidApcfDirectoryHandle(value: unknown): value is ApcfDirectoryHandle {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ApcfDirectoryHandle>;
  return (
    candidate.kind === "directory" &&
    typeof candidate.name === "string" &&
    typeof candidate.entries === "function"
  );
}

function openApcfDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadSavedApcfFolder(leagueId: number): Promise<ApcfDirectoryHandle | null> {
  const db = await openApcfDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(apcfFolderKey(leagueId));
      let result: ApcfDirectoryHandle | null = null;

      req.onsuccess = () => {
        result = isValidApcfDirectoryHandle(req.result) ? req.result : null;
      };
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve(null);
    }
  });
}

export async function saveApcfFolder(
  leagueId: number,
  handle: ApcfDirectoryHandle,
): Promise<void> {
  const db = await openApcfDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(handle, apcfFolderKey(leagueId));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve();
    }
  });
}

export async function clearSavedApcfFolder(leagueId: number): Promise<void> {
  const db = await openApcfDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(apcfFolderKey(leagueId));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
      resolve();
    }
  });
}
