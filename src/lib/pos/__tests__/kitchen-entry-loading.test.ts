import { readEveryRow, uniqueById } from '@/lib/pos/kitchen-paging';
import { historyNeedsOlder } from '@/lib/pos/kitchen-history-utils';
import { fetchKitchenEntries } from '@/lib/pos/kitchen-service';
import { partyBalanceOf } from '@/lib/pos/kitchen-utils';

// A stand-in for the database: it keeps every row and answers only the page that is asked for.
let mockRows: Record<string, unknown>[] = [];
let mockFailFrom: number | null = null;
const mockCalls: { range: [number, number]; filters: string[] }[] = [];

jest.mock('../supabase', () => ({
  supabase: {
    from: () => {
      const call = { range: [0, 0] as [number, number], filters: [] as string[] };
      const query = {
        select: () => query, order: () => query,
        eq: (c: string, v: unknown) => { call.filters.push(`${c}=${String(v)}`); return query; },
        gte: (c: string, v: string) => { call.filters.push(`${c}>=${v}`); return query; },
        lte: (c: string, v: string) => { call.filters.push(`${c}<=${v}`); return query; },
        lt: (c: string, v: string) => { call.filters.push(`${c}<${v}`); return query; },
        in: () => query, is: () => query,
        range: (from: number, to: number) => { call.range = [from, to]; return query; },
        then: (resolve: (v: unknown) => unknown) => {
          mockCalls.push(call);
          const failed = mockFailFrom !== null && call.range[0] >= mockFailFrom;
          return Promise.resolve(failed ? { data: null, error: { message: 'boom' } } : { data: mockRows.slice(call.range[0], call.range[1] + 1), error: null }).then(resolve);
        },
      };
      return query;
    },
  },
}));
jest.mock('../tenant-context', () => ({ getTenantContext: () => ({ tenant_id: 't1', branch_id: 'k1' }), TENANT_ID: 't1', BRANCH_ID: 'k1' }));
jest.mock('../use-session-store', () => ({ useSessionStore: { getState: () => ({ staff: null }) } }));

/** Newest day first, as the database sends them: the last rows are 1 to 4 November. */
const makeRows = (n: number): Record<string, unknown>[] => Array.from({ length: n }, (_, i) => ({
  id: `e${i}`, type: 'spent', entry_date: i < n - 110 ? '2026-11-20' : '2026-11-02', created_at: '2026-11-20T10:00:00Z', created_by: 'A', amount_paise: 100, paid: true, lines: [],
}));

beforeEach(() => { mockRows = []; mockFailFrom = null; mockCalls.length = 0; });

describe('fetchKitchenEntries', () => {
  it('brings every entry when there are more than 500, so the oldest days are not lost', async () => {
    mockRows = makeRows(627);
    const res = await fetchKitchenEntries({ from: '2026-09-01', includeVoided: true });
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(627);
    expect(res.data?.filter((e) => e.entry_date === '2026-11-02')).toHaveLength(110);
    expect(mockCalls.map((c) => c.range)).toEqual([[0, 499], [500, 999]]);
    // Every page keeps to this kitchen and the chosen days.
    for (const c of mockCalls) expect(c.filters).toEqual(['tenant_id=t1', 'branch_id=k1', 'entry_date>=2026-09-01']);
  });

  it('asks for the days before the recent ones, and for one name, when told to', async () => {
    await fetchKitchenEntries({ before: '2026-09-01', party_id: 'v1' });
    expect(mockCalls[0]?.filters).toEqual(['tenant_id=t1', 'branch_id=k1', 'entry_date<2026-09-01', 'party_id=v1']);
  });

  it('stops at the limit only for a caller that gives one', async () => {
    mockRows = makeRows(900);
    const res = await fetchKitchenEntries({ limit: 600 });
    expect(res.data).toHaveLength(600);
    expect(mockCalls.map((c) => c.range)).toEqual([[0, 499], [500, 599]]);
  });

  it('says it failed when a later page fails, and does not show part of the list as all of it', async () => {
    mockRows = makeRows(627);
    mockFailFrom = 500;
    const res = await fetchKitchenEntries();
    expect(res.data).toBeNull();
    expect(res.error).toBeTruthy();
  });
});

describe('paging', () => {
  it('asks once more after a page that is exactly full', async () => {
    const asked: number[] = [];
    const res = await readEveryRow(async (from, to) => { asked.push(from); return { data: [1, 2, 3, 4].slice(from, to + 1), error: null }; }, undefined, 2);
    expect(res.data).toEqual([1, 2, 3, 4]);
    expect(asked).toEqual([0, 2, 4]);
  });

  it('drops a row read twice because a new one was saved between two pages', () => {
    expect(uniqueById([{ id: 'a' }, { id: 'b' }, { id: 'b' }, { id: 'c' }]).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('historyNeedsOlder', () => {
  const range = (startDate: string) => ({ startDate, endDate: '2026-12-01' });
  it('stays with the recent entries until the chosen days reach back past them', () => {
    expect(historyNeedsOlder({ range: null, dateBasis: 'transaction' }, '2026-08-31')).toBe(false);
    expect(historyNeedsOlder({ range: range('2026-11-01'), dateBasis: 'transaction' }, '2026-08-31')).toBe(false);
    expect(historyNeedsOlder({ range: range('2026-08-30'), dateBasis: 'transaction' }, '2026-08-31')).toBe(true);
  });
  it('loads them for any range of recorded dates, since an entry can be typed for a much older day', () => {
    expect(historyNeedsOlder({ range: range('2026-11-01'), dateBasis: 'recorded' }, '2026-08-31')).toBe(true);
  });
});

describe('partyBalanceOf', () => {
  it('takes the figure from the database\'s balances, and nothing for a name not chosen', () => {
    const balances = [{ party_id: 'v1', balance: 25915 }, { party_id: 'b1', balance: -300 }];
    expect(partyBalanceOf(balances, 'v1')).toBe(25915);
    expect(partyBalanceOf(balances, 'b1')).toBe(-300);
    expect(partyBalanceOf(balances, 'v9')).toBe(0);
    expect(partyBalanceOf(balances, null)).toBe(0);
  });
});
