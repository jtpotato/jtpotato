export interface TreemapPoint {
  x: number;
  y: number;
}

export interface TreemapCell {
  points: TreemapPoint[];
  weight: number;
}

interface Site {
  x: number;
  y: number;
  w: number;
}

function clipPolygon(polygon: TreemapPoint[], a: number, b: number, c: number): TreemapPoint[] {
  const out: TreemapPoint[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    const fp = a * p.x + b * p.y - c;
    const fq = a * q.x + b * q.y - c;
    const pInside = fp <= 1e-9;
    const qInside = fq <= 1e-9;
    if (pInside) out.push(p);
    if (pInside !== qInside) {
      const t = fp / (fp - fq);
      out.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
    }
  }
  return out;
}

function polygonArea(polygon: readonly TreemapPoint[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

export function polygonCentroid(polygon: readonly TreemapPoint[]): TreemapPoint | null {
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    const cross = p.x * q.y - q.x * p.y;
    twiceArea += cross;
    cx += (p.x + q.x) * cross;
    cy += (p.y + q.y) * cross;
  }
  if (Math.abs(twiceArea) < 1e-9) return null;
  return { x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) };
}

function cellFor(sites: readonly Site[], index: number, width: number, height: number): TreemapPoint[] {
  const site = sites[index]!;
  let polygon: TreemapPoint[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  for (let j = 0; j < sites.length; j++) {
    if (j === index) continue;
    const other = sites[j]!;
    const a = 2 * (other.x - site.x);
    const b = 2 * (other.y - site.y);
    const c =
      other.x * other.x + other.y * other.y - site.x * site.x - site.y * site.y - (other.w - site.w);
    polygon = clipPolygon(polygon, a, b, c);
    if (polygon.length < 3) return [];
  }
  return polygon;
}

function cellsFor(sites: readonly Site[], width: number, height: number): TreemapPoint[][] {
  return sites.map((_, index) => cellFor(sites, index, width, height));
}

function areaError(cells: readonly TreemapPoint[][], targets: readonly number[], totalArea: number): number {
  let worst = 0;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    const error = Math.abs(polygonArea(cells[i] ?? []) - target) / Math.max(target, totalArea * 0.02);
    if (error > worst) worst = error;
  }
  return worst;
}

export function voronoiTreemap(weights: readonly number[], width: number, height: number): TreemapCell[] {
  const positive = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const total = positive.reduce((sum, weight) => sum + weight, 0);
  if (width <= 0 || height <= 0 || total <= 0) return [];

  const rectangle: TreemapPoint[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  if (positive.length === 1) {
    return [{ points: rectangle, weight: positive[0]! }];
  }

  const totalArea = width * height;
  const targets = positive.map((weight) => (weight / total) * totalArea);
  const columns = Math.min(positive.length, Math.max(1, Math.round(Math.sqrt(positive.length * (width / height)))));
  const rows = Math.ceil(positive.length / columns);
  const sites: Site[] = positive.map((_, index) => ({
    x: (((index % columns) + 0.5) / columns) * width,
    y: ((Math.floor(index / columns) + 0.5) / rows) * height,
    w: 0,
  }));

  let cells = cellsFor(sites, width, height);
  let error = areaError(cells, targets, totalArea);
  const weightRange = Math.sqrt(totalArea) * 2;
  const lloydSweeps = 6;

  for (let sweep = 0; sweep < 36 && error >= 0.005; sweep++) {
    for (let i = 0; i < sites.length; i++) {
      const originalWeight = sites[i]!.w;
      const areaAt = (weight: number): number => {
        sites[i]!.w = weight;
        const area = polygonArea(cellFor(sites, i, width, height));
        sites[i]!.w = originalWeight;
        return area;
      };

      let low = originalWeight - weightRange;
      let high = originalWeight + weightRange;
      for (let guard = 0; guard < 8 && areaAt(low) > targets[i]!; guard++) {
        low -= weightRange * 2 ** guard;
      }
      for (let guard = 0; guard < 8 && areaAt(high) < targets[i]!; guard++) {
        high += weightRange * 2 ** guard;
      }
      for (let step = 0; step < 24; step++) {
        const mid = (low + high) / 2;
        if (areaAt(mid) < targets[i]!) low = mid;
        else high = mid;
      }
      sites[i]!.w = (low + high) / 2;
    }

    const meanWeight = sites.reduce((sum, site) => sum + site.w, 0) / sites.length;
    for (const site of sites) site.w -= meanWeight;

    if (sweep < lloydSweeps) {
      cells = cellsFor(sites, width, height);
      for (let i = 0; i < sites.length; i++) {
        if (polygonArea(cells[i] ?? []) <= 1e-6) continue;
        const centroid = polygonCentroid(cells[i]!);
        if (!centroid) continue;
        sites[i]!.x = 0.5 * sites[i]!.x + 0.5 * centroid.x;
        sites[i]!.y = 0.5 * sites[i]!.y + 0.5 * centroid.y;
      }
    }

    cells = cellsFor(sites, width, height);
    error = areaError(cells, targets, totalArea);
  }

  return cells.map((points, index) => ({ points, weight: positive[index]! }));
}
