/**
 * Why a bot process died (T915), as three closed-list analytics props:
 *
 *   crash_code   an errno (EBUSY, EPERM, EADDRINUSE, ...) or a kind
 *                (module_load, config_parse, out_of_memory, no_error_output, ...)
 *   crash_class  the error's class (TypeError, Error, ZodError, ...)
 *   crash_stage  how far she had come: the last boot phase, or 'in_world'
 *
 * Until this, the reason of a bot death was only in the redacted tails of
 * `summon_failed`, and `bot_session_ended` said 'crash' and nothing else, so
 * one code bug that ended a player's session 500 ms after every join read as
 * an unlucky machine for weeks.
 *
 * Privacy: nothing here is ever free text. Every value returned is a literal
 * from the lists below (a boot phase from BOOT_PHASE_ORDER), so a path, a name
 * or a message can not get through, whatever the error says.
 *
 * Two sources: the bot sends {kind, name, code} with its BOT_CRASH lifecycle
 * error (src/bot/crashFacts.js); a process that died before or without that
 * (an import that failed, out of memory, a native crash) is read from the exit
 * code and the end of its output.
 */
import { BOOT_PHASE_ORDER } from './diagnostics';

const ERRNO_CODES = [
  'EBUSY', 'EPERM', 'EACCES', 'ENOENT', 'EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR', 'EMFILE', 'ENFILE',
  'ENOSPC', 'EROFS', 'EIO', 'ENOMEM', 'EINVAL', 'ENAMETOOLONG', 'EXDEV', 'UNKNOWN',
  'EADDRINUSE', 'EADDRNOTAVAIL', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE',
  'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
] as const;

const KIND_CODES = [
  'module_load', //      a file or native module could not be loaded
  'config_parse', //     the config did not validate
  'persona_missing', //  the character has no expanded persona
  'json_parse', //       JSON.parse failed (a half-written or broken file)
  'out_of_memory',
  'native_crash', //     an access violation or abort, no JS error
  'code_error', //       a plain bug: TypeError, ReferenceError, RangeError
  'no_error_output', //  ended without printing an error (killed from outside?)
  'other',
] as const;

const CLASSES = [
  'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'AggregateError', 'AssertionError',
  'AbortError', 'DOMException', 'SystemError', 'ZodError', 'Error',
] as const;

export type CrashCode = (typeof ERRNO_CODES)[number] | (typeof KIND_CODES)[number];
export type CrashClass = (typeof CLASSES)[number] | 'other' | 'none';
export type CrashStage = (typeof BOOT_PHASE_ORDER)[number] | 'start' | 'in_world';

export interface CrashCause {
  crash_code: CrashCode;
  crash_class: CrashClass;
  crash_stage: CrashStage;
}

const ERRNO_SET: ReadonlySet<string> = new Set(ERRNO_CODES);
const KIND_SET: ReadonlySet<string> = new Set(KIND_CODES);
const CLASS_SET: ReadonlySet<string> = new Set(CLASSES);
const MODULE_CODES: ReadonlySet<string> = new Set([
  'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED', 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_PACKAGE_IMPORT_NOT_DEFINED', 'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_REQUIRE_ESM', 'ERR_UNKNOWN_FILE_EXTENSION',
]);
const OOM_RE = /heap out of memory|ERR_WORKER_OUT_OF_MEMORY|Array buffer allocation failed|Allocation failed/i;
const JSON_RE = /\bin JSON\b|JSON input|is not valid JSON|JSON\.parse/i;

/** The bot's own last words: `[sei-bot unhandledRejection] TypeError: ...`. */
const OWN_CRASH_RE = /^\[sei-bot [\w .-]{1,40}\] (.*)$/;
/** Node's print of an error nobody caught: `TypeError [CODE]: message`. */
const FATAL_RE = /^(?:Uncaught )?(?:[A-Za-z]{0,40}Error|DOMException)(?: \[[A-Z0-9_]+\])?(?::|$)/;
const STACK_LINE_RE = /^\s+at\s/;

/**
 * The one line of a dead bot's output that names the error, or null. Only the
 * bot's own crash line, or an error line with a stack right under it: the log
 * also mentions errors that were handled.
 */
export function crashHeadline(tail: string): string | null {
  const lines = tail.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const own = OWN_CRASH_RE.exec(lines[i]);
    if (own) return own[1];
  }
  for (let i = lines.length - 1; i > 0; i--) {
    if (!STACK_LINE_RE.test(lines[i]) || STACK_LINE_RE.test(lines[i - 1])) continue;
    if (FATAL_RE.test(lines[i - 1])) return lines[i - 1];
  }
  return null;
}

/** The output without stack frames, whose names (`Timeout.run`) are not evidence. */
export function withoutStackFrames(tail: string): string {
  return tail.split(/\r?\n/).filter((l) => !STACK_LINE_RE.test(l)).join('\n');
}

/** An exit code that means the process crashed below JS. */
function isNativeCrash(code: number | null | undefined, platform: NodeJS.Platform): boolean {
  if (typeof code !== 'number') return false;
  const u = code >>> 0;
  // NTSTATUS errors (0xC0000005, ...) and crashpad's own codes (0xFFFF700x).
  if (platform === 'win32') return (u >= 0xc0000000 && u < 0xd0000000) || (u >= 0xffff7000 && u <= 0xffff700f);
  return code === 4 || code === 6 || code === 8 || code === 11;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function crashStage(marks: Record<string, number> | undefined, live: boolean): CrashStage {
  if (live) return 'in_world';
  for (let i = BOOT_PHASE_ORDER.length - 1; i >= 0; i--) {
    if (marks && Object.hasOwn(marks, BOOT_PHASE_ORDER[i])) return BOOT_PHASE_ORDER[i];
  }
  return 'start';
}

export function crashCause(src: {
  /** What the bot said about its error ({kind, name, code}); validated here. */
  facts?: unknown;
  /** Everything it printed last (stderr, or stdout when that is empty). */
  tail?: string;
  exitCode?: number | null;
  marks?: Record<string, number>;
  live?: boolean;
  platform?: NodeJS.Platform;
}): CrashCause {
  const stage = crashStage(src.marks, src.live === true);
  const facts = src.facts && typeof src.facts === 'object' ? (src.facts as Record<string, unknown>) : null;
  const tail = src.tail ?? '';
  const headline = crashHeadline(tail) ?? '';

  let name = str(facts?.name);
  let code = str(facts?.code);
  const kind = str(facts?.kind);
  if (!facts && headline) {
    name = /^(?:Uncaught )?([A-Za-z]+)/.exec(headline)?.[1] ?? '';
    code = /^(?:Uncaught )?[A-Za-z]+ \[([A-Z0-9_]+)\]/.exec(headline)?.[1] ?? '';
    // System errors: "EBUSY: resource busy...", "connect ECONNREFUSED 127.0.0.1".
    if (!code) code = (headline.match(/\bE[A-Z_]{3,}\b/g) ?? []).find((c) => ERRNO_SET.has(c)) ?? '';
  }
  const sawError = facts !== null || headline !== '';

  const crash_class: CrashClass = !sawError ? 'none' : CLASS_SET.has(name) ? (name as CrashClass) : 'other';
  const pick = (): CrashCode => {
    if (code === 'ERR_WORKER_OUT_OF_MEMORY' || kind === 'out_of_memory' || (!facts && OOM_RE.test(tail))) return 'out_of_memory';
    if (ERRNO_SET.has(code)) return code as CrashCode;
    if (MODULE_CODES.has(code)) return 'module_load';
    if (KIND_SET.has(kind)) return kind as CrashCode;
    if (!sawError) return isNativeCrash(src.exitCode, src.platform ?? process.platform) ? 'native_crash' : 'no_error_output';
    if (/^Cannot find (?:module|package) /.test(headline.replace(/^[^:]*: /, ''))) return 'module_load';
    if (name === 'SyntaxError') return JSON_RE.test(headline) ? 'json_parse' : 'module_load';
    if (name === 'ZodError') return 'config_parse';
    if (name === 'TypeError' || name === 'ReferenceError' || name === 'RangeError') return 'code_error';
    return 'other';
  };
  return { crash_code: pick(), crash_class, crash_stage: stage };
}
