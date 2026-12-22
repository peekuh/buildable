import { EndType, FillRule, JoinType, areaD, differenceD, inflatePathsD, ramerDouglasPeuckerD, unionD, type PathD } from 'clipper2-ts';
import type { LngLat, Plot, PlotInput } from '../editor';
import { localPlot, outline, plotIssues, toLngLat, toLocal } from '../editor/geometry';
import type { SiteAnalysis } from './analyze';

const PRECISION = 2; // centimetres
const SIMPLIFY_M = 0.3; // corners closer than this to a straight line are dropped
const MIN_KEEP_SHARE = 0.5; // refuse a fix that would leave less than this share of the plot
const MAX_NEW_CORNERS = 12; // or one so ragged the user would have to redraw it

/**
 * The plot pulled back off what it wrongly takes in: existing buildings its boundary cuts through
 * and the carriageway of roads it reaches onto. The boundary then follows the building's wall and
 * the road's edge. Of the pieces left, the largest is kept. Null when there is nothing to fix, or
 * when the result would not be a plot worth having: mostly gone, ragged, or crossing itself (as
 * when a plot spans several streets).
 */
export function trimmedPlot(plot: Plot, site: SiteAnalysis): PlotInput | null {
  if (!site.crossing.length && !site.roadsInside.length) return null;
  const { frame, pts, controls } = localPlot(plot);
  const toPath = (ring: LngLat[]): PathD => ring.map((p) => toLocal(frame, p)).map(([x, y]) => ({ x, y }));
  const plotPath: PathD = outline(pts, controls, true).map(([x, y]) => ({ x, y }));

  const cuts: PathD[] = site.crossing.flatMap((b) => b.rings.map(toPath));
  for (const r of site.roadsInside) {
    const lines = r.lines.map(toPath).filter((l) => l.length > 1);
    cuts.push(...inflatePathsD(lines, r.widthM / 2, JoinType.Round, EndType.Round, 2, PRECISION));
  }
  const removed = unionD(cuts, FillRule.NonZero, PRECISION);
  const pieces = differenceD([plotPath], removed, FillRule.NonZero, PRECISION).filter((p) => areaD(p) > 0);
  if (!pieces.length) return null;
  const largest = pieces.reduce((a, b) => (Math.abs(areaD(b)) > Math.abs(areaD(a)) ? b : a));
  if (Math.abs(areaD(largest)) < MIN_KEEP_SHARE * Math.abs(areaD(plotPath))) return null;
  const ring = ramerDouglasPeuckerD(largest, SIMPLIFY_M);
  if (ring.length < 3 || ring.length > pts.length + MAX_NEW_CORNERS) return null;
  const vertices = ring.map((p): LngLat => toLngLat(frame, [p.x, p.y]));
  const curves = vertices.map(() => null);
  if (plotIssues({ ...plot, vertices, curves }).length) return null;
  // The kinds and road widths belonged to the old edges; let them be worked out afresh.
  return { vertices, curves, closed: true, setbacks: plot.setbacks };
}
