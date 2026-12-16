// Three-way merge of drawings files by id (the same rules as src-tauri/src/store.rs merge3).
// Used to put changes made on disk (an agent's proposal, a git pull) into what is on screen
// without losing local edits, and by the browser build's save.

type Doc = { drawings?: { id?: string }[] } & Record<string, unknown>;

const list = (raw: string | null): { id?: string }[] => {
  try { return (JSON.parse(raw ?? '{}') as Doc).drawings ?? []; } catch { return []; }
};

/** `local` wins where both sides changed a drawing. Returns the merged drawings list. */
export function merge3<T extends { id?: string }>(base: string | null, local: T[], theirs: T[]): T[] {
  const key = (d: unknown) => JSON.stringify(d);
  const b = new Map(list(base).map((d) => [d.id, key(d)]));
  const t = new Map(theirs.map((d) => [d.id, d]));
  const l = new Set(local.map((d) => d.id));
  const out: T[] = [];
  for (const d of local) {
    const unchangedHere = d.id != null && b.get(d.id) === key(d);
    const there = d.id != null ? t.get(d.id) : undefined;
    if (unchangedHere && !there) continue; // deleted outside
    out.push(unchangedHere && there ? there : d);
  }
  for (const d of theirs) if (d.id != null && !l.has(d.id) && !b.has(d.id)) out.push(d); // added outside
  return out;
}

/** Browser build: the file-level version of the Rust save (no lock needed in one tab). */
export function mergeFiles(base: string | null, seen: string | null, local: string, theirs: string | null): string {
  if (theirs == null || theirs === seen || theirs === local) return local;
  let doc: Doc, other: Doc;
  try { doc = JSON.parse(local); other = JSON.parse(theirs); } catch { return local; }
  if (!Array.isArray(other?.drawings)) return local; // not a drawings file (e.g. a bad git merge)
  doc.drawings = merge3(base, doc.drawings ?? [], other.drawings ?? []);
  return JSON.stringify(doc, null, 2);
}
