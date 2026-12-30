/**
 * T855: a row that throws while it is built shows as missing. The repo has no
 * DOM in tests, so React's own part (catching the error) is driven by hand.
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Row, RowBoundary } from './RowBoundary';

const boundary = (render: () => React.ReactNode) => new RowBoundary({ render, missing: <i>missing</i> });

describe('RowBoundary', () => {
  it('draws the row', () => {
    expect(renderToStaticMarkup(<RowBoundary render={() => <b>hi</b>} missing={<i>missing</i>} />)).toBe('<b>hi</b>');
  });

  it('builds the row in a child, where React can catch the error, and then shows the missing line', () => {
    const b = boundary(() => {
      throw new Error('damaged');
    });
    // The boundary itself must not throw: React only catches errors of its children.
    expect((b.render() as React.ReactElement).type).toBe(Row);
    b.state = RowBoundary.getDerivedStateFromError();
    expect(renderToStaticMarkup(<>{b.render()}</>)).toBe('<i>missing</i>');
  });
});
