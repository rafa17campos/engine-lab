/** The names of the files shipped in a folder of the site (its index.json), fetched once. Without it there are none, and it is asked for again the next time. */
export function shippedIndex(folder: string): () => Promise<Set<string>> {
  let names: Promise<Set<string>> | null = null;
  return () => {
    names ??= fetch(`${folder}/index.json`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return new Set((await res.json()) as string[]);
      })
      .catch(() => {
        names = null;
        return new Set<string>();
      });
    return names;
  };
}
