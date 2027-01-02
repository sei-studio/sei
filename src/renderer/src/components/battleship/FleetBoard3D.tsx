/**
 * FleetBoard3D — the interactive Fleet Battle viewport over
 * three/FleetScene.ts (two sea trays on the chess table).
 *
 * Pure view over the snapshot main pushes (useBattleshipStore), plus the
 * renderer-local fleet draft while the player sets up:
 *   - setup ('preparing', player fleet not in yet): drag a ship from the
 *     harbor onto your waters, drag a placed ship to move it, click it to
 *     rotate, drag it off the board to send it back. Click-then-click works
 *     too (pick up in the harbor, click a cell), right click rotates the held
 *     ship. Rotate / Random / Start battle sit top-right.
 *   - waiting ('preparing', playerFleetPlaced): the character places its own
 *     fleet with a tool call; both trays show and the turn line reads
 *     "{name} is placing ships…" until aiFleet is ready and main opens the
 *     battle.
 *   - battle: aim with the pointer at the companion's waters and click to
 *     fire. With more than one shot a turn (game.shotsPerTurn) a click picks a
 *     square, a second click on it takes it back, and the Fire button fires
 *     once every shot has its square. The turn line, the shot callouts ("Hit", "{name} sank your
 *     cruiser"; a turn of several shots is one line that names every square)
 *     and the companion's roaming aim while it thinks. Shots are attributed
 *     by history[].by.
 *   - aiTurnFailed (placement or shot): "{name} couldn't move" with a
 *     borderless Try again in the turn line.
 *
 * Keyboard (the viewport is focusable):
 *   setup:  1-5 pick a ship, arrows move it, R rotates, Enter places it (or
 *           picks up the ship under the cursor), Esc puts it back.
 *   battle: arrows aim, Enter or Space fires. With more than one shot a turn
 *           both pick a square or take it back, and Enter fires once all are
 *           picked.
 *
 * With `game` null it renders the empty trays only (launch backdrop).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../lib/i18n';
import { Button } from '../Button';
import {
  BATTLESHIP_COLS,
  BATTLESHIP_ROWS,
  BATTLESHIP_SHIP_NAMES,
  placementFits,
  randomFleetPlacement,
  type BATTLESHIPCell,
  type BATTLESHIPGameState,
  type BATTLESHIPPlacement,
  type BATTLESHIPShipName,
  type BATTLESHIPShotRecord,
} from '@shared/battleshipIpc';
import { FleetScene, type FleetView } from './three/FleetScene';
import {
  canFireAt,
  clampedPlacementAt,
  coordName,
  enemyShips,
  lastTurnBy,
  placementCellsOf,
  placementOfShip,
  rotated,
  segmentOf,
  shipAt,
  without,
  type GridPos,
} from './fleetUtil';
import { watchWebglContext } from '../tabletop/SceneGuard';
import { playTableSound } from '../tabletop/tableSounds';
import { useEndSound } from '../tabletop/useEndSound';
import { TurnFailedRow } from '../tabletop/TurnFailedRow';
import hud from '../tabletop/TabletopHud.module.css';
import { useWindowWatched } from '../tabletop/useWindowWatched';

export interface FleetBoard3DProps {
  game: BATTLESHIPGameState | null;
  companionName: string;
  /** Fire the whole turn at the companion's waters; resolves with main's verdict. */
  onFire?: (cells: GridPos[]) => Promise<boolean> | void;
  /** Confirm the fleet and start the battle; resolves false on failure. */
  onPlaceFleet?: (ships: BATTLESHIPPlacement[]) => Promise<boolean>;
  /** Run the character's failed turn (placement or shot) again. */
  onRetry?: () => void;
  /** The WebGL context was lost (true) or came back (false). */
  onSceneLost?: (lost: boolean) => void;
}

interface Held {
  name: BATTLESHIPShipName;
  horizontal: boolean;
  grab: number;
  /** Where it was on the board before it was picked up (null = harbor). */
  origin: BATTLESHIPPlacement | null;
  /** Click-to-pick: the ship stays held after the pointer goes up. */
  sticky: boolean;
}

interface Callout {
  id: number;
  text: string;
  tone: 'hit' | 'miss' | 'sunk';
}

/** A turn of several shots, as far as it has landed: one entry per shot, none pushes another out. */
interface TurnShots {
  id: string;
  /** Whose shots, for when the turn line has moved on. */
  label: string;
  shots: Array<{ coord: string; text: string; tone: Callout['tone'] }>;
  done: boolean;
}

/** From the near rope down to the middle of the name in the row under the boards. */
const FOOT_HALF_PX = 15;

/** How wide that row may get under a board that is narrower: a longer name is cut, so the Fire button stays by the board. */
const FOOT_MAX_PX = 280;

/** How long a whole turn stays readable after its last shot. */
const TURN_SHOTS_MS = 3600;

const toneOf = (rec: BATTLESHIPShotRecord): Callout['tone'] => (rec.sunkShip ? 'sunk' : rec.hit ? 'hit' : 'miss');
const toneClass = (tone: Callout['tone']): string => (tone === 'hit' ? hud.calloutHit : tone === 'sunk' ? hud.calloutSunk : '');

/** Seconds until a new peg reaches the board (FleetScene's splash). */
const PEG_LANDS_S = 0.26;

const EMPTY_CELLS: BATTLESHIPCell[][] = Array.from({ length: BATTLESHIP_ROWS }, () =>
  Array<BATTLESHIPCell>(BATTLESHIP_COLS).fill('empty'),
);

const clampPos = (p: GridPos): GridPos => ({
  row: Math.min(BATTLESHIP_ROWS - 1, Math.max(0, p.row)),
  col: Math.min(BATTLESHIP_COLS - 1, Math.max(0, p.col)),
});

const samePos = (a: GridPos | null, b: GridPos | null): boolean =>
  a === b || (!!a && !!b && a.row === b.row && a.col === b.col);

export function FleetBoard3D({
  game,
  companionName,
  onFire,
  onPlaceFleet,
  onRetry,
  onSceneLost,
}: FleetBoard3DProps): React.ReactElement {
  const t = useT();
  const watched = useWindowWatched();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scene, setScene] = useState<FleetScene | null>(null);
  const [anchors, setAnchors] = useState<ReturnType<FleetScene['anchors']> | null>(null);

  /** The player is still drawing their fleet (setup UI on). */
  const placing = game?.status === 'preparing' && !game.playerFleetPlaced;
  /** The player's fleet is in; the character is still placing its own. */
  const waiting = game?.status === 'preparing' && game.playerFleetPlaced;
  const active = game?.status === 'active';
  const aiFailed = !!game && game.status !== 'ended' && !!game.aiTurnFailed;

  // ── Setup draft ───────────────────────────────────────────────────────────
  const [draft, setDraft] = useState<BATTLESHIPPlacement[]>([]);
  const [held, setHeld] = useState<Held | null>(null);
  const [cursor, setCursor] = useState<GridPos | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [setupErr, setSetupErr] = useState(false);
  const [selected, setSelected] = useState<BATTLESHIPShipName | null>(null);
  const drag = useRef<{ pointerId: number; start: GridPos | null; moved: boolean } | null>(null);

  const gameId = game?.gameId ?? null;
  const status = game?.status ?? null;
  useEffect(() => {
    setDraft([]);
    setHeld(null);
    setCursor(null);
    setSelected(null);
    setBusy(false);
    setSetupErr(false);
    drag.current = null;
  }, [gameId, status, game?.playerFleetPlaced]);

  const heldPlacement = useMemo(() => {
    if (!held || !cursor) return null;
    return clampedPlacementAt(held.name, cursor, held.horizontal, held.grab);
  }, [held, cursor]);
  const heldValid = useMemo(
    () => !!heldPlacement && placementFits(heldPlacement, placementCellsOf(draft)),
    [heldPlacement, draft],
  );
  const placedNames = useMemo(() => new Set(draft.map((p) => p.name)), [draft]);
  const unplaced = BATTLESHIP_SHIP_NAMES.filter((n) => !placedNames.has(n));
  const fleetReady = draft.length === BATTLESHIP_SHIP_NAMES.length && !held;

  // ── Battle state ──────────────────────────────────────────────────────────
  const [pending, setPending] = useState<GridPos[] | null>(null);
  const shots = game?.history.length ?? 0;
  useEffect(() => {
    setPending(null);
  }, [shots, gameId]);

  // shotsThisTurn is 0 while a turn is still landing (gameUpTo).
  const shotsNow = game?.shotsThisTurn ?? 0;
  const canFire = !!game && active && game.turn === 'player' && !game.aiThinking && !pending && shotsNow > 0;
  /** More than one shot a turn: squares are picked first, then fired together. */
  const salvo = !!game && game.shotsPerTurn > 1;
  const [picks, setPicks] = useState<GridPos[]>([]);
  /** The turn is fired and still coming down. */
  const landing = salvo && active && game.turn === 'player' && (!!pending || shotsNow === 0);
  /** Clicks on open water that could not count: the counter (or the turn line, while shots land) gives a small shake. */
  const [nudge, setNudge] = useState<{ at: 'counter' | 'turn'; n: number } | null>(null);
  useEffect(() => {
    setPicks([]);
  }, [gameId, status, game?.turn]);
  useEffect(() => {
    setNudge(null);
  }, [gameId, landing, game?.turn]);
  const nudgeClass = (at: 'counter' | 'turn'): string => (nudge?.at !== at ? '' : nudge.n % 2 ? hud.nudgeA : hud.nudgeB);
  const shake = (at: 'counter' | 'turn'): void => setNudge({ at, n: nudge?.at === at ? nudge.n + 1 : 1 });
  const picked = (pos: GridPos): boolean => picks.some((p) => samePos(p, pos));
  const allPicked = salvo && canFire && picks.length === shotsNow;
  const enemyFleet = useMemo(() => (game ? enemyShips(game) : []), [game]);

  // ── Shot callouts ─────────────────────────────────────────────────────────
  const [callout, setCallout] = useState<Callout | null>(null);
  const [turnShots, setTurnShots] = useState<TurnShots | null>(null);
  const seen = useRef<BATTLESHIPGameState | null>(null);
  useEffect(() => {
    if (!game) return;
    const prev = seen.current;
    seen.current = game;
    if (!prev || prev.gameId !== game.gameId || game.history.length <= prev.history.length) return;
    const rec = game.history[game.history.length - 1];
    const byPlayer = rec.by === 'player';
    const before = game.history[game.history.length - 2];
    const tone = toneOf(rec);
    // The player's own shot was heard when it was fired, the rest of the turn leaves now.
    if (!byPlayer || before?.by === 'player') playTableSound('shot');
    playTableSound(tone, PEG_LANDS_S);
    if (game.shotsPerTurn > 1) {
      const cells = lastTurnBy(game, rec.by);
      setTurnShots({
        id: `${game.gameId}:${game.history.length - cells.length}`,
        label: byPlayer ? t('Your shots') : t("{name}'s shots", { name: companionName }),
        shots: game.history.slice(-cells.length).map((h) => ({
          coord: coordName(h),
          text: !h.sunkShip
            ? t(h.hit ? 'Hit' : 'Miss')
            : byPlayer
              ? t('You sank their {ship}', { ship: t(h.sunkShip) })
              : t('{name} sank your {ship}', { name: companionName, ship: t(h.sunkShip) }),
          tone: toneOf(h),
        })),
        // shotsThisTurn is 0 while shots are still to come down (gameUpTo); if
        // the next of them is the other side's, this turn is complete.
        done: game.status !== 'active' || game.shotsThisTurn > 0 || game.turn !== rec.by,
      });
      return;
    }
    const ship = rec.sunkShip ? t(rec.sunkShip) : '';
    const text = byPlayer
      ? rec.sunkShip
        ? t('You sank their {ship}', { ship })
        : rec.hit
          ? t('Hit')
          : t('Miss')
      : rec.sunkShip
        ? t('{name} sank your {ship}', { name: companionName, ship })
        : rec.hit
          ? t('{name} hit your fleet', { name: companionName })
          : t('{name} missed', { name: companionName });
    setCallout({ id: Date.now(), text, tone });
  }, [game, companionName, t]);
  useEffect(() => {
    if (!callout) return;
    const timer = window.setTimeout(() => setCallout(null), 1800);
    return () => window.clearTimeout(timer);
  }, [callout]);
  useEffect(() => {
    if (!turnShots?.done) return;
    const timer = window.setTimeout(() => setTurnShots(null), TURN_SHOTS_MS);
    return () => window.clearTimeout(timer);
  }, [turnShots]);

  // ── Scene lifecycle ───────────────────────────────────────────────────────
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const s = new FleetScene(el);
    s.onLayout = () => setAnchors(s.anchors());
    setScene(s);
    (el as unknown as { __tabletopTiming?: () => unknown }).__tabletopTiming = () => s.timing();
    return () => {
      s.dispose();
      setScene(null);
    };
  }, []);

  const lostRef = useRef(onSceneLost);
  lostRef.current = onSceneLost;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return watchWebglContext(el, (lost) => lostRef.current?.(lost));
  }, []);

  const view: FleetView = useMemo(() => {
    if (!game) {
      return { phase: 'battle', playerShips: [], playerCells: EMPTY_CELLS, enemyCells: EMPTY_CELLS, enemyShips: [], lastAiShots: [] };
    }
    if (game.status === 'preparing' && !game.playerFleetPlaced) {
      return {
        phase: 'placing',
        playerShips: draft.map((placement) => ({ placement, sunk: false })),
        playerCells: EMPTY_CELLS,
        enemyCells: EMPTY_CELLS,
        enemyShips: [],
        lastAiShots: [],
      };
    }
    return {
      phase: 'battle',
      playerShips: game.playerGrid.ships.map((s) => ({ placement: placementOfShip(s), sunk: s.sunk })),
      playerCells: game.playerGrid.cells,
      enemyCells: game.aiVisibleGrid.cells,
      enemyShips: enemyFleet,
      lastAiShots: game.status === 'active' ? lastTurnBy(game, 'ai') : [],
    };
  }, [game, draft, enemyFleet]);

  // First paint is not animated (resume); every later change is.
  const painted = useRef<string | null>(null);
  useEffect(() => {
    if (!scene) return;
    const key = game?.gameId ?? '';
    scene.setView(view, painted.current === key);
    painted.current = key;
  }, [scene, view, game?.gameId]);

  useEffect(() => {
    if (!scene) return;
    const showInDock = unplaced.filter((n) => !(held?.name === n && heldPlacement));
    scene.setDock(showInDock, held && !heldPlacement ? held.name : null);
    scene.setGhost(heldPlacement ? { placement: heldPlacement, valid: heldValid } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, unplaced.join(','), held, heldPlacement, heldValid]);

  // Reticle: the player's aim (battle) or the keyboard cursor (setup).
  useEffect(() => {
    if (!scene) return;
    if (active && pending && !salvo) scene.setTarget('enemy', pending[0]);
    else if (active && canFire && cursor && game && canFireAt(game, cursor) && (!allPicked || picked(cursor))) scene.setTarget('enemy', cursor);
    else if (placing && keyboard && cursor && !held) scene.setTarget('player', cursor);
    else scene.setTarget(null, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, active, placing, canFire, cursor, pending, keyboard, held, game, picks]);

  // Each picked square stays marked until its shot has landed.
  useEffect(() => {
    scene?.setPicks(active && game ? picks.filter((p) => canFireAt(game, p)) : []);
  }, [scene, active, game, picks]);

  useEffect(() => {
    scene?.setEnded(status === 'ended');
  }, [scene, status]);

  useEndSound(gameId, status, game?.result ? (game.result.winner === null ? 'draw' : game.result.winner === 'player' ? 'win' : 'loss') : null);

  useEffect(() => {
    scene?.setThinking(!!game && active && game.aiThinking && !aiFailed);
  }, [scene, active, game?.aiThinking, aiFailed, game]);

  // ── Setup intents ─────────────────────────────────────────────────────────
  /** `base`: the draft as it stands after a drop in the same handler (state lags a render). */
  function pickUp(name: BATTLESHIPShipName, grab: number, sticky: boolean, base = draft): void {
    const origin = base.find((p) => p.name === name) ?? null;
    if (origin) setDraft(without(base, name));
    setHeld({ name, horizontal: origin ? origin.horizontal : true, grab, origin, sticky });
    setSelected(name);
    playTableSound('lift');
  }

  /** Put the held ship down (or back); returns the draft it leaves. */
  function dropHeld(at: BATTLESHIPPlacement | null): BATTLESHIPPlacement[] {
    if (!held) return draft;
    let next = draft;
    if (at && placementFits(at, placementCellsOf(draft))) {
      next = [...without(draft, held.name), at];
    } else if (at && held.origin) {
      // Did not fit: it goes back where it was.
      next = [...without(draft, held.name), held.origin];
    }
    if (next !== draft) {
      setDraft(next);
      playTableSound('place');
    }
    setHeld(null);
    return next;
  }

  function returnToDock(): void {
    if (!held) return;
    setHeld(null);
  }

  function rotateHeldOrSelected(): void {
    if (held) {
      setHeld({ ...held, horizontal: !held.horizontal });
      return;
    }
    const target = cursor && keyboard ? shipAt(draft, cursor) : null;
    const p = target ?? draft.find((d) => d.name === selected) ?? null;
    if (!p) return;
    const next = rotated(draft, p, cursor && target ? segmentOf(p, cursor) : 0);
    if (next) {
      setDraft([...without(draft, p.name), next]);
      playTableSound('place');
    }
  }

  async function confirmFleet(ships: BATTLESHIPPlacement[]): Promise<void> {
    if (!onPlaceFleet || busy) return;
    setBusy(true);
    setSetupErr(false);
    const ok = await onPlaceFleet(ships);
    setBusy(false);
    if (!ok) setSetupErr(true);
  }

  // ── Pointer ───────────────────────────────────────────────────────────────
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    if (!scene || !game) return;
    scene.wake();
    if (keyboard) setKeyboard(false);
    if (placing) {
      if (!held) {
        if (cursor) setCursor(null);
        return;
      }
      const c = scene.playerCellNear(e.clientX, e.clientY);
      if (drag.current && !samePos(c, drag.current.start)) drag.current.moved = true;
      if (!samePos(c, cursor)) setCursor(c);
      return;
    }
    const p = scene.pick(e.clientX, e.clientY);
    const c = p?.kind === 'cell' && p.board === 'enemy' ? { row: p.row, col: p.col } : null;
    if (!samePos(c, cursor)) setCursor(c);
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    if (!scene || !game) return;
    if (placing) {
      if (busy) return;
      if (e.button === 2) {
        if (held) setHeld({ ...held, horizontal: !held.horizontal });
        return;
      }
      if (e.button !== 0) return;
      const p = scene.pick(e.clientX, e.clientY);
      if (held) {
        // Second click of click-to-place.
        if (p?.kind === 'dock' || (!p && !cursor)) returnToDock();
        else dropHeld(heldPlacement);
        return;
      }
      if (p?.kind === 'dock') {
        pickUp(p.name, 0, false);
        drag.current = { pointerId: e.pointerId, start: null, moved: false };
        setCursor(null);
      } else if (p?.kind === 'cell' && p.board === 'player') {
        const pos = { row: p.row, col: p.col };
        const ship = shipAt(draft, pos);
        if (!ship) return;
        pickUp(ship.name, segmentOf(ship, pos), false);
        drag.current = { pointerId: e.pointerId, start: pos, moved: false };
        setCursor(pos);
      } else {
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    if (e.button !== 0 || !(canFire || landing)) return;
    const p = scene.pick(e.clientX, e.clientY);
    if (p?.kind === 'cell' && p.board === 'enemy') tap({ row: p.row, col: p.col });
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>): void {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !held) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (!d.moved) {
      if (held.origin) {
        // A click on a placed ship rotates it in place.
        const next = rotated([...draft, held.origin], held.origin, held.grab);
        setDraft([...draft, next ?? held.origin]);
        setHeld(null);
        playTableSound('place');
      } else {
        setHeld({ ...held, sticky: true });
      }
      return;
    }
    if (!cursor) returnToDock();
    else dropHeld(heldPlacement);
  }

  /** A click or key on a square: the classic game fires, otherwise it is picked or taken back. */
  function tap(pos: GridPos): void {
    if (!game || !canFireAt(game, pos)) return;
    if (landing) shake('turn');
    if (!canFire) return;
    if (!salvo) {
      fire([pos]);
      return;
    }
    if (picked(pos)) {
      setPicks(picks.filter((p) => !samePos(p, pos)));
      playTableSound('lift');
    } else if (!allPicked) {
      setPicks([...picks, pos]);
      playTableSound('place');
    } else {
      shake('counter');
    }
  }

  function fire(cells: GridPos[]): void {
    if (!canFire || cells.length !== shotsNow) return;
    setPending(cells);
    playTableSound('shot');
    void Promise.resolve(onFire?.(cells)).then((ok) => {
      if (ok === false) setPending(null);
    });
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (!game) return;
    const k = e.key;
    // A held key is one press: it must not pick a square and take it back, or fire, by itself.
    if (e.repeat && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      return;
    }
    const arrows: Record<string, GridPos> = {
      ArrowUp: { row: -1, col: 0 },
      ArrowDown: { row: 1, col: 0 },
      ArrowLeft: { row: 0, col: -1 },
      ArrowRight: { row: 0, col: 1 },
    };
    if (placing) {
      if (busy) return;
      const idx = Number(k) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < BATTLESHIP_SHIP_NAMES.length) {
        e.preventDefault();
        // Switching ships puts the held one back first; pick up from that
        // draft, not the stale render's (which would send it to the harbor).
        const base = held ? dropHeld(held.origin) : draft;
        const name = BATTLESHIP_SHIP_NAMES[idx];
        const origin = base.find((p) => p.name === name);
        pickUp(name, 0, true, base);
        setCursor(origin ? { row: origin.row, col: origin.col } : (cursor ?? { row: 4, col: 3 }));
        setKeyboard(true);
        return;
      }
      if (arrows[k]) {
        e.preventDefault();
        const cur = cursor ?? { row: 4, col: 4 };
        setCursor(clampPos({ row: cur.row + arrows[k].row, col: cur.col + arrows[k].col }));
        setKeyboard(true);
        return;
      }
      if (k === 'r' || k === 'R') {
        e.preventDefault();
        rotateHeldOrSelected();
        return;
      }
      if (k === 'Enter' || k === ' ') {
        e.preventDefault();
        setKeyboard(true);
        if (held) {
          dropHeld(heldPlacement);
          return;
        }
        const cur = cursor ?? { row: 4, col: 4 };
        const ship = shipAt(draft, cur);
        if (ship) pickUp(ship.name, segmentOf(ship, cur), true);
        else if (unplaced.length) pickUp(unplaced[0], 0, true);
        if (!cursor) setCursor(cur);
        return;
      }
      if (k === 'Escape' || k === 'Delete' || k === 'Backspace') {
        if (!held) return;
        e.preventDefault();
        e.stopPropagation();
        if (k === 'Escape' && held.origin) dropHeld(held.origin);
        else returnToDock();
      }
      return;
    }
    if (!active) return;
    if (arrows[k]) {
      e.preventDefault();
      const cur = cursor ?? { row: 4, col: 4 };
      setCursor(clampPos({ row: cur.row + arrows[k].row, col: cur.col + arrows[k].col }));
      setKeyboard(true);
    } else if (k === 'Enter' && allPicked) {
      e.preventDefault();
      fire(picks);
    } else if ((k === 'Enter' || k === ' ') && cursor) {
      e.preventDefault();
      tap(cursor);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  const aiPlacing = waiting && !aiFailed;
  const turnLabel = !game
    ? ''
    : waiting
        ? t('{name} is placing ships…', { name: companionName })
        : placing
          ? fleetReady
            ? t('Fleet ready')
            : t('Place your ships')
          : game.aiThinking
            ? t('{name} is thinking…', { name: companionName })
            : game.turn === 'player'
              ? landing
                ? t('Your shots')
                : // Here too: a low board has no room for the note that says it in full.
                  game.shotsThisTurn < game.shotsPerTurn && !game.history.some((h) => h.by === 'player')
                  ? t('Your first turn: only {n} shots', { n: shotsNow })
                  : t('Your turn')
              : t("{name}'s turn", { name: companionName });

  // Until the player's first shot: where to click and what the pegs mean.
  const firstShot = canFire && !aiFailed && !game?.history.some((h) => h.by === 'player');

  const count = t('{k} of {n}', { k: picks.length, n: shotsNow });
  let liveHint = '';
  if (keyboard && cursor) {
    const coord = coordName(cursor);
    if (placing && held) {
      liveHint = heldValid ? t('{ship} at {coord}', { ship: t(held.name), coord }) : t("{ship} doesn't fit at {coord}", { ship: t(held.name), coord });
    } else if (active && game) {
      if (salvo && canFire && picked(cursor) && !allPicked) liveHint = t('{coord} picked, {k} of {n}', { coord, k: picks.length, n: shotsNow });
      else if (allPicked) liveHint = t('All {n} squares picked. Enter fires.', { n: shotsNow });
      else liveHint = canFireAt(game, cursor) ? t('Target {coord}', { coord }) : t('Already fired at {coord}', { coord });
    } else {
      liveHint = coord;
    }
  } else if (salvo && canFire && picks.length > 0) {
    liveHint = count; // picked with the pointer
  }

  const ariaLabel = !game
    ? undefined
    : placing
      ? t('Fleet setup. Keys 1 to 5 pick a ship, arrows move it, R rotates, Enter places it.')
      : salvo
        ? t('Fleet Battle board. Arrow keys aim at the enemy waters. Enter picks a square and fires once all are picked. Space picks a square or takes it back.')
        : t('Fleet Battle board. Arrow keys aim at the enemy waters, Enter fires.');

  // Middle of the row under the boards: on the label's anchor, but in a low panel never closer than its half height to the rope.
  const footY = anchors ? (salvo ? Math.max(anchors.enemy.y, anchors.enemyEdge.bottom + FOOT_HALF_PX) : anchors.enemy.y) : 0;
  const footW = anchors ? anchors.enemyEdge.right - anchors.enemyEdge.left : 0;
  const showTurn = !!game && (placing || waiting || active);
  const shimmer = (active && !!game?.aiThinking && !aiFailed) || aiPlacing;
  const pointerCursor = (placing && (held || drag.current)) || (active && canFire && cursor && (!allPicked || picked(cursor)));

  return (
    <div
      ref={containerRef}
      className={pointerCursor ? `${hud.viewport} ${hud.pointer}` : hud.viewport}
      onPointerMove={game ? onPointerMove : undefined}
      onPointerDown={game ? onPointerDown : undefined}
      onPointerUp={game ? onPointerUp : undefined}
      onPointerCancel={game ? onPointerUp : undefined}
      onPointerLeave={() => {
        if (!keyboard && !held && active) setCursor(null);
      }}
      onContextMenu={(e) => {
        if (placing) e.preventDefault();
      }}
      onKeyDown={game ? onKeyDown : undefined}
      tabIndex={game ? 0 : -1}
      role={game ? 'application' : 'presentation'}
      aria-label={ariaLabel}
    >
      {showTurn ? (
        <div className={hud.topCenter}>
          {aiFailed && game?.aiTurnFailed ? (
            <TurnFailedRow failure={game.aiTurnFailed} companionName={companionName} onRetry={onRetry} />
          ) : (
            <div
              className={
                shimmer
                  ? `${hud.turnChip} ${hud.thinking}${watched ? '' : ` ${hud.unwatched}`}`
                  : `${hud.turnChip} ${landing ? nudgeClass('turn') : ''}`
              }
              aria-live="polite"
            >
              {turnLabel}
            </div>
          )}
          {placing ? (
            setupErr ? (
              <div className={hud.subTag} role="alert">
                {t("The game couldn't start. Try again in a moment.")}
              </div>
            ) : (
              <div className={hud.subTag}>{t('Drag ships onto your waters. Click one to turn it.')}</div>
            )
          ) : null}
          {firstShot ? (
            <div className={`${hud.subTag} ${hud.firstHint}`}>
              {salvo
                ? t("Pick {n} squares in {name}'s waters, then press Fire. White is a miss, red is a hit.", { n: shotsNow, name: companionName })
                : t("Click a square in {name}'s waters to fire. White is a miss, red is a hit.", { name: companionName })}
            </div>
          ) : null}
          {/* Left out where it would lie on the board (a very low panel). */}
          {firstShot && game && shotsNow < game.shotsPerTurn && anchors && anchors.top > 90 ? (
            <div className={`${hud.subTag} ${hud.firstNote}`}>
              {t('The first turn of a game has {n} shots, every turn after it has {m}.', { n: shotsNow, m: game.shotsPerTurn })}
            </div>
          ) : null}
          {callout ? (
            <div
              key={callout.id}
              className={`${hud.callout} ${toneClass(callout.tone)}`}
              role="status"
            >
              {callout.text}
            </div>
          ) : null}
          {/* Each shot joins the ones before it, so a sink is not pushed out by the next miss. */}
          {turnShots ? (
            <div key={turnShots.id} className={`${hud.turnShots} ${turnShots.done ? hud.turnShotsDone : ''}`} aria-hidden="true">
              {turnShots.done ? <span className={hud.turnShotsLabel}>{turnShots.label}</span> : null}
              {turnShots.shots.map((s) => (
                <span key={s.coord} className={`${hud.turnShot} ${toneClass(s.tone)}`}>
                  <span className={hud.turnShotAt}>{s.coord}</span> {s.text}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {placing ? (
        <div
          className={hud.hudTopRight}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <button type="button" className={hud.sceneBtn} disabled={busy || (!held && draft.length === 0)} onClick={rotateHeldOrSelected}>
            {t('Rotate')}
          </button>
          <button
            type="button"
            className={hud.sceneBtn}
            disabled={busy}
            onClick={() => {
              setHeld(null);
              setDraft(randomFleetPlacement());
              playTableSound('place');
            }}
          >
            {t('Random')}
          </button>
          <Button kind="accent" size="sm" disabled={busy || !fleetReady} onClick={() => void confirmFleet(draft)}>
            {t('Start battle')}
          </Button>
        </div>
      ) : null}

      {game && anchors ? (
        <>
          <div className={`${hud.sceneLabel} ${hud.sceneLabelArea}`} style={{ left: anchors.player.x, top: Math.max(anchors.player.y, footY) }}>
            {t('Your fleet')}
          </div>
          {placing ? (
            anchors.dock
              .filter((d) => unplaced.includes(d.name) && !(held?.name === d.name && heldPlacement))
              .map((d) => (
                <div key={d.name} className={`${hud.sceneLabel} ${hud.sceneLabelStart}`} style={{ left: d.x, top: d.y }}>
                  {t(d.name)}
                </div>
              ))
          ) : !salvo ? (
            <div className={`${hud.sceneLabel} ${hud.sceneLabelArea}`} style={{ left: anchors.enemy.x, top: anchors.enemy.y }}>
              {t("{name}'s waters", { name: companionName })}
            </div>
          ) : (
            // One row for the name and the turn's button, laid out so that they cannot meet.
            <div
              className={hud.boardFoot}
              style={{
                left: anchors.enemyEdge.left,
                minWidth: footW,
                maxWidth: `min(${Math.max(footW, FOOT_MAX_PX)}px, 100% - ${anchors.enemyEdge.left}px - var(--foot-clear))`,
              }}
            >
              <div style={{ flex: `0 1 ${footY}px` }} />
              <div className={hud.boardRow}>
                <div className={`${hud.sceneLabelArea} ${hud.boardRowName}`}>{t("{name}'s waters", { name: companionName })}</div>
                {canFire && !aiFailed ? (
                  <div
                    className={hud.boardAction}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <Button
                      kind="accent"
                      disabled={!allPicked}
                      aria-label={`${t('Fire')}, ${count}`}
                      onClick={() => {
                        fire(picks);
                        // The button goes away with the turn; the keys stay on the board.
                        containerRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      {t('Fire')}
                    </Button>
                    <span className={`${hud.turnChip} ${nudgeClass('counter')}`} aria-hidden="true">
                      {count}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </>
      ) : null}

      <div className={hud.srOnly} aria-live="polite">
        {liveHint}
      </div>
      {/* The whole turn in one announcement, once its last shot is down. */}
      <div className={hud.srOnly} role="status">
        {turnShots?.done ? `${turnShots.label}: ${turnShots.shots.map((s) => `${s.coord} ${s.text}`).join(', ')}` : ''}
      </div>
    </div>
  );
}
