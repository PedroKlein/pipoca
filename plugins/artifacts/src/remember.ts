// What was worked out of a file, by its hash, for the files read last. A
// read that failed is tried again.
export function remember<T>(
  limit = 500,
): (hash: string, load: () => Promise<T>) => Promise<T> {
  const known = new Map<string, Promise<T>>();

  return async (hash, load) => {
    const found = known.get(hash) ?? load();

    known.delete(hash);
    known.set(hash, found);

    for (const oldest of known.keys()) {
      if (known.size <= limit) {
        break;
      }

      known.delete(oldest);
    }

    try {
      return await found;
    } catch (error) {
      if (known.get(hash) === found) {
        known.delete(hash);
      }

      throw error;
    }
  };
}
