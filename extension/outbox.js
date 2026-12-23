// Files that were chosen but not sent yet: { id, name, blob, at }. They are kept
// on this computer's disk, so that they are sent even if the popup is closed or
// the network is down.
const settle = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function store(mode, work) {
  const opening = indexedDB.open("outbox", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("files", { keyPath: "id" });
  const database = await settle(opening);
  try {
    const transaction = database.transaction("files", mode);
    const written = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    const result = await settle(work(transaction.objectStore("files")));
    await written;
    return result;
  } finally {
    database.close();
  }
}

export const putFile = (file) => store("readwrite", (files) => files.put(file));
export const getFile = (id) => store("readonly", (files) => files.get(id));
export const listFiles = () => store("readonly", (files) => files.getAll());
export const dropFile = (id) => store("readwrite", (files) => files.delete(id));
export const dropFiles = () => store("readwrite", (files) => files.clear());
