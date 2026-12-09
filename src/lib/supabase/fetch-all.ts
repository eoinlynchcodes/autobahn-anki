import type { PostgrestError } from "@supabase/supabase-js";

const PAGE_SIZE = 1000; // Supabase's default cap on rows per request

/**
 * Fetch every row of a query, a page at a time. `page` must apply a stable
 * order and the given range.
 */
export async function fetchAll<T>(
  page: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** True when a query failed because the adaptive study tables don't exist yet. */
export function isMissingTable(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "PGRST205";
}
