/**
 * A page small enough to read, for tests that mount real components with
 * react-dom (the repo has no jsdom). It has the tree, events with capture and
 * bubbling, focus, form values and simple selectors. No layout: a test says how
 * big things are with `sizeOf`. Test-only.
 */
import type React from 'react';

type Listener = { type: string; f: (e: MiniEvent) => void; capture: boolean; once: boolean };
type Init = Record<string, unknown>;

export class MiniEvent {
  target: MiniNode | MiniWindow | null = null;
  currentTarget: unknown = null;
  defaultPrevented = false;
  eventPhase = 0;
  timeStamp = 0;
  isTrusted = true;
  stopped = false;
  cancelBubble = false;
  halted = false;
  constructor(readonly type: string, readonly bubbles = true, readonly cancelable = true, init: Init = {}) {
    Object.assign(this, init);
  }
  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.stopped = true;
  }
  stopImmediatePropagation(): void {
    this.stopped = true;
    this.halted = true;
  }
}

class Hears {
  private listeners: Listener[] = [];
  addEventListener(type: string, f: Listener['f'] | { handleEvent: Listener['f'] } | null, o?: boolean | { capture?: boolean; once?: boolean; signal?: AbortSignal }): void {
    if (!f) return;
    const call = typeof f === 'function' ? f : f.handleEvent.bind(f);
    const capture = typeof o === 'boolean' ? o : o?.capture === true;
    if (this.listeners.some((l) => l.type === type && l.f === call && l.capture === capture)) return;
    const own: Listener = { type, f: call, capture, once: typeof o === 'object' && o.once === true };
    this.listeners.push(own);
    if (typeof o === 'object') o.signal?.addEventListener('abort', () => { this.listeners = this.listeners.filter((l) => l !== own); });
  }
  removeEventListener(type: string, f: unknown, o?: boolean | { capture?: boolean }): void {
    const capture = typeof o === 'boolean' ? o : o?.capture === true;
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.f === f && l.capture === capture));
  }
  hear(e: MiniEvent, capture: boolean | null): void {
    e.currentTarget = this;
    for (const l of [...this.listeners]) {
      if (l.type !== e.type || (capture !== null && l.capture !== capture) || e.halted) continue;
      if (l.once) this.listeners = this.listeners.filter((x) => x !== l);
      l.f.call(this, e);
    }
  }
}

export class MiniNode extends Hears {
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  constructor(readonly nodeType: number, readonly nodeName: string, public ownerDocument: MiniDocument | null) {
    super();
  }
  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null;
  }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling(): MiniNode | null { return this.beside(1); }
  get previousSibling(): MiniNode | null { return this.beside(-1); }
  private beside(n: number): MiniNode | null {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + n] ?? null;
  }
  get isConnected(): boolean {
    return this.nodeType === 9 || (this.parentNode?.isConnected ?? false);
  }
  contains(n: MiniNode | null): boolean {
    return n === this || (n?.parentNode ? this.contains(n.parentNode) : false);
  }
  appendChild<T extends MiniNode>(n: T): T { return this.insertBefore(n, null); }
  append(...all: MiniNode[]): void { all.forEach((n) => this.appendChild(n)); }
  insertBefore<T extends MiniNode>(n: T, before: MiniNode | null): T {
    n.parentNode?.removeChild(n);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
    n.parentNode = this;
    return n;
  }
  removeChild<T extends MiniNode>(n: T): T {
    const doc = this.ownerDocument;
    if (doc && n.contains(doc.active)) doc.active = null;
    this.childNodes = this.childNodes.filter((c) => c !== n);
    n.parentNode = null;
    return n;
  }
  remove(): void { this.parentNode?.removeChild(this); }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v: string) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (v) this.appendChild(this.ownerDocument!.createTextNode(v));
  }
  dispatchEvent(e: MiniEvent): boolean {
    e.target = this;
    const path: Hears[] = [];
    for (let n: MiniNode | null = this; n; n = n.parentNode) path.push(n);
    if (this.isConnected) path.push(this.ownerDocument!.defaultView);
    for (const n of [...path].reverse()) if (!e.stopped) n.hear(e, true);
    for (const n of e.bubbles ? path : [this]) if (!e.stopped) n.hear(e, false);
    return !e.defaultPrevented;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode): void => n.childNodes.forEach((c) => {
      if (c instanceof MiniElement && c.matches(selector)) out.push(c);
      walk(c);
    });
    walk(this);
    return out;
  }
  /** Of a select, for React. */
  get options(): MiniElement[] { return this.querySelectorAll('option'); }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}

class MiniText extends MiniNode {
  constructor(public nodeValue: string, doc: MiniDocument, type = 3) { super(type, type === 3 ? '#text' : '#comment', doc); }
  get data(): string { return this.nodeValue; }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : ''; }
  set textContent(v: string) { this.nodeValue = v; }
}

const PART = /^(\*|[a-z][\w-]*)|^\.([\w-]+)|^\[([\w-]+)(?:([\^*]?=)["']?([^"'\]]*)["']?)?\]/i;
function matchesOne(el: MiniElement, compound: string): boolean {
  for (let rest = compound; rest; ) {
    const m = PART.exec(rest);
    if (!m) throw new Error(`miniDom: no selector ${compound}`);
    rest = rest.slice(m[0].length);
    if (m[1] && m[1] !== '*' && el.localName !== m[1].toLowerCase()) return false;
    if (m[2] && !el.className.split(/\s+/).includes(m[2])) return false;
    if (!m[3]) continue;
    const v = el.getAttribute(m[3]);
    if (v === null) return false;
    if (m[4] === '=' && v !== m[5]) return false;
    if (m[4] === '^=' && !v.startsWith(m[5])) return false;
    if (m[4] === '*=' && !v.includes(m[5])) return false;
  }
  return true;
}

const FOCUSABLE = 'button,input,textarea,select,a[href],[tabindex]';

export class MiniElement extends MiniNode {
  readonly attributes = new Map<string, string>();
  readonly localName: string;
  readonly style: Record<string, unknown>;
  scrollTop = 0;
  scrollHeight = 0;
  [key: string]: unknown;
  constructor(tag: string, doc: MiniDocument, readonly namespaceURI = 'http://www.w3.org/1999/xhtml') {
    super(1, namespaceURI.endsWith('svg') ? tag : tag.toUpperCase(), doc);
    this.localName = tag.toLowerCase();
    const style: Record<string, unknown> = {};
    style.setProperty = (k: string, v: string) => { style[k] = v; };
    style.removeProperty = (k: string) => { delete style[k]; };
    this.style = style;
  }
  get tagName(): string { return this.nodeName; }
  get dataset(): Record<string, string> {
    const name = (k: string): string => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy({} as Record<string, string>, {
      get: (_, k) => this.getAttribute(name(String(k))) ?? undefined,
      set: (_, k, v) => { this.setAttribute(name(String(k)), String(v)); return true; },
      deleteProperty: (_, k) => { this.removeAttribute(name(String(k))); return true; },
    });
  }
  get className(): string { return this.getAttribute('class') ?? ''; }
  set className(v: string) { this.setAttribute('class', v); }
  get id(): string { return this.getAttribute('id') ?? ''; }
  getAttribute(k: string): string | null { return this.attributes.get(k.toLowerCase()) ?? null; }
  getAttributeNames(): string[] { return [...this.attributes.keys()]; }
  hasAttribute(k: string): boolean { return this.attributes.has(k.toLowerCase()); }
  setAttribute(k: string, v: unknown): void { this.attributes.set(k.toLowerCase(), String(v)); }
  setAttributeNS(_: string, k: string, v: unknown): void { this.setAttribute(k, v); }
  removeAttribute(k: string): void { this.attributes.delete(k.toLowerCase()); }
  matches(selector: string): boolean {
    return selector.split(',').some((s) => {
      const parts = s.trim().split(/\s+/);
      const tail = (el: MiniElement | null, i: number): boolean => {
        if (i < 0) return true;
        for (let e = el; e; e = e.parentElement) if (matchesOne(e, parts[i]) && tail(e.parentElement, i - 1)) return true;
        return false;
      };
      return matchesOne(this, parts[parts.length - 1]) && tail(this.parentElement, parts.length - 2);
    });
  }
  closest(selector: string): MiniElement | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  private get box(): { w: number; h: number } { return this.ownerDocument!.sizeOf(this); }
  get offsetWidth(): number { return this.box.w; }
  get offsetHeight(): number { return this.box.h; }
  get clientWidth(): number { return this.box.w; }
  get clientHeight(): number { return this.box.h; }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    const { w, h } = this.box;
    return { left: 0, top: 0, right: w, bottom: h, width: w, height: h };
  }
  scrollIntoView(): void {}
  get isContentEditable(): boolean { return this.hasAttribute('contenteditable'); }
  focus(): void {
    const doc = this.ownerDocument!;
    if (!this.isConnected || doc.active === this || !this.matches(FOCUSABLE) || this.hasAttribute('disabled') || this.closest('[inert]')) return;
    doc.active?.blur();
    doc.active = this;
    this.dispatchEvent(new MiniEvent('focus', false, false));
    this.dispatchEvent(new MiniEvent('focusin', true, false));
  }
  blur(): void {
    const doc = this.ownerDocument!;
    if (doc.active !== this) return;
    doc.active = null;
    this.dispatchEvent(new MiniEvent('blur', false, false));
    this.dispatchEvent(new MiniEvent('focusout', true, false));
  }
}

/** `value` sits on the prototype: that is where React puts its own tracking. */
class MiniField extends MiniElement {
  private text = '';
  defaultValue = '';
  checked = false;
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(): void {}
  get value(): string { return this.text; }
  set value(v: string) { this.text = String(v); }
  get type(): string { return this.getAttribute('type') ?? (this.localName === 'input' ? 'text' : this.localName); }
  set type(v: string) { this.setAttribute('type', v); }
}

export class MiniDocument extends MiniNode {
  active: MiniElement | null = null;
  readonly documentElement: MiniElement;
  readonly head: MiniElement;
  readonly body: MiniElement;
  readonly defaultView: MiniWindow;
  hidden = false;
  visibilityState = 'visible';
  /** React looks for this name to know that input events exist. */
  oninput = null;
  sizeOf: (el: MiniElement) => { w: number; h: number } = () => ({ w: 0, h: 0 });
  constructor(view: MiniWindow) {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.defaultView = view;
    this.documentElement = this.appendChild(this.createElement('html'));
    this.head = this.documentElement.appendChild(this.createElement('head'));
    this.body = this.documentElement.appendChild(this.createElement('body'));
  }
  get activeElement(): MiniElement { return this.active ?? this.body; }
  hasFocus(): boolean { return true; }
  createElement(tag: string): MiniElement {
    return ['input', 'textarea', 'select'].includes(tag) ? new MiniField(tag, this) : new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement { return new MiniElement(tag, this, ns); }
  createTextNode(t: string): MiniText { return new MiniText(t, this); }
  createComment(t: string): MiniText { return new MiniText(t, this, 8); }
}

export class MiniWindow extends Hears {
  innerWidth = 1280;
  innerHeight = 720;
  devicePixelRatio = 1;
  event: unknown = undefined;
  readonly document: MiniDocument = new MiniDocument(this);
  [key: string]: unknown;
  /** The elements that watch their size, for `resized()`. */
  readonly watched = new Set<() => void>();
  setTimeout = (f: () => void, ms?: number): unknown => setTimeout(f, ms);
  clearTimeout = (id: never): void => clearTimeout(id);
  setInterval = (f: () => void, ms?: number): unknown => setInterval(f, ms);
  clearInterval = (id: never): void => clearInterval(id);
  requestAnimationFrame = (f: (n: number) => void): unknown => setTimeout(() => f(0), 0);
  cancelAnimationFrame = (id: never): void => clearTimeout(id);
  matchMedia = (): unknown => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  getSelection = (): unknown => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0 });
  getComputedStyle = (): unknown => ({ getPropertyValue: () => '' });
  dispatchEvent(e: MiniEvent): boolean {
    e.target = this;
    this.hear(e, null);
    return !e.defaultPrevented;
  }
}

export interface Page {
  window: MiniWindow;
  document: MiniDocument;
  /** Draws a component into the page. */
  mount: (el: React.ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
  /** Runs something and lets React and promises finish. */
  act: (f?: () => void) => Promise<void>;
  /** A mouse click with everything a browser sends for it. */
  click: (el: MiniElement | null) => Promise<void>;
  /** A key pressed where the focus is. */
  key: (key: string) => Promise<MiniEvent>;
  type: (el: MiniElement | null, text: string) => Promise<void>;
  find: (selector: string) => MiniElement | null;
  /** A button by its words or its label. */
  button: (words: string) => MiniElement | null;
  /** The window or a pane got a new size. */
  resized: () => Promise<void>;
}

/**
 * Puts a fresh page in the globals. Call before importing the components, and
 * `vi.unstubAllGlobals()` after the test. `stub` is `vi.stubGlobal`.
 */
export async function openPage(stub: (name: string, v: unknown) => void, sei: Record<string, unknown>): Promise<Page> {
  const window = new MiniWindow();
  const { document } = window;
  // Any bridge call a test does not name answers with nothing.
  window.sei = new Proxy(sei, {
    get: (own, k: string) => (k in own ? own[k] : /^on[A-Z]/.test(k) ? () => () => {} : () => Promise.resolve(undefined)),
  });
  Object.assign(window, { window, HTMLIFrameElement: class {}, HTMLElement: MiniElement, Element: MiniElement, Node: MiniNode, localStorage: undefined });
  stub('window', window);
  stub('document', document);
  stub('HTMLElement', MiniElement);
  stub('Element', MiniElement);
  stub('Node', MiniNode);
  stub('HTMLInputElement', MiniField);
  stub('HTMLTextAreaElement', MiniField);
  stub('requestAnimationFrame', window.requestAnimationFrame);
  stub('cancelAnimationFrame', window.cancelAnimationFrame);
  stub('ResizeObserver', class {
    constructor(private readonly f: () => void) {}
    observe(): void { window.watched.add(this.f); }
    unobserve(): void { window.watched.delete(this.f); }
    disconnect(): void { window.watched.delete(this.f); }
  });
  stub('MutationObserver', class { observe(): void {} disconnect(): void {} });
  stub('IntersectionObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  stub('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host as unknown as Element);
  const act: Page['act'] = async (f) => {
    await React.act(async () => {
      f?.();
      // Escape waits one turn, and the bridge answers in promises.
      for (let i = 0; i < 4; i++) await new Promise((ok) => setTimeout(ok, 0));
    });
  };
  const send = (el: MiniNode, type: string, init?: Init): MiniEvent => {
    const e = new MiniEvent(type, true, true, init);
    window.event = e;
    el.dispatchEvent(e);
    window.event = undefined;
    return e;
  };
  return {
    window,
    document,
    act,
    mount: (el) => act(() => root.render(el)),
    unmount: () => act(() => root.unmount()),
    click: async (el) => {
      if (!el) throw new Error('miniDom: nothing to click');
      await act(() => {
        const mouse = { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', detail: 1 };
        send(el, 'pointerdown', mouse);
        send(el, 'mousedown', mouse);
        const to = el.closest(FOCUSABLE);
        if (to) to.focus(); else document.active?.blur();
        send(el, 'pointerup', mouse);
        send(el, 'mouseup', mouse);
      });
      // Gone by now (a press outside can close it): a browser sends no click then.
      if (el.isConnected) await act(() => send(el, 'click', { button: 0, detail: 1 }));
    },
    key: async (key) => {
      let e!: MiniEvent;
      await act(() => {
        const at = document.activeElement;
        e = send(at, 'keydown', { key, keyCode: key === 'Enter' ? 13 : 0, isComposing: false });
        if (key === 'Enter' && at.localName === 'button' && !e.defaultPrevented) send(at, 'click', { button: 0, detail: 0 });
      });
      return e;
    },
    type: async (el, text) => {
      if (!el) throw new Error('miniDom: nothing to type into');
      await act(() => {
        el.focus();
        send(el, 'beforeinput');
        // Past React's own tracking, as a real key press does.
        Object.getOwnPropertyDescriptor(MiniField.prototype, 'value')!.set!.call(el, text);
        send(el, 'input');
      });
    },
    find: (s) => document.querySelector(s),
    button: (words) => document.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === words || b.textContent.trim() === words) ?? null,
    resized: () => act(() => {
      window.dispatchEvent(new MiniEvent('resize', false, false));
      for (const f of [...window.watched]) f();
    }),
  };
}
