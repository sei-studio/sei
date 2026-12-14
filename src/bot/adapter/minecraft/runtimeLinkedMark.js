// src/bot/adapter/minecraft/runtimeLinkedMark.js — boot mark `runtime_linked`
// (261214, summon speed). See libsLoadedMark.js for the pair.
//
// An ESM import first fetches, parses and links the WHOLE static graph (the
// adapter's ~100 own modules, through the pack resolve hook in a packaged
// build), and only then evaluates it, depth first and in import order. This is
// connect.js's first import and runtime.js imports connect.js first, so it is
// the first module of the runtime graph to evaluate: the mark lands when the
// graph is linked and before any CommonJS library (mineflayer, ...) runs.
import { markBoot } from '../../bootTiming.js'

markBoot('runtime_linked')
