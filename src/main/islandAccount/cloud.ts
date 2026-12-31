/**
 * The account's side of the island (T845): three tables read and written straight through PostgREST with the player's own session. The
 * database decides who may do what (row level security); nothing here is trusted by it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type Part = 'book' | 'growth' | 'picture';
export interface SaveRow {
  part: Part;
  v: number;
  rev: number;
  doc: unknown;
}
/** What the account has of a part, without the part. */
export type Head = Pick<SaveRow, 'part' | 'rev'>;
/** `closed`: the letter takes none. `refused`: this text is not taken, not now and not later. `later`: a limit of the day. */
export type SendOutcome = 'sent' | 'closed' | 'refused' | 'later';

export interface IslandCloud {
  /** Which parts there are, and at which revision. */
  heads(): Promise<Head[]>;
  one(part: Part): Promise<SaveRow | null>;
  /** Null: somebody else wrote it since `from` (0: there was none), nothing was written. */
  put(part: Part, v: number, doc: unknown, from: number): Promise<number | null>;
  /** With the answers in them. */
  letters(): Promise<unknown[]>;
  answer(a: { id: string; letter: string; body: string }): Promise<SendOutcome>;
}

const TIMEOUT_MS = 15_000;
const COLUMNS = 'part,v,rev,doc';

interface PgError {
  code?: string;
  message: string;
}
/** `error_class` for the numbers: a code, never what a server said. */
export class CloudError extends Error {
  constructor(readonly error_class: string) {
    super(error_class);
  }
}
function fail(e: PgError, status: number): never {
  if (e.code === 'P0001') throw new CloudError(/^island_[a-z_]{1,40}$/.test(e.message) ? e.message : 'refused');
  if (e.code && /^[A-Z0-9]{3,10}$/i.test(e.code)) throw new CloudError(e.code);
  // Something on the way answered, not the database.
  if (status >= 400) throw new CloudError(`http_${status}`);
  throw new CloudError(/abort|timeout/i.test(e.message) ? 'timeout' : 'network');
}
/** Nothing will get through now, whatever it is: no connection, no session, no tables, or a server in trouble. */
export const isDown = (error_class: string): boolean => /^(network|timeout|no_session|http_(401|429|5\d\d)|PGRST(00\d|205|3\d\d)|42P01|(08|53|57).{3})$/.test(error_class);

export function supabaseCloud(client: SupabaseClient, userId: string): IslandCloud {
  const signal = (): AbortSignal => AbortSignal.timeout(TIMEOUT_MS);
  return {
    async heads() {
      const { data, error, status } = await client.from('island_saves').select('part,rev').eq('user_id', userId).abortSignal(signal());
      if (error) fail(error, status);
      return (data ?? []) as Head[];
    },
    async one(part) {
      const { data, error, status } = await client.from('island_saves').select(COLUMNS).eq('user_id', userId).eq('part', part).abortSignal(signal()).maybeSingle();
      if (error) fail(error, status);
      return data as SaveRow | null;
    },
    async put(part, v, doc, from) {
      const rows = client.from('island_saves');
      const { data, error, status } = await (from > 0 ? rows.update({ v, doc }).eq('user_id', userId).eq('part', part).eq('rev', from) : rows.insert({ part, v, doc }))
        .select('rev')
        .abortSignal(signal());
      if (error?.code === '23505') return null;
      if (error) fail(error, status);
      return (data?.[0] as { rev: number } | undefined)?.rev ?? null;
    },
    async letters() {
      const { data, error, status } = await client
        .from('island_letters')
        .select('id,to_user,texts,picture,gift,can_answer,min_version,starts_at,ends_at,island_letter_replies(id,body,created_at)')
        .order('starts_at', { ascending: false })
        .limit(100)
        .abortSignal(signal());
      if (error) fail(error, status);
      return data ?? [];
    },
    async answer(a) {
      const { error, status } = await client.from('island_letter_replies').insert({ id: a.id, letter_id: a.letter, body: a.body }).abortSignal(signal());
      // It arrived the last time, only the word of it did not.
      if (!error || error.code === '23505') return 'sent';
      if (error.code === '42501' || error.code === '23503') return 'closed';
      // The text itself: a rule of the table, or signs that no database takes.
      if (/^2[23]/.test(error.code) || error.code === 'PGRST102') return 'refused';
      if (error.code === 'P0001') return error.message === 'island_reply_full' ? 'refused' : 'later';
      return fail(error, status);
    },
  };
}
