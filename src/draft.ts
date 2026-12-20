import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export class Problem extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function fields(raw: unknown, permitted: string[]) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => !permitted.includes(k))
  ) {
    throw new Problem(400, "Expected a JSON object with only the documented fields.");
  }
  return raw as Record<string, unknown>;
}

function fileName(name: unknown, pattern: RegExp) {
  if (
    typeof name !== "string" ||
    !pattern.test(name) ||
    isAbsolute(name) ||
    /[\\:\x00-\x1f]/.test(name) ||
    name.split("/").some((p) => !p || p.startsWith("."))
  ) {
    throw new Problem(400, "Use relative .mp4 and optional .jpg or .png paths within the media directory.");
  }
  return name;
}

export function draft(raw: unknown) {
  const input = fields(raw, [
    "file",
    "title",
    "description",
    "categoryId",
    "thumbnail",
    "selfDeclaredMadeForKids",
    "containsSyntheticMedia",
  ]);
  const {
    title,
    description = "",
    categoryId = "10",
    selfDeclaredMadeForKids,
    containsSyntheticMedia,
  } = input;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    [...title].length > 100 ||
    !title.isWellFormed() ||
    /[<>\x00-\x1f]/.test(title)
  )
    throw new Problem(400, "Use a title of 1–100 characters without angle brackets or line breaks.");
  if (
    typeof description !== "string" ||
    !description.isWellFormed() ||
    /[<>\0]/.test(description) ||
    Buffer.byteLength(description) > 5000
  )
    throw new Problem(400, "Use a description up to 5,000 UTF-8 bytes without angle brackets.");
  if (typeof categoryId !== "string" || !/^[1-9]\d{0,5}$/.test(categoryId))
    throw new Problem(400, "Use a numeric string for categoryId.");
  if (typeof selfDeclaredMadeForKids !== "boolean" || typeof containsSyntheticMedia !== "boolean")
    throw new Problem(400, "Choose true or false for selfDeclaredMadeForKids and containsSyntheticMedia.");
  return {
    file: fileName(input.file, /\.mp4$/i),
    thumbnail: input.thumbnail === undefined ? undefined : fileName(input.thumbnail, /\.(jpe?g|png)$/i),
    snippet: { title: title.trim(), description, categoryId },
    status: { privacyStatus: "private" as const, selfDeclaredMadeForKids, containsSyntheticMedia },
  };
}

export type Draft = ReturnType<typeof draft>;

async function withFile<T>(root: string, name: string, work: (handle: FileHandle) => Promise<T>): Promise<T> {
  let handle: FileHandle;
  try {
    const path = join(root, name);
    if ((await realpath(path)) !== path || relative(root, path).startsWith(".." + sep)) throw new Error();
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new Problem(
      400,
      "Media must be a readable file inside the configured folder. Links are unsupported.",
    );
  }
  try {
    if (!(await handle.stat()).isFile()) throw new Problem(400, "Expected a regular media file.");
    return await work(handle);
  } finally {
    await handle.close();
  }
}

export async function withMovie<T>(
  root: string,
  name: string,
  work: (file: FileHandle, fingerprint: string, size: number) => Promise<T>,
) {
  return withFile(root, name, async (file) => {
    const { dev, ino, size, mtimeNs } = await file.stat({ bigint: true });
    const head = Buffer.alloc(12);
    const read = await file.read(head, 0, head.length, 0);
    if (size < 12n || read.bytesRead !== 12 || head.toString("ascii", 4, 8) !== "ftyp") {
      throw new Problem(400, "Expected an MP4 file with a file type header.");
    }
    return work(file, [dev, ino, size, mtimeNs].join("-"), Number(size));
  });
}

export async function cover(root: string, name: string) {
  return withFile(root, name, async (file) => {
    const { size } = await file.stat();
    if (size < 4 || size > 2 * 1024 * 1024)
      throw new Problem(400, "Use a JPEG or PNG thumbnail up to 2 MiB.");
    const bytes = await file.readFile();
    if (/\.png$/i.test(name) && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
      return { bytes, mime: "image/png" as const };
    if (/\.jpe?g$/i.test(name) && bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
      return { bytes, mime: "image/jpeg" as const };
    throw new Problem(400, "Thumbnail bytes must match the file extension.");
  });
}
