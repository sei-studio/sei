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
/** `refused`: not now and not later. `later`: a limit of the day. */
export type SendOutcome = 'sent' | 'refused' | 'later';

export interface IslandCloud {
  /** The parts that are not at the revision the app knows. */
  changed(known: { book: number; growth: number }): Promise<SaveRow[]>;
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
function fail(e: PgError): never {
  if (e.code === 'P0001') throw new CloudError(/^island_[a-z_]{1,40}$/.test(e.message) ? e.message : 'refused');
  throw new CloudError(e.code && /^[A-Z0-9]{3,10}$/i.test(e.code) ? e.code : /abort|timeout/i.test(e.message) ? 'timeout' : 'network');
}

export function supabaseCloud(client: SupabaseClient, userId: string): IslandCloud {
  const signal = (): AbortSignal => AbortSignal.timeout(TIMEOUT_MS);
  return {
    async changed(known) {
      const { data, error } = await client
        .from('island_saves')
        .select(COLUMNS)
        .eq('user_id', userId)
        .or(`and(part.eq.book,rev.neq.${known.book}),and(part.eq.growth,rev.neq.${known.growth})`)
        .abortSignal(signal());
      if (error) fail(error);
      return (data ?? []) as SaveRow[];
    },
    async one(part) {
      const { data, error } = await client.from('island_saves').select(COLUMNS).eq('user_id', userId).eq('part', part).abortSignal(signal()).maybeSingle();
      if (error) fail(error);
      return data as SaveRow | null;
    },
    async put(part, v, doc, from) {
      const rows = client.from('island_saves');
      const { data, error } = await (from > 0 ? rows.update({ v, doc }).eq('user_id', userId).eq('part', part).eq('rev', from) : rows.insert({ part, v, doc }))
        .select('rev')
        .abortSignal(signal());
      if (error?.code === '23505') return null;
      if (error) fail(error);
      return (data?.[0] as { rev: number } | undefined)?.rev ?? null;
    },
    async letters() {
      const { data, error } = await client
        .from('island_letters')
        .select('id,to_user,texts,picture,gift,can_answer,min_version,starts_at,ends_at,island_letter_replies(id,body,created_at)')
        .order('starts_at', { ascending: false })
        .limit(100)
        .abortSignal(signal());
      if (error) fail(error);
      return data ?? [];
    },
    async answer(a) {
      const { error } = await client.from('island_letter_replies').insert({ id: a.id, letter_id: a.letter, body: a.body }).abortSignal(signal());
      // It arrived the last time, only the word of it did not.
      if (!error || error.code === '23505') return 'sent';
      if (error.code === '42501' || error.code === '23514' || error.code === '23503') return 'refused';
      if (error.code === 'P0001') return 'later';
      return fail(error);
    },
  };
}
