import { DEFAULT_DASHBOARD_LAYOUT } from '@mnm/shared-types';
import { describe, expect, it } from 'vitest';
import { checkImage } from './branding';
import { isTile, moveWidget, toggleWidget } from './layout';

describe('widget layout', () => {
  const order = (l: typeof DEFAULT_DASHBOARD_LAYOUT) => l.widgets.map((w) => w.id);
  it('moves widgets within their own area only', () => {
    const moved = moveWidget(DEFAULT_DASHBOARD_LAYOUT, 'total-players', -1);
    expect(order(moved).slice(0, 2)).toEqual(['total-players', 'online-players']);
    // First panel and last figure cannot cross into the other area.
    expect(moveWidget(DEFAULT_DASHBOARD_LAYOUT, 'servers', -1)).toBe(DEFAULT_DASHBOARD_LAYOUT);
    expect(moveWidget(DEFAULT_DASHBOARD_LAYOUT, 'anticheat-today', 1)).toBe(DEFAULT_DASHBOARD_LAYOUT);
    expect(isTile('servers')).toBe(false);
  });
  it('shows and hides widgets without losing the order', () => {
    const next = toggleWidget(DEFAULT_DASHBOARD_LAYOUT, 'servers', false);
    expect(next.widgets.find((w) => w.id === 'servers')?.visible).toBe(false);
    expect(order(next)).toEqual(order(DEFAULT_DASHBOARD_LAYOUT));
  });
});

describe('branding images', () => {
  it('checks type and size before uploading', () => {
    expect(checkImage('logo', { size: 1000, type: 'image/png' })).toBeNull();
    expect(checkImage('logo', { size: 1000, type: 'image/svg+xml' })).toBe('imageInvalid');
    expect(checkImage('logo', { size: 600 * 1024, type: 'image/png' })).toBe('imageTooLarge');
    expect(checkImage('favicon', { size: 1000, type: 'image/x-icon' })).toBeNull();
    expect(checkImage('logo', { size: 1000, type: 'image/x-icon' })).toBe('imageInvalid');
  });
});
