/**
 * The last check on every string before it goes to PostHog (270102).
 *
 * The privacy page says analytics never receive world names, chats or other
 * content. Until now that rested on each caller, and two callers sent text:
 * `summon_failed` carried the end of the bot's log, where a LAN world's title
 * ("<player> - <world>") is printed on every join, and `velopack_migration`
 * carried an error message. redact() cleans what it can recognize; nobody can
 * recognize a world name, it is any text at all.
 *
 * So the rule is the other way round: a value leaves only when it looks like
 * one of our own codes (ASCII, no spaces, no slashes, not an address, a mail
 * address or a key). Anything else is replaced by 'text_removed', which keeps
 * the event and shows on the dashboard that a caller sends text.
 *
 * What this can not see: a name that is one plain ASCII word looks exactly
 * like a code. A caller must therefore pass values from a closed list, never
 * "the message when it is short".
 */

export const TEXT_REMOVED = 'text_removed';

/**
 * Props that are free text by their very name. Dropped whatever they hold,
 * so a one-word value can not slip through as a code.
 */
const TEXT_KEYS: ReadonlySet<string> = new Set([
  'error_message', 'stderr_tail', 'stdout_tail', 'message', 'msg', 'stack', 'log', 'logs', 'output_tail',
  'motd', 'lan_title', 'world', 'world_name', 'farm', 'farm_name', 'save', 'save_name', 'cluster', 'cluster_name',
  'server', 'server_name', 'server_address', 'hostname', 'address', 'ip', 'url',
  'player', 'player_name', 'username', 'user_name', 'mc_username', 'preferred_name', 'nickname', 'display_name',
  'character_name', 'companion_name', 'bot_name', 'email',
  'text', 'title', 'window_title', 'chat', 'content', 'prompt', 'reply', 'query', 'file_name', 'file_path', 'path_name',
]);

const CODE_RE = /^[A-Za-z0-9_<>=+-][A-Za-z0-9_.,:<>=+%-]*$/;
const IPV4_RE = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/;
const IPV6_RE = /^[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){3,7}$/i;
/** play.example.net, play.example.net:25565 */
const HOSTNAME_RE = /^(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?::\d{1,5})?$/;
const KEY_RE = /^(?:sk|pk|rk|gsk|xai|ghp|eyJ|AIza|Bearer)(?:[-_]|(?<=eyJ|AIza))|[A-Za-z0-9]{33,}/;

/** Props whose real values do not fit the rule, each with its own shape. */
const SHAPES: Readonly<Record<string, RegExp>> = {
  // `prismarine-item/index.js:88,src/bot/index.js:10` (crashCause.crashFrames).
  crash_frames: /^[A-Za-z0-9_@./:,-]{1,400}$/,
  // `index.js:10:22`, or `fn@node:internal/fs/utils:12:3` (crashLog.internalFrame).
  top_frame: /^(?:[A-Za-z0-9_$.<>]{1,60}@)?[A-Za-z0-9_./:-]{1,140}$/,
  // Public catalog names only, some with a slash (mcActionTelemetry.reportableModelId).
  model_id: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/,
  // `dial:0 connect:312`: steps from the closed CallStage list.
  prev_call_trail: /^[a-z_]{1,40}:\d{1,9}(?: [a-z_]{1,40}:\d{1,9})*$/,
  prev_call_pending: /^[a-z]+(?:_[a-z]+)*(?: [a-z]+(?:_[a-z]+)+)*$/,
  // Chromium's own service names, `network.mojom.NetworkService`.
  service: /^[A-Za-z0-9._-]{1,64}$/,
  // A vanilla disconnect key, `chat.disabled` (connect.js kickReasonCode).
  kick_code: /^[a-z0-9_.]{1,40}$/,
  drop_kick_code: /^[a-z0-9_.]{1,40}$/,
};

function isCode(value: string): boolean {
  return (
    value.length <= 200 &&
    CODE_RE.test(value) &&
    !IPV4_RE.test(value) &&
    !(IPV6_RE.test(value) && /[a-f]|::/i.test(value)) &&
    !HOSTNAME_RE.test(value) &&
    !KEY_RE.test(value)
  );
}

/** The value to send for `key`, or undefined to leave the prop out. */
export function analyticsString(key: string, value: string): string | undefined {
  if (TEXT_KEYS.has(key)) return undefined;
  if (value === '' || value === 'n/a') return value;
  const shape = Object.hasOwn(SHAPES, key) ? SHAPES[key] : null;
  return (shape ? shape.test(value) : isCode(value)) ? value : TEXT_REMOVED;
}
