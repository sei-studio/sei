/**
 * Town (T845): mounts the drawn island and turns its clicks into the app's
 * own actions. The scene knows nothing about Sei; everything it shows comes
 * in through setPeople, everything it reports comes out as a hit.
 *
 * No scene (no WebGL, or its context is lost twice in a short time) means no
 * island: `onGone` tells the panel host, which puts the classic home back.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MAX_COMPANION_SLOTS } from '@shared/characterSchema';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { seasonAt } from '../lib/islandSeason';
import { useIslandStore, type FallbackReason } from '../lib/stores/useIslandStore';
import type { Anchor, Drawn } from './follow';
import { readLook } from './figure/look';
import { useGrowth } from './growth/useGrowth';
import { Hud } from './Hud';
import { CallPanel } from './hud/CallPanel';
import { Card } from './hud/Card';
import { Letters } from './hud/Letters';
import { LevelUp, useLevelUp } from './hud/LevelUp';
import { GUIDE, Tour, useTour } from './hud/Tour';
import { useKeepAccount } from './hud/useIslandAccount';
import { useNewcomers } from './hud/useNewcomers';
import { forgetControl, useFocusReturn } from './keys';
import { useLooks } from './looks/useLooks';
import { PLAYER_ID, townPeople } from './people';
import { scenePaused, type PanelLayout } from './panelRules';
import { QuickChat } from './QuickChat';
import { useKeepQuests, useQuestMoment } from './quests/news';
import { QuestMoment } from './quests/QuestMoment';
import { createIslandScene, type BuildingId, type BuildingRect, type Hit, type IslandScene } from './sceneFactory';
import { PlaceBox } from './TownBoxes';
import { TownIcons } from './TownIcons';
import { TownPlaces } from './TownPlaces';
import { openBuilding, openChat, toggleCard } from './townActions';
import { useArrowKeys } from './useArrowKeys';
import { useCloudOnly } from './useCloudOnly';
import { useIdleCamera } from './useIdleCamera';
import { useLive, useParty } from './useParty';
import { useTown } from './useTown';
import { useUiStore } from '../lib/stores/useUiStore';
import idleStyles from './Idle.module.css';
import styles from './Island.module.css';

const NOTE_MS = 5000;
/** The newest notes that wait for a player who is away. */
const WAITING = 3;
/** Space between a side panel and the edge of the window (--edge). */
const PANEL_EDGE = 24;
/** How long the resting town still draws after something changed in it. */
const SETTLE_MS = 1500;
/** A town that ran this long is well: a graphics context lost after it is a new event, not the second one. */
export const GOOD_RUN_MS = 5 * 60_000;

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
  const look = useIslandStore((s) => s.look);
  const named = useIslandStore((s) => s.named);
  // Read again each time the town is back: Settings may have changed it, or
  // another account signed in. Your look saves both together.
  useEffect(() => {
    if (!onTown) return;
    void sei
      .getConfig()
      .then((cfg) => setName((cfg.preferred_name ?? '').trim()))
      .catch(() => {});
  }, [onTown, look, named]);
  return name || t('You');
}

/** Creates the scene on a canvas of its own. Null until it is ready. */
function useScene(host: React.RefObject<HTMLDivElement | null>, onGone: (reason: FallbackReason) => void): IslandScene | null {
  const [scene, setScene] = useState<IslandScene | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lostBefore = useRef(false);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // A fresh canvas each time: one that lost its context cannot be reused.
    const canvas = document.createElement('canvas');
    canvas.className = styles.canvas;
    el.append(canvas);
    let gone = false;
    let live: IslandScene | null = null;
    let since = Infinity;
    const onLost = (e: Event): void => {
      e.preventDefault();
      if (gone) return;
      gone = true;
      if (lostBefore.current && performance.now() - since < GOOD_RUN_MS) return onGone('context_lost');
      lostBefore.current = true;
      setAttempt((n) => n + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onStill = (): void => live?.setReducedMotion(still.matches);
    still.addEventListener?.('change', onStill);
    createIslandScene(canvas, { reducedMotion: still.matches, winter: seasonAt(useIslandStore.getState().season) === 'winter' })
      .then((s) => {
        if (gone) return s.dispose();
        live = s;
        s.setTime(timeOfDay()); // before the first picture, so that it is the right one
        void s.firstPicture().then(() => canvas.setAttribute('data-seen', ''));
        onStill(); // it may have changed while this one loaded
        since = performance.now();
        // For scripts/island-shots.mjs: where things are, and how many pictures were drawn.
        Object.assign(el, { islandScene: s });
        setScene(s);
      })
      .catch((err) => {
        if (gone) return;
        console.warn('[sei] no island scene, back to classic', err);
        onGone('scene_failed');
      });
    return () => {
      gone = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      still.removeEventListener?.('change', onStill);
      live?.dispose();
      canvas.remove();
      setScene(null);
    };
  }, [host, attempt, onGone]);
  return scene;
}

export interface TownProps {
  /** How the open panel sits, null on the bare town. */
  layout: PanelLayout | null;
  /** Width a side panel takes from the town, 0 without one. */
  sideWidth: number;
  /** The town cannot go on. Must stay the same function. */
  onGone: (reason: FallbackReason) => void;
}

export function Town({ layout, sideWidth, onGone }: TownProps): React.ReactElement {
  const t = useT();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scene = useScene(hostRef, onGone);
  const party = useParty();
  const { activityOf, gameRunning, sharing } = useLive();
  const playerName = usePlayerName(layout === null);
  const shown = useWindowShown();
  const box = useIslandStore((s) => s.box);
  const setBox = useIslandStore((s) => s.setBox);
  const labels = useIslandStore((s) => s.labels);
  const setLabels = useIslandStore((s) => s.setLabels);
  const panelWho = useUiStore((s) => (s.view.kind === 'chat' ? s.view.characterId : null));
  const [notes, setNotes] = useState<readonly string[]>([]);
  const note = notes[0] ?? null;
  const cloud = useCloudOnly(layout === null && shown, party.length);
  const partyFull = party.length + cloud.length >= MAX_COMPANION_SLOTS;
  useFocusReturn(scene !== null && layout === null && box === null);

  useKeepAccount(layout === null && shown);
  useEffect(() => {
    if (layout) setLabels(false);
  }, [layout, setLabels]);

  const covered = layout === 'window' || layout === 'bare';
  const season = useIslandStore((s) => s.season);
  const paused = scenePaused({
    covered,
    windowShown: shown,
    gameRunning,
    sharing,
  });
  const asleep = gameRunning || sharing;

  // Who stands where. Sent only when it changed: the party list is rebuilt on
  // every status push.
  const companions = useLooks(party, layout === null || layout === 'side');
  const saved = useIslandStore((s) => s.look);
  const you = useMemo(() => readLook(saved), [saved]);
  const doing = party.map((c) => `${c.id} ${c.name} ${activityOf(c.id) ?? ''}`).sort().join('\n');
  const { snapshot, ready, gestures, place: placePeople, leaving } = useTown(scene, paused ? 'covered' : 'open', `${playerName}\n${doing}`);
  const modal = useUiStore((s) => s.modal !== null);
  /** The player looks at the bare town, and nothing lies over it. */
  const free = scene !== null && ready && layout === null && box === null && !modal && !labels && shown && !asleep;
  const step = useTour(free);
  const touring = step !== null;
  const newcomers = useNewcomers(party, free && !touring);
  const quiet = free && !touring && newcomers.waiting.size === 0;
  useKeepQuests(ready, doing);
  const moment = useQuestMoment(quiet);
  const levelUp = useLevelUp(party, quiet && moment === null);
  const people = townPeople(party, playerName, activityOf, { you, companions }, snapshot).map((p) => {
    if (step && p.id === GUIDE && !activityOf(p.id)) return { id: p.id, name: p.name, figure: p.figure, at: step.at };
    return newcomers.waiting.has(p.id) ? { id: p.id, name: p.name, figure: p.figure, at: 'terminal' as const } : p;
  });
  const peopleKey = JSON.stringify(people);
  // A new order to the same place is still a new walk.
  const walks = JSON.stringify(Object.values(snapshot?.figures ?? {}).map((f) => f.walk));
  useEffect(() => {
    if (!scene || !ready) return;
    // Resting: whoever moves is simply there, a walk would stop half way.
    if (asleep) scene.setPaused(true);
    placePeople(JSON.parse(peopleKey) as ReturnType<typeof townPeople>);
  }, [scene, ready, peopleKey, walks, asleep, placePeople]);

  useEffect(() => {
    if (!scene) return;
    const set = (): void => {
      scene.setTime(timeOfDay());
      void scene.setWinter(seasonAt(season) === 'winter');
    };
    set();
    const timer = window.setInterval(set, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [scene, season]);

  // The player goes along with her.
  const tourAt = step?.at ?? null;
  useEffect(() => {
    if (free && tourAt) void scene?.walk(PLAYER_ID, tourAt);
  }, [scene, free, tourAt]);

  const idle = useIdleCamera(scene, layout !== null || box !== null || labels || !shown || asleep || touring || levelUp !== null || moment !== null);
  const idleRef = useRef(idle);
  idleRef.current = idle;

  // Keep whoever this is about in view: beside a side panel, or over the
  // quick-chat box.
  const quickWho = box?.kind === 'quick-chat' ? box.characterId : null;
  const inView = quickWho ?? (step?.wide ? null : tourAt) ?? newcomers.watch;
  useEffect(() => {
    if (!scene) return;
    if (layout === 'side' && panelWho) scene.focus(panelWho, { shiftX: -(sideWidth + PANEL_EDGE) / 2 });
    else scene.focus(inView);
  }, [scene, layout, panelWho, sideWidth, inView]);

  // After people, time and focus, so the frame it stops on is the right one.
  const inSight = paused && shown && !covered;
  useEffect(() => {
    if (!scene) return;
    scene.setPaused(paused && !inSight);
    if (!inSight) return;
    // Next to a game or a share the town is a still picture. It has to be the
    // right one, so it draws for a moment after each change, and after a panel
    // beside it opens or goes: the island moves over for that.
    // A slow machine may need longer than that for the first picture.
    let settled = false;
    let seen = false;
    const rest = (): void => {
      if (settled && seen) scene.setPaused(true);
    };
    const off = scene.on('drawn', () => {
      seen = true;
      rest();
    });
    const timer = window.setTimeout(() => {
      settled = true;
      rest();
    }, SETTLE_MS);
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [scene, paused, inSight, peopleKey, layout, panelWho, sideWidth, inView]);

  const say = useCallback((line: string | null) => {
    if (!line) return;
    // Behind the idle camera nobody reads them: they wait, and come one after the other.
    setNotes((had) => (idleRef.current ? [...had.filter((n) => n !== line), line].slice(-WAITING) : [line, ...had.slice(1)]));
  }, []);
  useEffect(() => {
    if (!note || idle) return;
    const timer = window.setTimeout(() => setNotes((had) => had.slice(1)), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note, idle]);

  useGrowth({ scene, ready, party, looks: companions, doing, shown, bare: layout === null && !touring, say });

  const resting = (): boolean => {
    if (asleep) say(t('The town rests while you play or share your screen.'));
    return asleep;
  };

  // `shown`: a hidden window still counts as visible to the page here, since background throttling is off.
  useArrowKeys(scene !== null && layout === null && shown, (right, down) => {
    if (resting()) return false;
    setBox(null);
    scene?.stride(PLAYER_ID, right, down);
    leaving();
    return true;
  });

  const onHit = (hit: Hit): void => {
    if (hit.kind === 'ground') {
      setBox(null);
      if (resting()) return;
      void scene?.walk(PLAYER_ID, scene.placeAt(hit) === 'campfire' ? 'campfire' : { x: hit.x, y: hit.y });
      leaving();
      return;
    }
    if (hit.kind === 'person') {
      if (hit.id === PLAYER_ID) return toggleCard();
      if (!party.some((c) => c.id === hit.id)) return;
      // Beside an open chat a click switches that chat.
      if (layout === 'side') openChat(hit.id);
      else setBox({ kind: 'quick-chat', characterId: hit.id });
      return;
    }
    say(openBuilding(hit.id, { party, partyFull }));
  };
  const hitRef = useRef(onHit);
  hitRef.current = onHit;
  useEffect(() => scene?.on('hit', (h) => hitRef.current(h)), [scene]);

  // Removed on another device or from her page: her box has nobody left, and the corner buttons wait behind it.
  const quickGone = quickWho !== null && !party.some((c) => c.id === quickWho);
  useEffect(() => {
    if (quickGone) setBox(null);
  }, [quickGone, setBox]);

  const quick = quickWho ? party.find((c) => c.id === quickWho) : undefined;
  // The building a small box belongs to.
  const placeBox = box?.kind === 'workshop' || box?.kind === 'your-house' || box?.kind === 'empty-house' ? box : null;
  const place = box?.kind === 'workshop' ? box.kind : box?.kind === 'your-house' ? 'yourHouse' : box?.kind === 'empty-house' ? box.at : null;
  const at: BuildingId | string | null = quickWho ?? place;
  const anchor = useCallback<Anchor>((spot) => (at && scene ? scene.screenPos(at, spot) : null), [scene, at]);
  const roofs = useCallback((): readonly BuildingRect[] => scene?.buildingRects() ?? [], [scene]);
  const drawn = useCallback<Drawn>((f) => scene?.on('drawn', f) ?? (() => {}), [scene]);

  return (
    <>
      <div
        ref={hostRef}
        className={idle ? `${styles.stage} ${idleStyles.idle}` : `${styles.stage} ${idleStyles.stage}`}
        data-island-paused={paused}
        data-sky={`${seasonAt(season)}-${timeOfDay()}`}
        // A press anywhere in the town puts a building's box away; the
        // quick chat stays until the click lands on something.
        onPointerDown={() => {
          forgetControl();
          if (box && box.kind !== 'quick-chat') setBox(null);
          if (labels) setLabels(false);
        }}
      />
      {scene && !layout ? (
        <>
          {/* Before the controls: a heart over a head must not lie on an open box. */}
          <TownIcons town={snapshot} gestures={gestures} scene={scene} drawn={drawn} except={quickWho} />
          <Hud
            party={party}
            playerName={playerName}
            onView={() => {
              if (!resting()) scene.setView(scene.view() === 'flat' ? 'diagonal' : 'flat');
            }}
            say={say}
          />
          <TownPlaces party={party} scene={scene} drawn={drawn} except={at} fresh={newcomers.fresh} onPerson={(id) => setBox({ kind: 'quick-chat', characterId: id })} onBuilding={(id) => onHit({ kind: 'building', id })} />
          {step && free ? <Tour step={step} party={party} partyFull={partyFull} scene={scene} drawn={drawn} /> : null}
          {moment ? <QuestMoment now={moment.now} party={party} onClose={moment.close} /> : null}
          {levelUp && free && !moment ? <LevelUp who={levelUp.who} level={levelUp.level} onClose={levelUp.close} /> : null}
          {quick ? (
            <QuickChat
              key={quick.id}
              who={quick}
              anchor={anchor}
              drawn={drawn}
            />
          ) : null}
          {box?.kind === 'call' ? <CallPanel party={party} characterId={box.characterId} looks={companions} /> : null}
          {box?.kind === 'card' ? <Card name={playerName} party={party} /> : null}
          {box?.kind === 'letters' ? <Letters /> : null}
          {placeBox && place ? (
            <PlaceBox key={place} box={placeBox} party={party} partyFull={partyFull} anchor={anchor} drawn={drawn} roofs={roofs} />
          ) : null}
          {note && !idle ? (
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
