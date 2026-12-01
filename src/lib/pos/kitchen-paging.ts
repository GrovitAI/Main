/**
 * Reading every row of a long list, a page at a time (task 342). One request for "the latest 500"
 * silently dropped the oldest entries once a kitchen had more than that, so History, the branch and
 * vendor statements and the figures worked out from them lost days without saying so.
 */
export const PAGE_SIZE = 500;

export type PageResult<T> = { data: T[] | null; error: unknown };
export type RowsResult<T> = { data: T[]; error: null } | { data: null; error: unknown };

/**
 * Asks for page after page (inclusive row numbers, as Supabase's range takes them) until one comes
 * back short. `limit` stops early for a list that is meant to show only the latest few. The page
 * size must not be above the server's own row cap, or a full page would look like the last one.
 */
export async function readEveryRow<T>(
  readPage: (from: number, to: number) => PromiseLike<PageResult<T>>, limit?: number, size: number = PAGE_SIZE,
): Promise<RowsResult<T>> {
  const rows: T[] = [];
  for (;;) {
    const want = limit === undefined ? size : Math.min(size, limit - rows.length);
    if (want <= 0) return { data: rows, error: null };
    const { data, error } = await readPage(rows.length, rows.length + want - 1);
    if (error) return { data: null, error };
    const page = data ?? [];
    rows.push(...page);
    if (page.length < want) return { data: rows, error: null };
  }
}

/** The first of each id: a row saved between two pages pushes one already read onto the next. */
export function uniqueById<T extends { id: string }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}
