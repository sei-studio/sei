/**
 * Town (T845): mounts the drawn island and turns its clicks into the app's
 * own actions. The scene knows nothing about Sei; everything it shows comes
 * in through setPeople, everything it reports comes out as a hit.
 *
 * No scene (no WebGL, or its context is lost twice) means no island: the
 * store's `failed` flag puts the classic home back for this session.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_COMPANION_SLOTS } from '@shared/characterSchema';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { Hud } from './Hud';
import { PLAYER_ID, townPeople } from './people';
import { scenePaused, type PanelLayout } from './panelRules';
import { QuickChat } from './QuickChat';
import { createIslandScene, type Hit, type IslandScene } from './sceneFactory';
import { openBuilding, openChat } from './townActions';
import { useLive, useParty, useQuest } from './useParty';
import { useUiStore } from '../lib/stores/useUiStore';
import styles from './Island.module.css';

const NOTE_MS = 5000;

/** Day from 6 to 19, by the player's own clock. */
function timeOfDay(now = new Date()): 'day' | 'night' {
  const h = now.getHours();
  return h >= 6 && h < 19 ? 'day' : 'night';
}

/** False while the window is minimized or hidden. */
function useWindowShown(): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    // The dev harness pages have no such push.
    const off = sei.onWindowShownChanged?.((v) => setShown(v));
    const onVis = (): void => setShown(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => {
      off?.();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  return shown;
}

/** The player's name, for their own figure. */
function usePlayerName(onTown: boolean): string {
  const t = useT();
  const [name, setName] = useState('');
  // Read again each time the town is back: Settings may have changed it, or
  // another account signed in.
  useEffect(() => {
    if (!onTown) return;
    void sei
      .getConfig()
      .then((cfg) => setName((cfg.preferred_name ?? '').trim()))
      .catch(() => {});
  }, [onTown]);
  return name || t('You');
}

/** Creates the scene on a canvas of its own. Null until it is ready. */
function useScene(host: React.RefObject<HTMLDivElement | null>): IslandScene | null {
  const [scene, setScene] = useState<IslandScene | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // A fresh canvas each time: one that lost its context cannot be reused.
    const canvas = document.createElement('canvas');
    canvas.className = styles.canvas;
    el.append(canvas);
    let gone = false;
    let live: IslandScene | null = null;
    const onLost = (e: Event): void => {
      e.preventDefault();
      if (gone) return;
      if (attempt === 0) setAttempt(1);
      else useIslandStore.getState().fail('context_lost');
    };
    canvas.addEventListener('webglcontextlost', onLost);
    createIslandScene(canvas, { reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches })
      .then((s) => {
        if (gone) return s.dispose();
        live = s;
        setScene(s);
      })
      .catch((err) => {
        if (gone) return;
        console.warn('[sei] no island scene, back to classic', err);
        useIslandStore.getState().fail('scene_failed');
      });
    return () => {
      gone = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      live?.dispose();
      canvas.remove();
      setScene(null);
    };
  }, [host, attempt]);
  return scene;
}

export interface TownProps {
  /** How the open panel sits, null on the bare town. */
  layout: PanelLayout | null;
  /** Width a side panel takes from the town, 0 without one. */
  sideWidth: number;
}

export function Town({ layout, sideWidth }: TownProps): React.ReactElement {
  const t = useT();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scene = useScene(hostRef);
  const party = useParty();
  const quest = useQuest(party);
  const { activityOf, gameRunning, sharing } = useLive();
  const playerName = usePlayerName(layout === null);
  const shown = useWindowShown();
  const box = useIslandStore((s) => s.box);
  const setBox = useIslandStore((s) => s.setBox);
  const panelWho = useUiStore((s) => (s.view.kind === 'chat' ? s.view.characterId : null));
  const [note, setNote] = useState<string | null>(null);

  const paused = scenePaused({
    covered: layout === 'window' || layout === 'bare',
    windowShown: shown,
    gameRunning,
    sharing,
  });
  const asleep = gameRunning || sharing;

  // Who stands where. Sent only when it changed: the party list is rebuilt on
  // every status push.
  const people = townPeople(party, playerName, activityOf);
  const peopleKey = JSON.stringify(people);
  useEffect(() => {
    scene?.setPeople(JSON.parse(peopleKey) as ReturnType<typeof townPeople>);
  }, [scene, peopleKey]);

  useEffect(() => {
    if (!scene) return;
    const set = (): void => scene.setTime(timeOfDay());
    set();
    const timer = window.setInterval(set, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [scene]);

  // Keep whoever this is about in view: beside a side panel, or over the
  // quick-chat box.
  const quickWho = box?.kind === 'quick-chat' ? box.characterId : null;
  useEffect(() => {
    if (!scene) return;
    if (layout === 'side' && panelWho) scene.focus(panelWho, { shiftX: -sideWidth / 2 });
    else scene.focus(quickWho);
  }, [scene, layout, panelWho, sideWidth, quickWho]);

  // After people, time and focus, so the frame it stops on is the right one.
  useEffect(() => {
    scene?.setPaused(paused);
  }, [scene, paused]);

  const say = useCallback((line: string | null) => {
    if (line) setNote(line);
  }, []);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  const onHit = (hit: Hit): void => {
    const walk = (to: Parameters<IslandScene['walk']>[1]): void => {
      setBox(null);
      if (asleep) say(t('The town rests while you play or share your screen.'));
      else void scene?.walk(PLAYER_ID, to);
    };
    if (hit.kind === 'ground') return walk({ x: hit.x, y: hit.y });
    if (hit.kind === 'person') {
      if (!party.some((c) => c.id === hit.id)) return;
      // Beside an open chat a click switches that chat.
      if (layout === 'side') openChat(hit.id);
      else setBox({ kind: 'quick-chat', characterId: hit.id });
      return;
    }
    const r = openBuilding(hit.id, {
      party,
      partyFull: party.length >= MAX_COMPANION_SLOTS,
      hasQuest: quest !== null,
    });
    if (r.walk) walk(hit.id);
    say(r.note);
  };
  const hitRef = useRef(onHit);
  hitRef.current = onHit;
  useEffect(() => scene?.on('hit', (h) => hitRef.current(h)), [scene]);

  const quick = quickWho ? party.find((c) => c.id === quickWho) : undefined;
  const anchor = useCallback(() => (quickWho && scene ? scene.screenPos(quickWho) : null), [scene, quickWho]);

  return (
    <>
      <div
        ref={hostRef}
        className={styles.stage}
        data-island-paused={paused}
        // A press anywhere in the town puts the menu and pickers away; the
        // quick chat stays until the click lands on something.
        onPointerDown={() => {
          if (box && box.kind !== 'quick-chat') setBox(null);
        }}
      />
      {scene && !layout ? (
        <>
          <Hud
            party={party}
            quest={quest}
            activityOf={activityOf}
            onFace={(id) => setBox({ kind: 'quick-chat', characterId: id })}
            onTurn={(s) => scene.turn(s)}
            say={say}
          />
          {quick ? <QuickChat key={quick.id} who={quick} anchor={anchor} /> : null}
          {note ? (
            <p className={styles.toast} role="status">
              {note}
            </p>
          ) : null}
        </>
      ) : null}
      {layout === 'window' ? <div className={styles.veil} /> : null}
    </>
  );
}
