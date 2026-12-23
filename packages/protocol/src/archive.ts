export const maxUnpackedBytes = 100 * 1024 * 1024;

export class ArchiveTooBig extends Error {
  constructor() {
    super(
      `the archive unpacks to more than ${String(maxUnpackedBytes / 1024 / 1024)} MB`,
    );
  }
}

// The .tar in a .tar.gz someone uploaded, unpacked only up to the limit, since
// a small upload can hold far more than the server's memory.
export async function unzipped(archive: Uint8Array): Promise<Uint8Array> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;

  const unpacking = new Blob([new Uint8Array(archive)])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));

  for await (const chunk of unpacking) {
    size += chunk.byteLength;

    if (size > maxUnpackedBytes) {
      throw new ArchiveTooBig();
    }

    chunks.push(new Uint8Array(chunk));
  }

  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
