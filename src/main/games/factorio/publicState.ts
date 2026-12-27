/** Pure, and apart from install.ts so index.ts can load that file lazily. */
import type { FactorioSetupState } from '../../../shared/factorioIpc';
import type { FactorioCandidate } from './install';

/** Strip the main-only `candidate` before a state crosses IPC. */
export function publicState(s: FactorioSetupState & { candidate?: FactorioCandidate }): FactorioSetupState {
  if (s.kind !== 'found') return s;
  const { candidate: _drop, ...rest } = s;
  return rest;
}
