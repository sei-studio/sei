/**
 * 261231 (T855): one chat row that cannot be drawn shows as a missing message,
 * and the rest of the chat works. Without a boundary an error while drawing
 * one row unmounts the whole window. `render` builds the row inside the
 * boundary, so an error in the building of it is caught as well.
 */
import React from 'react';

interface RowBoundaryProps {
  render: () => React.ReactNode;
  /** Shown in place of a row that failed. */
  missing: React.ReactNode;
}

export function Row({ render }: { render: () => React.ReactNode }): React.ReactNode {
  return render();
}

export class RowBoundary extends React.Component<RowBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): React.ReactNode {
    return this.state.failed ? this.props.missing : <Row render={this.props.render} />;
  }
}
