/**
 * A web page where the provider's answer should be (T823): a firewall, a
 * Wi-Fi login page. It can come with a 200, so without a check an adapter
 * reads it as an empty reply and nothing is said at all.
 */

/** From our adapters' and the SDK's "<status>: <body>", or JSON.parse stopping at the page's first '<'. */
export function isWebPageAnswer(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return /\b(?:200|401|403)\b:? \s*<(?:!doctype|html|head|body)\b/i.test(msg) || /Unexpected token '?</.test(msg);
}

/** What JSON.parse would have thrown, for the paths that do not parse the whole body. */
export function webPageError(): SyntaxError {
  return new SyntaxError("Unexpected token '<', a web page came back, not valid JSON");
}
