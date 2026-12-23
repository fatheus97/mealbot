import { Capacitor, registerPlugin } from "@capacitor/core";

interface SaveFilePlugin {
  /** Asks where to save. Resolves also when the person closed the question. */
  save(file: { name: string; type: string; text: string }): Promise<void>;
}

// Only the Android app has it (mobile/android, SaveFile.java): a web view there
// ignores the click below. The iPhone app and the browser save by themselves.
const SaveFile = registerPlugin<SaveFilePlugin>("SaveFile");

/** Gives the person a text file the page made. */
export async function saveFile(blob: Blob, name: string): Promise<void> {
  if (Capacitor.isPluginAvailable("SaveFile")) {
    await SaveFile.save({ name, type: blob.type, text: await blob.text() });
    return;
  }
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    // Deferred: revoking synchronously can beat the browser to reading the blob
    // in some engines, and the object would otherwise be pinned for the life of
    // the document — an export is the largest thing this app holds in memory.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
