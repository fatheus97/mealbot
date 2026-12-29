/** A canvas above 16.7 million pixels stays empty in Safari. */
const MAX_PIXELS = 12_000_000;

/** The browser hands a copied picture over as PNG, which makes a phone photo
 *  larger than the upload may be. */
async function asJpeg(picture: Blob): Promise<File> {
  const bitmap = await createImageBitmap(picture);
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  // JPEG has no transparency: without this, see-through parts turn black.
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  if (!jpeg) throw new Error("no picture");
  return new File([jpeg], "clipboard.jpg", { type: "image/jpeg" });
}

/** The clipboard as a file to scan: its picture, else its text. Null when it
 *  holds neither; throws when the browser or the person refuses to show it. */
export async function clipboardFile(): Promise<File | null> {
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith("image/"));
    if (type) return asJpeg(await item.getType(type));
  }
  for (const item of items) {
    if (!item.types.includes("text/plain")) continue;
    const text = asText(await (await item.getType("text/plain")).text());
    if (text) return text;
  }
  return null;
}

const asText = (copied: string) => {
  const text = copied.trim();
  return text ? new File([text], "clipboard.txt", { type: "text/plain" }) : null;
};

/** The same for a paste with the keyboard, the only way a browser hands over a
 *  copied PDF. Reads `data` at once: it is empty after the event. */
export async function pastedFile(data: DataTransfer): Promise<File | null> {
  const file = [...data.files].find((f) => f.type === "application/pdf" || f.type.startsWith("image/"));
  if (!file) return asText(data.getData("text/plain"));
  return file.type === "application/pdf" ? file : asJpeg(file);
}
