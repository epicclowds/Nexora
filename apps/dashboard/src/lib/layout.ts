import { DASHBOARD_TILES, type DashboardLayout, type DashboardWidget } from '@mnm/shared-types';

const TILES: readonly string[] = DASHBOARD_TILES;
export const isTile = (id: DashboardWidget) => TILES.includes(id);

/** Swaps a widget with its neighbour of the same kind (figures and panels are separate areas). */
export function moveWidget(layout: DashboardLayout, id: DashboardWidget, direction: -1 | 1): DashboardLayout {
  const widgets = [...layout.widgets];
  const from = widgets.findIndex((w) => w.id === id);
  let to = from + direction;
  while (widgets[to] && isTile(widgets[to].id) !== isTile(id)) to += direction;
  if (from < 0 || !widgets[to]) return layout;
  [widgets[from], widgets[to]] = [widgets[to], widgets[from]];
  return { ...layout, widgets };
}

export function toggleWidget(layout: DashboardLayout, id: DashboardWidget, visible: boolean): DashboardLayout {
  return { ...layout, widgets: layout.widgets.map((w) => (w.id === id ? { ...w, visible } : w)) };
}
