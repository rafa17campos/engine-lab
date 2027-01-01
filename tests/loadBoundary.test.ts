import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import '../src/ui/i18n';
import { LoadBoundary, NotLoaded } from '../src/ui/LoadBoundary';

describe('a part of the app that does not load', () => {
  const boundary = new LoadBoundary({ children: 'the tab', fallback: createElement(NotLoaded, { onClose: () => {} }) });

  it('is replaced by a notice with a way to reload, and not by a blank page', () => {
    expect(renderToStaticMarkup(boundary.render())).toBe('the tab');
    boundary.state = LoadBoundary.getDerivedStateFromError();
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain('role="alert"');
    expect(html).toContain('Reload the page');
    expect(html).toContain('Close');
  });
});
