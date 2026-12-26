/**
 * T822: choosing My keys never leaves a player with nothing that can answer.
 * Drives the real PlaytimeScreen handlers (flatRender, no DOM) against a fake
 * main that holds the config, the one key slot and the backend.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Cfg = Record<string, unknown>;
const main = {
  cfg: {} as Cfg,
  key: null as string | null,
  /** provider -> the error token its model list answers with (null = fine). */
  refusal: null as string | null,
  saveFails: false,
  /** Every moment something could ask for a reply: who would have answered. */
  brains: [] as boolean[],
  calls: [] as string[],
  events: [] as Array<{ event: string; props: Record<string, unknown> }>,
};

/** Could a companion answer right now? The supervisor's and chat's own rule. */
function canAnswer(): boolean {
  if (main.cfg.ai_backend_kind === 'cloud-proxy') return true;
  const p = main.cfg.provider ?? 'anthropic';
  return p === 'ollama' || p === 'chatgpt' || main.key !== null;
}
const step = (name: string): void => {
  main.calls.push(name);
  main.brains.push(canAnswer());
};

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../lib/ipcClient', () => ({ sei: fakeSei }));

import { useAuthStore } from '../lib/stores/useAuthStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { MyKeysTab } from '../components/playtime/MyKeysTab';
import { ChatgptTab } from '../components/playtime/ChatgptTab';
import { SwitchBackendConfirmModal } from '../components/SwitchBackendConfirmModal';
import { flatRender, type FlatRender } from '../lib/flatRender.testutil';
import { PlaytimeScreen } from './PlaytimeScreen';

const refresh = vi.fn(async () => {
  useCreditsStore.setState({ ai_backend_kind: main.cfg.ai_backend_kind as 'local' | 'cloud-proxy' });
});

async function open(opts: { cfg: Cfg; key?: string | null; signedIn?: boolean }): Promise<FlatRender> {
  main.cfg = { ...opts.cfg };
  main.key = opts.key ?? null;
  await refresh();
  useAuthStore.setState({
    state:
      opts.signedIn === false
        ? { kind: 'local' }
        : { kind: 'signed_in', user: { id: 'u1', email: 'p@example.com', emailVerified: true, createdAt: '2026-01-01T00:00:00Z' } },
  } as never);
  // The credit wall's own-key option lands here.
  useUiStore.setState({ view: { kind: 'credits', tab: 'mykeys' } } as never);
  const page = flatRender(PlaytimeScreen);
  await page.settle();
  return page;
}

/** "Switch to my keys", and the confirm when one opens. */
async function pressSwitch(page: FlatRender): Promise<void> {
  page.find(MyKeysTab)!.onSwitch();
  await page.settle();
  const confirm = page.find(SwitchBackendConfirmModal);
  if (confirm) {
    await confirm.onConfirm();
    await page.settle();
  }
}

async function submitKey(page: FlatRender, provider: string, key: string): Promise<void> {
  await page.find(MyKeysTab)!.setup!.onSubmit(provider as never, key);
  await page.settle();
}

const tracked = (event: string): Array<Record<string, unknown>> => main.events.filter((e) => e.event === event).map((e) => e.props);

beforeEach(() => {
  Object.assign(main, { cfg: {}, key: null, refusal: null, saveFails: false, brains: [], calls: [], events: [] });
  (globalThis as unknown as { window: unknown }).window = {
    setInterval: () => 0,
    clearInterval: () => undefined,
  };
  useCreditsStore.setState({ refresh, plan: 'free' } as never);
  Object.assign(fakeSei, {
    getConfig: async () => ({ ...main.cfg }),
    saveConfig: async (next: Cfg) => {
      if (main.saveFails) throw new Error('disk');
      main.cfg = { ...next, ai_backend_kind: main.cfg.ai_backend_kind };
      step(`provider:${String(next.provider)}`);
    },
    hasApiKey: async () => main.key !== null,
    saveApiKey: async (k: string) => {
      main.key = k || null;
      step(k ? 'key:saved' : 'key:cleared');
    },
    proxyConfigure: async (kind: string) => {
      main.cfg.ai_backend_kind = kind;
      step(`backend:${kind}`);
      return { ok: true };
    },
    llmListModels: async () => ({ models: [], ...(main.refusal ? { error: main.refusal } : {}) }),
    llmTest: async () => (main.refusal ? { ok: false, error: main.refusal } : { ok: true, latencyMs: 1 }),
    voiceDeviceVoiceEnsure: vi.fn(async () => null),
    usageSummary: async () => null,
    track: (event: string, props: Record<string, unknown>) => main.events.push({ event, props }),
  });
});

describe('My keys with no key saved', () => {
  it('a signed-in Sei player who presses the switch and leaves is still on Sei', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' } });
    await pressSwitch(page);
    page.unmount();
    expect(main.cfg.ai_backend_kind).toBe('cloud-proxy');
    expect(canAnswer()).toBe(true);
    expect(fakeSei.voiceDeviceVoiceEnsure).not.toHaveBeenCalled();
    expect(tracked('own_key_setup').map((p) => p.step)).toEqual(['opened', 'left']);
    expect(tracked('playtime_backend_switch')).toEqual([]);
  });

  it('saving the key makes the switch, in one press, and nothing is left without a brain on the way', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' } });
    await pressSwitch(page);
    await submitKey(page, 'openai', 'sk-good');
    expect(main.cfg).toMatchObject({ ai_backend_kind: 'local', provider: 'openai' });
    expect(main.key).toBe('sk-good');
    expect(main.calls).toEqual(['key:saved', 'provider:openai', 'backend:local']);
    expect(main.brains).not.toContain(false);
    page.unmount();
    expect(tracked('own_key_setup').map((p) => p.step)).toEqual(['opened']);
    expect(tracked('playtime_backend_switch')).toEqual([{ from: 'sei', to: 'mykeys', result: 'ok' }]);
  });

  it('a key the provider refuses leaves them on Sei, is not kept, and the line says why', async () => {
    main.refusal = 'unauthorized';
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy', provider: 'anthropic' } });
    await pressSwitch(page);
    await submitKey(page, 'openai', 'sk-bad');
    expect(main.cfg).toMatchObject({ ai_backend_kind: 'cloud-proxy', provider: 'anthropic' });
    expect(main.key).toBeNull();
    expect(page.find(MyKeysTab)!.setup!.error).toMatch(/rejected your key/);
    expect(tracked('own_key_setup')).toContainEqual({ step: 'refused', reason: 'rejected' });
    // The next, good key still goes through.
    main.refusal = null;
    await submitKey(page, 'openai', 'sk-good');
    expect(main.cfg).toMatchObject({ ai_backend_kind: 'local', provider: 'openai' });
  });

  it('a provider that cannot be reached is not a refusal: the saved key switches, as before', async () => {
    main.refusal = 'network';
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' } });
    await pressSwitch(page);
    await submitKey(page, 'anthropic', 'sk-good');
    expect(main.cfg.ai_backend_kind).toBe('local');
    expect(main.key).toBe('sk-good');
  });

  it('a failed config save leaves them on Sei with no stray key', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy', provider: 'anthropic' } });
    await pressSwitch(page);
    main.saveFails = true;
    await submitKey(page, 'openai', 'sk-good');
    expect(main.cfg.ai_backend_kind).toBe('cloud-proxy');
    expect(main.key).toBeNull();
    expect(tracked('playtime_backend_switch').at(-1)).toMatchObject({ result: 'failed' });
  });

  it('Cancel closes the setup and changes nothing', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' } });
    await pressSwitch(page);
    page.find(MyKeysTab)!.setup!.onCancel();
    await page.settle();
    expect(page.find(MyKeysTab)!.setup).toBeNull();
    expect(main.calls).toEqual([]);
  });
});

describe('My keys from a working ChatGPT plan', () => {
  // The slot may hold a key from before the plan; it is no use to a new provider.
  for (const key of [null, 'sk-older-vendor']) {
    it(`keeps the plan answering until a key is in (${key ? 'old key in the slot' : 'empty slot'})`, async () => {
      const page = await open({ cfg: { ai_backend_kind: 'local', provider: 'chatgpt' }, key });
      await pressSwitch(page);
      expect(main.cfg.provider).toBe('chatgpt');
      expect(canAnswer()).toBe(true);
      expect(page.find(MyKeysTab)!.setup!.running).toBe('ChatGPT');
      await submitKey(page, 'anthropic', 'sk-good');
      expect(main.cfg.provider).toBe('anthropic');
      expect(main.key).toBe('sk-good');
      expect(main.brains).not.toContain(false);
      page.unmount();
      expect(tracked('own_key_setup').map((p) => p.step)).toEqual(['opened']);
    });
  }

  it('signed out too: the plan is the only thing that answers', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'local', provider: 'chatgpt' }, signedIn: false });
    await pressSwitch(page);
    expect(main.cfg.provider).toBe('chatgpt');
  });
});

describe('switches that must keep working in one go', () => {
  it('a valid saved key: confirm, switched', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy', provider: 'gemini' }, key: 'good' });
    await pressSwitch(page);
    expect(main.cfg).toMatchObject({ ai_backend_kind: 'local', provider: 'gemini' });
    expect(main.key).toBe('good');
    // One live switch for a running bot or call, and no config rewrite.
    expect(main.calls).toEqual(['backend:local']);
    expect(fakeSei.voiceDeviceVoiceEnsure).toHaveBeenCalledTimes(1);
    expect(tracked('own_key_setup')).toEqual([]);
  });

  it('a saved key the provider refuses: still on Sei, the key kept for them to change', async () => {
    main.refusal = 'http_400'; // Gemini's answer to an invalid key
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy', provider: 'gemini' }, key: 'stale' });
    await pressSwitch(page);
    expect(main.cfg.ai_backend_kind).toBe('cloud-proxy');
    expect(main.key).toBe('stale');
    expect(page.find(MyKeysTab)!.setup!.error).toMatch(/rejected your key/);
  });

  it('Ollama already picked: no key asked, no check that could block it', async () => {
    main.refusal = 'network';
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy', provider: 'ollama' } });
    await pressSwitch(page);
    expect(main.cfg).toMatchObject({ ai_backend_kind: 'local', provider: 'ollama' });
  });

  it('Ollama picked in the setup, from Sei and from the ChatGPT plan', async () => {
    for (const cfg of [{ ai_backend_kind: 'cloud-proxy' }, { ai_backend_kind: 'local', provider: 'chatgpt' }]) {
      const page = await open({ cfg });
      await pressSwitch(page);
      await submitKey(page, 'ollama', '');
      expect(main.cfg).toMatchObject({ ai_backend_kind: 'local', provider: 'ollama' });
      page.unmount();
    }
    expect(main.brains).not.toContain(false);
  });

  it('signed out with nothing else to answer: switches at once, as before', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' }, signedIn: false });
    await pressSwitch(page);
    expect(main.cfg.ai_backend_kind).toBe('local');
  });

  it('the ChatGPT tab keeps its own switch, key or no key', async () => {
    const page = await open({ cfg: { ai_backend_kind: 'cloud-proxy' } });
    useUiStore.setState({ view: { kind: 'credits', tab: 'chatgpt' } } as never);
    await page.settle();
    page.find(ChatgptTab)!.onUsePlan();
    await page.settle();
    await page.find(SwitchBackendConfirmModal)!.onConfirm();
    expect(main.calls).toEqual(['provider:chatgpt', 'backend:local']);
  });
});
