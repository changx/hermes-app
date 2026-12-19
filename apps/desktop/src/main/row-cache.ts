/**
 * Keeps a projected row's object identity while its inputs are unchanged.
 *
 * Every publish builds a snapshot for the main window and for each tab, and `snapshotDelta` compares the
 * rows of each one. Rows that are the same object are skipped at once; new objects are compared with
 * `JSON.stringify`. Directory rows (Projects, Sessions) used to be rebuilt on every snapshot, so a
 * publish serialized the whole directory once per page. A reconnect publishes many times in a burst,
 * and the main process (which also carries keyboard input) blocked for 60–150 ms.
 *
 * One pass covers one snapshot: `begin()`, then `row()` for each row, then `end()`. Rows not seen in
 * the pass are dropped. When the inputs changed but the rebuilt row has the same content (a directory
 * refresh returns new objects for unchanged Sessions), the old row object is kept.
 */
export class RowCache<T> {
  private rows = new Map<string, { sources: readonly unknown[]; row: T }>();
  private next = new Map<string, { sources: readonly unknown[]; row: T }>();

  begin(): void { this.next = new Map(); }

  row(id: string, sources: readonly unknown[], build: () => T): T {
    const old = this.rows.get(id) ?? this.next.get(id);
    if (old && old.sources.length === sources.length && old.sources.every((value, index) => value === sources[index])) {
      this.next.set(id, old); return old.row;
    }
    const fresh = build();
    const row = old && JSON.stringify(old.row) === JSON.stringify(fresh) ? old.row : fresh;
    this.next.set(id, { sources, row });
    return row;
  }

  end(): void { this.rows = this.next; this.next = new Map(); }
}
