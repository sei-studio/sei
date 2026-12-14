// src/bot/adapter/minecraft/libsLoadedMark.js — boot mark `game_libs_loaded`
// (261214, summon speed). See runtimeLinkedMark.js for the pair.
//
// connect.js imports this right after mineflayer, minecraft-protocol,
// minecraft-data and mineflayer-pathfinder. Those are CommonJS, which runs
// (and reads its ~270 files) during evaluation, so runtime_linked ->
// game_libs_loaded is the libraries, and game_libs_loaded -> runtime_loaded
// is evaluating the adapter's own modules (already read at link time).
import { markBoot } from '../../bootTiming.js'

markBoot('game_libs_loaded')
