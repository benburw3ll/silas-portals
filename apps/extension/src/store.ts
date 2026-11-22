// Two small facts the worker keeps across its restarts, in IndexedDB (which needs no permission):
// whether the owner paused it, and when each host last gave a page. Nothing of a page.

const DB = 'silas'
const STORE = 'state'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => {
      resolve(req.result)
    }
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB did not open'))
    }
  })
}

export async function load<T>(key: string, fallback: T): Promise<T> {
  const db = await open()
  return new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key)
    req.onsuccess = () => {
      resolve((req.result as T | undefined) ?? fallback)
    }
    req.onerror = () => {
      resolve(fallback)
    }
  })
}

export async function save(key: string, value: unknown): Promise<void> {
  const db = await open()
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => {
      resolve()
    }
    tx.onerror = () => {
      resolve()
    }
  })
}
