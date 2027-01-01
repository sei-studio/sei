/**
 * What an error was, read from its text without keeping any of the text
 * (270102). `summon_failed` used to send the error message and the end of the
 * bot's log; these two closed facts are what those were read for.
 */
import { ALL_ERROR_CLASSES } from '../shared/errorClasses';

export const ERRNO_CODES = [
  'EBUSY', 'EPERM', 'EACCES', 'ENOENT', 'EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR', 'EMFILE', 'ENFILE',
  'ENOSPC', 'EROFS', 'EIO', 'ENOMEM', 'EINVAL', 'ENAMETOOLONG', 'EXDEV', 'UNKNOWN',
  'EADDRINUSE', 'EADDRNOTAVAIL', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE',
  'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
] as const;

/** Classes a failed summon can end with that are not an ErrorClass of the UI. */
const OTHER_CLASSES = [
  'SUMMON_USERNAME_CONFLICT', 'ACCOUNT_SWITCHING', 'SESSION_UNAVAILABLE', 'KEYCHAIN_UNAVAILABLE', 'CLOUD_LIST_FAILED',
  'SINGLE_SESSION_INVARIANT_VIOLATED', 'SUPABASE_NO_STORAGE_ADAPTER', 'SUPABASE_CLIENT_ALREADY_CREATED', 'TOS_RECORD_FAILED',
] as const;

const REPORTABLE_CLASSES: ReadonlySet<string> = new Set([...ALL_ERROR_CLASSES, ...OTHER_CLASSES, ...ERRNO_CODES]);

/**
 * An error class for analytics. The supervisor takes a class from the start of
 * an error message when that looks like one (`LOCAL_NO_API_KEY: ...`), and a
 * message can start with a name in capitals, so only known classes pass.
 */
export function reportableErrorClass(raw: string): string {
  return REPORTABLE_CLASSES.has(raw) ? raw : 'OTHER';
}

export type ErrnoCode = (typeof ERRNO_CODES)[number];

const ERRNO_SET: ReadonlySet<string> = new Set(ERRNO_CODES);

/** The first system error code named in a text (`connect ECONNREFUSED 127.0.0.1:1`), or null. */
export function systemErrorCode(text: string): ErrnoCode | null {
  return ((text.match(/\bE[A-Z_]{3,}\b/g) ?? []).find((c) => ERRNO_SET.has(c)) as ErrnoCode | undefined) ?? null;
}

/** The bot's own last words: `[sei-bot unhandledRejection] TypeError: ...`. */
export const OWN_CRASH_RE = /^\[sei-bot [\w .-]{1,40}\] (.*)$/;
export const STACK_LINE_RE = /^\s+at\s/;

const MAX_FRAMES = 6;
const OWN_FILE_RE = /\/(src\/bot\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[cm]?js):(\d+)(?::\d+)?\)?$/;
const PACKAGE_FILE_RE =
  /\/node_modules\/((?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+)\/(?:.*\/)?([A-Za-z0-9_.-]+\.[cm]?js):(\d+)(?::\d+)?\)?$/;

/** One stack line as `src/bot/index.js:10` or `package/file.js:88`; null for any other file. */
function frame(line: string): string | null {
  const l = line.trim().replaceAll('\\', '/');
  // The last node_modules in the path, so a nested dependency is named itself.
  const at = l.lastIndexOf('/node_modules/');
  const pkg = at >= 0 ? PACKAGE_FILE_RE.exec(l.slice(at)) : null;
  if (pkg) return `${pkg[1]}/${pkg[2]}:${pkg[3]}`;
  const own = l.lastIndexOf('/src/bot/');
  const file = own >= 0 ? OWN_FILE_RE.exec(l.slice(own)) : null;
  return file ? `${file[1]}:${file[2]}` : null;
}

/**
 * Where in our code the error that ended a bot was thrown: the files and lines
 * of its stack, innermost first, or null when it printed none.
 *
 * Only files of the app itself are named (the bot's sources and its packages),
 * from the app folder down: no function name, no message, no install path, so
 * an account or world name in a path has no way in.
 */
export function crashFrames(tail: string): string | null {
  const lines = tail.split(/\r?\n/);
  // The stack under the bot's own (last) crash line, else the last one printed.
  let start = -1;
  let own = false;
  for (let i = 0; i < lines.length; i++) {
    if (OWN_CRASH_RE.test(lines[i])) {
      own = true;
      start = -1;
    } else if (STACK_LINE_RE.test(lines[i]) && !STACK_LINE_RE.test(lines[i - 1] ?? '') && !(own && start >= 0)) {
      start = i;
    }
  }
  if (start < 0) return null;
  const frames: string[] = [];
  for (let i = start; i < lines.length && STACK_LINE_RE.test(lines[i]) && frames.length < MAX_FRAMES; i++) {
    const f = frame(lines[i]);
    if (f && f.length <= 100 && f !== frames.at(-1)) frames.push(f);
  }
  // Under the 400 characters analyticsText.ts lets through for this prop.
  while (frames.join(',').length > 400) frames.pop();
  return frames.length ? frames.join(',') : null;
}
