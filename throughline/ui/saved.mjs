// The code of recently opened repos, kept in this browser only.

const KEEP = 6;

const ready = () =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open("throughline", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("repos", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// Saving is a convenience: when the browser refuses, for example in a private window, the repo is simply read again.
export async function remember(id, files) {
  try {
    const store = (await ready()).transaction("repos", "readwrite").objectStore("repos");
    await done(store.put({ id, files, at: Date.now() }));
    const all = await done(store.getAll());
    for (const old of all.sort((a, b) => b.at - a.at).slice(KEEP)) store.delete(old.id);
  } catch (error) {
    console.warn("Throughline could not save this repo:", error);
  }
}

export async function recall(id) {
  try {
    return (await done((await ready()).transaction("repos").objectStore("repos").get(id)))?.files;
  } catch {
    return undefined;
  }
}

export async function forget(id) {
  try {
    await done((await ready()).transaction("repos", "readwrite").objectStore("repos").delete(id));
  } catch (error) {
    console.warn("Throughline could not delete the saved code of this repo:", error);
  }
}
