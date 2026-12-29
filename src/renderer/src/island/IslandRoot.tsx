/**
 * The island's one entry (T845). App.tsx loads this lazily, so with the
 * classic home none of the island's code, and no scene, is ever fetched.
 */
import React from 'react';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { PanelHost } from './PanelHost';

/** A crash while drawing the town is not worth an app without a home. */
class IslandBoundary extends React.Component<{ children: React.ReactNode }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }
  componentDidCatch(err: Error): void {
    console.error('[sei] island home crashed, back to classic', err);
    useIslandStore.getState().fail('crashed');
  }
  render(): React.ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

export default function IslandRoot({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <IslandBoundary>
      <PanelHost>{children}</PanelHost>
    </IslandBoundary>
  );
}
