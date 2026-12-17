// PDFs the student opened in the page reader, remembered in this browser only
// (IndexedDB) so the next citation from the same book opens straight onto the
// real page. Nothing here is uploaded: G&D's servers keep the text of an
// upload, not the file, and this does not change that.
//
// Keyed by the library file's name, so every copy of the same book shares one
// entry. Every function fails quietly: if the browser refuses storage (private
// mode, full disk), the reader simply asks for the file again.

const DB_NAME = "gd-local-pdfs";
const STORE = "pdfs";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("no indexedDB"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function keyFor(fileName: string): string {
  return fileName.trim().toLowerCase();
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** The remembered PDF's bytes for this library file, or null. */
export async function loadLocalPdf(fileName: string): Promise<Uint8Array | null> {
  try {
    const value = await run<unknown>("readonly", (s) => s.get(keyFor(fileName)));
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
    return null;
  } catch {
    return null;
  }
}

/** Remember a PDF for this library file. Returns false if the browser refused. */
export async function saveLocalPdf(fileName: string, file: Blob): Promise<boolean> {
  try {
    await run("readwrite", (s) => s.put(file, keyFor(fileName)));
    return true;
  } catch {
    return false;
  }
}

export async function forgetLocalPdf(fileName: string): Promise<void> {
  try {
    await run("readwrite", (s) => s.delete(keyFor(fileName)));
  } catch {
    /* nothing to forget */
  }
}
