#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Bake a real-world route into a LiveLink TV route pack.

The pack holds everything the TV needs to draw the route, so the device only renders:

  route.json        centreline every 5 m (x, z, elevation), extents, attribution
  near_height.bin   uint16 heights (decimetres + 10000) for the corridor, road burned in
  near_img.jpg      aerial imagery for the corridor
  far_height.bin    uint16 heights for an ~80 km square, for the horizon
  far_img.jpg       imagery for the far square
  verge.bin         int16 verge heights beside the road (decimetres, samples x 2 x 11)
  verge_col.bin     shoulder colours, uint8 (samples x 2 x 3)
  water.bin         uint16 water level per near cell (decimetres + 10000), 0 = dry
  veg.bin           float32 records of 12: x, z, y, kind, scale, r, g, b, route index,
                    ground y, ground slope x, ground slope z

Coordinates are metres in a local plane centred on the route: x east, z south
(three.js convention, north is -z), y up.

Sources (fetched over HTTPS, cached in tools/routes/cache/):
  - Route: OpenStreetMap via Overpass (ODbL).
  - Elevation: AWS Terrain Tiles, terrarium encoding (open data; USGS 3DEP in the US).
  - Imagery: USGS National Map "USGSImageryOnly" (public domain, US only).

Usage: tools/routes/bake_route.py tools/routes/moab-128.json
"""
import io
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import requests
from PIL import Image
from scipy.ndimage import gaussian_filter1d, map_coordinates
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parent
CACHE = HERE / 'cache'
UA = {'User-Agent': 'LiveLink-route-baker/0.1 (open-source indoor cycling app)'}
R_EARTH = 6378137.0
TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
USGS_IMG = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'
OVERPASS = 'https://overpass-api.de/api/interpreter'


# --- Tiles ---------------------------------------------------------------------

def fetch(url, cache_name):
    path = CACHE / cache_name
    if path.exists():
        return path.read_bytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        try:
            r = requests.get(url, headers=UA, timeout=60)
            if r.status_code == 200:
                path.write_bytes(r.content)
                time.sleep(0.05)
                return r.content
            if r.status_code == 404:
                return None
        except requests.RequestException:
            pass
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f'failed to fetch {url}')


def lonlat_to_tile(lon, lat, z):
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


class Mosaic:
    """Samples a slippy-map tile source at arbitrary lon/lat, fetching tiles on demand."""

    def __init__(self, url, z, kind):
        self.url, self.z, self.kind = url, z, kind
        self.tiles = {}

    def tile(self, tx, ty):
        key = (tx, ty)
        if key not in self.tiles:
            ext = 'png' if self.kind == 'height' else 'jpg'
            data = fetch(self.url.format(z=self.z, x=tx, y=ty), f'{self.kind}/{self.z}/{tx}/{ty}.{ext}')
            if data is None:
                arr = np.zeros((256, 256) if self.kind == 'height' else (256, 256, 3), np.float32)
            else:
                img = Image.open(io.BytesIO(data)).convert('RGB')
                a = np.asarray(img, np.float32)
                arr = (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256) - 32768 if self.kind == 'height' else a
            self.tiles[key] = arr
        return self.tiles[key]

    def prefetch(self, lon0, lat0, lon1, lat1):
        x0, y0 = lonlat_to_tile(lon0, lat1, self.z)
        x1, y1 = lonlat_to_tile(lon1, lat0, self.z)
        keys = [(tx, ty) for tx in range(int(x0), int(x1) + 1) for ty in range(int(y0), int(y1) + 1)]
        for i, (tx, ty) in enumerate(keys):
            self.tile(tx, ty)
            if i % 50 == 0:
                print(f'  {self.kind} z{self.z}: {i + 1}/{len(keys)} tiles', flush=True)
        return int(x0), int(y0), int(x1), int(y1)

    def grid(self, lons, lats):
        """Bilinear samples for 2-D arrays of lon/lat (via one stitched mosaic)."""
        x, y = lonlat_to_tile(lons, lats, self.z) if np.isscalar(lons) else self._vec(lons, lats)
        tx0, ty0 = int(np.floor(x.min())), int(np.floor(y.min()))
        tx1, ty1 = int(np.floor(x.max())), int(np.floor(y.max()))
        w, h = (tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256
        shape = (h, w) if self.kind == 'height' else (h, w, 3)
        big = np.zeros(shape, np.float32)
        for tx in range(tx0, tx1 + 1):
            for ty in range(ty0, ty1 + 1):
                big[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = self.tile(tx, ty)
        px = (x - tx0) * 256 - 0.5
        py = (y - ty0) * 256 - 0.5
        if self.kind == 'height':
            return map_coordinates(big, [py, px], order=1, mode='nearest')
        return np.stack([map_coordinates(big[..., c], [py, px], order=1, mode='nearest') for c in range(3)], -1)

    def _vec(self, lons, lats):
        n = 2 ** self.z
        x = (lons + 180) / 360 * n
        y = (1 - np.arcsinh(np.tan(np.radians(lats))) / np.pi) / 2 * n
        return x, y


# --- Imagery ---------------------------------------------------------------------

def deshadow(rgb, px_m):
    """Lift the shadows baked into aerial photos. Cliff shadows come out deep navy,
    and the TV lights the terrain itself, so shaded ground takes the colour of
    the sunlit ground around it while keeping its own fine texture. Dark
    vegetation (greener than it is blue) is left alone."""
    from scipy.ndimage import gaussian_filter
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = rgb.mean(-1)
    w = smoothstep(78, 32, lum) * np.clip((b - 0.5 * (r + g) + 14) / 20, 0, 1)
    lit = 1 - w
    sig = max(2.0, 90 / px_m)                     # look ~90 m around for sunlit colour
    den = gaussian_filter(lit, sig)
    ref = np.stack([gaussian_filter(rgb[..., c] * lit, sig) for c in range(3)], -1) / np.maximum(den, 1e-3)[..., None]
    fallback = (rgb * lit[..., None]).reshape(-1, 3).sum(0) / max(lit.sum(), 1)
    ref = np.where((den > 0.05)[..., None], ref, fallback)
    detail = np.clip(lum / np.maximum(gaussian_filter(lum, max(1.0, 6 / px_m)), 1), 0.65, 1.35)
    new = ref * detail[..., None] * 0.9
    k = (0.9 * w)[..., None]
    return rgb * (1 - k) + new * k


# --- Route -----------------------------------------------------------------------

def overpass_ways(query):
    key = f'overpass/{abs(hash(query)) % 10**12}.json'
    path = CACHE / key
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        r = requests.post(OVERPASS, data={'data': query}, headers=UA, timeout=120)
        r.raise_for_status()
        path.write_text(r.text)
    return json.loads(path.read_text())['elements']


def stitch(ways, start_lonlat):
    """Join OSM ways end to end into one ordered list of (lon, lat), from the end nearest start."""
    segs = [[(p['lon'], p['lat']) for p in w['geometry']] for w in ways if 'geometry' in w]
    d2 = lambda a, b: (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2
    # Start with the segment whose end is nearest the requested start.
    best = min(range(len(segs)), key=lambda i: min(d2(segs[i][0], start_lonlat), d2(segs[i][-1], start_lonlat)))
    line = segs.pop(best)
    if d2(line[-1], start_lonlat) < d2(line[0], start_lonlat):
        line.reverse()
    while segs:
        tail = line[-1]
        i = min(range(len(segs)), key=lambda i: min(d2(segs[i][0], tail), d2(segs[i][-1], tail)))
        seg = segs[i]
        gap = min(d2(seg[0], tail), d2(seg[-1], tail))
        if gap > (0.002 ** 2):  # ~200 m: the rest is a different branch
            break
        segs.pop(i)
        if d2(seg[-1], tail) < d2(seg[0], tail):
            seg.reverse()
        line.extend(seg[1:])
    return line


def resample(xz, step):
    seg = np.hypot(np.diff(xz[:, 0]), np.diff(xz[:, 1]))
    s = np.concatenate([[0], np.cumsum(seg)])
    t = np.arange(0, s[-1], step)
    return np.stack([np.interp(t, s, xz[:, 0]), np.interp(t, s, xz[:, 1])], 1), t



# --- Road surroundings ------------------------------------------------------------

VERGE_U = np.array([4.4, 5.0, 6.2, 7.5, 9.0, 11.5, 14.5, 18.0, 22.5, 28.0, 34.0])
SHOULDER = 6.2      # flat gravel out to here
VERGE_OUT = 34.0    # the verge meets the raw terrain here
PUSH_OUT = 38.0     # the grid is pushed down inside this distance


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def left_normals(xz):
    """Unit normals to the left of travel; the same window trail.js uses."""
    n = len(xz)
    i = np.arange(n)
    a, b = np.maximum(0, i - 3), np.minimum(n - 1, i + 4)
    d = xz[b] - xz[a]
    ln = np.hypot(d[:, 0], d[:, 1])[:, None]
    return np.stack([d[:, 1], -d[:, 0]], 1) / np.maximum(ln, 1e-6)


class Grid:
    def __init__(self, x0, z0, res, h):
        self.x0, self.z0, self.res, self.h = x0, z0, res, h

    def __call__(self, x, z):
        return map_coordinates(self.h, [(z - self.z0) / self.res, (x - self.x0) / self.res], order=1, mode='nearest')

    def tri(self, x, z):
        """Heights on the triangles trail.js draws (diagonal from (c+1, r) to (c, r+1)),
        so things placed on the ground sit on the mesh, not on a bilinear surface."""
        fx = np.clip((x - self.x0) / self.res, 0, self.h.shape[1] - 1.001)
        fz = np.clip((z - self.z0) / self.res, 0, self.h.shape[0] - 1.001)
        c, r = fx.astype(int), fz.astype(int)
        tx, tz = fx - c, fz - r
        ha, hb, hd, he = self.h[r, c], self.h[r, c + 1], self.h[r + 1, c], self.h[r + 1, c + 1]
        first = tx + tz <= 1
        return np.where(first, ha + (hb - ha) * tx + (hd - ha) * tz,
                        he + (hd - he) * (1 - tx) + (hb - he) * (1 - tz))

    def slope(self):
        gz, gx = np.gradient(self.h, self.res)
        return np.hypot(gx, gz)


class ImageSampler:
    def __init__(self, x0, z0, res, rgb):
        self.x0, self.z0, self.res, self.rgb = x0, z0, res, rgb

    def __call__(self, x, z):
        c = np.clip(((x - self.x0) / self.res).astype(int), 0, self.rgb.shape[1] - 1)
        r = np.clip(((z - self.z0) / self.res).astype(int), 0, self.rgb.shape[0] - 1)
        return self.rgb[r, c]


SIDES = np.array([1.0, -1.0])  # left, right


def verge_profiles(xz, normals, road_e, grid):
    """Heights relative to the road, shape (samples, 2 sides, len(VERGE_U))."""
    U = VERGE_U
    off = SIDES[None, :, None, None] * normals[:, None, None, :] * U[None, None, :, None]
    p = xz[:, None, None, :] + off
    rel = grid(p[..., 0], p[..., 1]) - road_e[:, None, None]
    du = np.clip(U - SHOULDER, 0, None)
    lo, hi = -du * 0.9 - 0.05, du * 1.1 - 0.05     # at most ~45 degree cuts and fills
    clamped = np.clip(rel, lo, hi)
    t = smoothstep(SHOULDER, VERGE_OUT, U)
    v = clamped + (rel - clamped) * t
    v[..., U <= SHOULDER] = -0.05
    v[..., 0] = -0.08
    return gaussian_filter1d(v, 2, axis=0, mode='nearest')


def shoulder_colours(xz, normals, imgs):
    acc = np.zeros((len(xz), 2, 3))
    for u in (9.0, 11.0, 13.0):
        p = xz[:, None, :] + SIDES[None, :, None] * normals[:, None, :] * u
        acc += imgs(p[..., 0], p[..., 1])
    return gaussian_filter1d(acc / 3, 3, axis=0, mode='nearest')


def verge_at(verge, idx, side, u):
    """Interpolate verge profiles at distance u (vectorised)."""
    u = np.clip(u, VERGE_U[0], VERGE_U[-1])
    j = np.clip(np.searchsorted(VERGE_U, u) - 1, 0, len(VERGE_U) - 2)
    t = (u - VERGE_U[j]) / (VERGE_U[j + 1] - VERGE_U[j])
    prof = verge[idx, side]
    a = np.take_along_axis(prof, j[:, None], 1)[:, 0]
    b = np.take_along_axis(prof, j[:, None] + 1, 1)[:, 0]
    return a + (b - a) * t


def nearest_on_route(xz, normals, x, z, limit):
    tree = cKDTree(xz)
    dist, idx = tree.query(np.stack([x, z], 1), distance_upper_bound=limit)
    hit = np.isfinite(dist)
    idx = np.where(hit, idx, 0)
    d = np.stack([x, z], 1) - xz[idx]
    side = np.where((d * normals[idx]).sum(1) >= 0, 0, 1)
    return dist, idx, side, hit


def push_grid_under_verge(h, gx, gz, xz, normals, road_e, verge):
    flat = h.ravel().copy()
    dist, idx, side, hit = nearest_on_route(xz, normals, gx.ravel(), gz.ravel(), PUSH_OUT)
    d, i, sd = dist[hit], idx[hit], side[hit]
    # Lowest verge point over the span a grid triangle can cover, so straight
    # triangle edges stay under a curved verge.
    vmin = np.minimum.reduce([verge_at(verge, i, sd, d), verge_at(verge, i, sd, d - 6), verge_at(verge, i, sd, d - 12)])
    target = road_e[i] + vmin - 1.0
    w = 1 - smoothstep(PUSH_OUT - 8, PUSH_OUT, d)
    cur = flat[hit]
    flat[hit] = cur - w * np.maximum(0, cur - target)
    return flat.reshape(h.shape)


def water_polygons(lon0, lat0, lon1, lat1, to_xz):
    from shapely.geometry import LineString, Polygon
    from shapely.ops import polygonize, unary_union
    bb = f'({lat0},{lon0},{lat1},{lon1})'
    q = (f'[out:json][timeout:120];(way["natural"="water"]{bb};relation["natural"="water"]{bb};'
         f'way["waterway"="riverbank"]{bb};relation["waterway"="riverbank"]{bb};);out geom;')
    els = overpass_ways(q)
    xy = lambda g: [tuple(p) for p in to_xz(np.array([q['lon'] for q in g]), np.array([q['lat'] for q in g]))]
    outers, inners = [], []
    for e in els:
        if e['type'] == 'way' and 'geometry' in e and len(e['geometry']) >= 4:
            pts = xy(e['geometry'])
            if pts[0] == pts[-1]:
                outers.append(Polygon(pts).buffer(0))
        elif e['type'] == 'relation':
            o = [LineString(xy(m['geometry'])) for m in e.get('members', []) if m.get('role') == 'outer' and m.get('geometry')]
            n = [LineString(xy(m['geometry'])) for m in e.get('members', []) if m.get('role') == 'inner' and m.get('geometry')]
            outers += [p.buffer(0) for p in polygonize(o)]
            inners += [p.buffer(0) for p in polygonize(n)]
    if not outers:
        return None
    geom = unary_union(outers)
    if inners:
        geom = geom.difference(unary_union(inners))
    return geom


def water_surface(geom, gx, gz, raw, h, xz):
    """Flat water from the OSM polygons, with shores that follow the polygon edge.

    Lowering the terrain cell by cell left 8 m stair steps along the banks. Here
    the ground near the shore is set from its signed distance to the real
    shoreline: below the water just inside, a gentle bank just outside, then
    back to the DEM. The terrain triangles then cross the water level right on
    the shoreline, and the water mesh's square edges always stay under ground.
    """
    import shapely
    from scipy.ndimage import binary_dilation, binary_erosion, gaussian_filter
    shapely.prepare(geom)
    inside = shapely.contains_xy(geom, gx, gz)
    # Never flood the road.
    dist, _ = cKDTree(xz).query(np.stack([gx.ravel(), gz.ravel()], 1), distance_upper_bound=12)
    mask = inside & ~np.isfinite(dist).reshape(inside.shape)
    m = mask.astype(float)
    den = gaussian_filter(m, 3)
    level = gaussian_filter(raw * m, 3) / np.maximum(den, 1e-6) - 0.4
    BAND = 4
    band = binary_dilation(mask, iterations=BAND) & ~binary_erosion(mask, iterations=BAND) & (den > 1e-3)
    pts = shapely.points(gx[band], gz[band])
    edge = geom.boundary
    shapely.prepare(edge)
    d = shapely.distance(edge, pts)
    sd = np.where(inside[band], -d, d)
    hb, lv = h[band], level[band]
    under = np.minimum(hb, lv - np.minimum(2.5, 0.35 * -sd))      # just inside the shore
    bank = lv + 0.3 * sd                                          # just outside it
    w = smoothstep(4, BAND * 8 - 2, sd)
    # Keep low banks a hair above the water so the water's square cell edges
    # (two cells past the shore) never show; fade the floor out by the band edge.
    floor = lv + np.minimum(0.15, 0.3 * sd) - 200 * smoothstep(18, 30, sd)
    over = np.maximum(bank * (1 - w) + hb * w, floor)
    hb = np.where(sd < 0, np.where(mask[band], under, hb), over)
    h = h.copy()
    deep = mask & ~band
    h[deep] = np.minimum(h[deep], level[deep] - 2.5)
    h[band] = hb
    wide = binary_dilation(mask, iterations=2) & (den > 1e-3)
    water = np.where(wide, level, 0)
    return water, wide, h


def sea_surface(gx, gz, raw, h, xz):
    """The ocean, from the DEM's bathymetry: ground below 0 m is sea at level 0.
    The DEM crosses 0 smoothly, so the shoreline is already clean; the ground
    near sea level is dropped a little so the water meets it crisply."""
    from scipy.ndimage import binary_dilation
    dist, _ = cKDTree(xz).query(np.stack([gx.ravel(), gz.ravel()], 1), distance_upper_bound=12)
    sea = (raw < 0.0) & ~np.isfinite(dist).reshape(raw.shape)
    wet = binary_dilation(sea, iterations=2)
    h = np.where(raw < 1.5, h - 1.6 * smoothstep(1.5, -0.5, raw), h)
    return wet, h


def placements(xz, normals, road_e, verge, grid, raw_grid, imgs, water, cfg, shade_free=None):
    rng = np.random.default_rng(128)
    n = len(xz)
    reach = cfg.get('veg_reach_m', 260)
    per = int(5 * reach / 25)               # one candidate per ~25 m^2
    i = np.repeat(np.arange(n), 2 * per)
    side = np.tile(np.repeat([0, 1], per), n)
    u = rng.uniform(9, reach, len(i))
    along = rng.uniform(-2.5, 2.5, len(i))
    t = np.stack([-normals[:, 1], normals[:, 0]], 1)      # travel direction
    p = xz[i] + SIDES[side][:, None] * normals[i] * u[:, None] + t[i] * along[:, None]
    x, z = p[:, 0], p[:, 1]
    # Drop candidates closer to another part of the road (inside of bends).
    dist, ni, nside, _ = nearest_on_route(xz, normals, x, z, reach + 50)
    keep = dist > 8.5
    slope_map = raw_grid.slope()
    sl = Grid(grid.x0, grid.z0, grid.res, slope_map)(x, z)
    wet = Grid(grid.x0, grid.z0, grid.res, water)(x, z) > 0
    rgb = imgs(x, z)
    deshaded = shade_free(x, z) if shade_free is not None else None
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    lum = rgb.mean(1)
    green = np.clip((g - r + 8) / 25, 0, 1) * np.clip((150 - lum) / 60, 0, 1)
    roll = rng.random(len(x))
    p_tree = 0.35 * green ** 1.5 * (sl < 0.5)
    p_bush = (0.05 + 0.25 * green) * (sl < 0.4)
    p_rock = (0.02 + 0.12 * smoothstep(0.35, 0.8, sl)) * (sl < 0.85)   # none on cliffs: they jut out
    kind = np.full(len(x), -1)
    kind[roll < p_tree] = 1
    kind[(kind < 0) & (roll < p_tree + p_bush)] = 0
    kind[(kind < 0) & (roll < p_tree + p_bush + p_rock)] = 2
    keep &= (kind >= 0) & ~wet
    keep_idx = keep
    x, z, kind, rgb, ni, nside, dist = x[keep], z[keep], kind[keep], rgb[keep], ni[keep], nside[keep], dist[keep]
    sl = sl[keep]
    m = len(x)
    scale = np.where(kind == 1, rng.uniform(2.6, 5.5, m),
                     np.where(kind == 0, rng.uniform(0.45, 1.25, m), rng.uniform(0.35, 1.0, m) * (1 + 0.8 * np.clip(sl, 0, 1))))
    # Sit each one on the surface the TV draws, sunk by how far its footprint
    # spans downhill, so rocks on a slope don't hang over the low side.
    ground = Grid(grid.x0, grid.z0, grid.res, grid.h)
    here = Grid(grid.x0, grid.z0, grid.res, ground.slope())(x, z)
    foot = np.where(kind == 2, 1.1 * scale, np.where(kind == 0, 1.2 * scale, 0.1 * scale))
    y = np.where(dist < VERGE_OUT, road_e[ni] + verge_at(verge, ni, nside, dist), ground.tri(x, z))
    y = y - 0.15 - np.minimum(np.clip(here, 0, 1.5) * foot * 0.75, 3.0)
    # Colour: plants keep their photo colour, lifted out of shadow and with the
    # blue sky cast taken out; rocks take the de-shadowed ground colour.
    col = rgb.astype(float)
    lum = np.maximum(col.mean(1), 1)
    col = col * np.clip(80 / lum, 1, 2.2)[:, None]
    col[:, 2] = np.minimum(col[:, 2], col[:, 1] * 0.92)
    plant = np.array([92, 104, 62], float)
    col = np.where((kind == 2)[:, None], deshaded[keep_idx] if deshaded is not None else col, col * 0.7 + plant * 0.3)
    col = np.clip(col, 0, 255)
    # Ground under each one (unsunk) and its slope, for the TV's contact shadows.
    gy = y + 0.15 + np.minimum(np.clip(here, 0, 1.5) * foot * 0.75, 3.0)
    gzs, gxs = np.gradient(grid.h, grid.res)
    sx = Grid(grid.x0, grid.z0, grid.res, gxs)(x, z)
    sz = Grid(grid.x0, grid.z0, grid.res, gzs)(x, z)
    sx = np.where(dist < VERGE_OUT, 0, sx); sz = np.where(dist < VERGE_OUT, 0, sz)
    return np.stack([x, z, y, kind, scale, col[:, 0] / 255, col[:, 1] / 255, col[:, 2] / 255, ni, gy, sx, sz], 1)


# --- Bake ------------------------------------------------------------------------

def main(config_path):
    cfg = json.loads(Path(config_path).read_text())
    out = HERE.parents[1] / 'android/tv/src/main/assets/world/routes' / cfg['id']
    out.mkdir(parents=True, exist_ok=True)
    print(f"Baking {cfg['name']} -> {out}")

    ways = overpass_ways(cfg['overpass'])
    if cfg.get('ways'):
        # Where a road forks (park loops, junctions), name the OSM ways to follow.
        ways = [w for w in ways if w['id'] in set(cfg['ways'])]
    line = stitch(ways, tuple(cfg['start']))
    lon = np.array([p[0] for p in line]); lat = np.array([p[1] for p in line])
    lat0, lon0 = float(lat.mean()), float(lon.mean())
    k = math.cos(math.radians(lat0))
    to_xz = lambda lo, la: np.stack([(lo - lon0) * math.radians(1) * R_EARTH * k, -(la - lat0) * math.radians(1) * R_EARTH], -1)
    to_lonlat = lambda x, z: (lon0 + x / (math.radians(1) * R_EARTH * k), lat0 - z / (math.radians(1) * R_EARTH))

    xz, s = resample(to_xz(lon, lat), 5.0)
    keep = s <= cfg['length_km'] * 1000
    xz, s = xz[keep], s[keep]
    # Smooth the plan a little so OSM's polyline corners don't jerk the camera.
    xz = np.stack([gaussian_filter1d(xz[:, 0], 3, mode='nearest'), gaussian_filter1d(xz[:, 1], 3, mode='nearest')], 1)
    # Re-centre on the trimmed route.
    c = xz.mean(0)
    lon0, lat0 = to_lonlat(c[0], c[1])
    k = math.cos(math.radians(lat0))
    xz = xz - c
    print(f'  route {s[-1] / 1000:.1f} km, {len(s)} samples, centre {lat0:.5f},{lon0:.5f}')

    # Near corridor grid.
    pad = cfg['corridor_m']
    nres = cfg['near_res_m']
    x0, z0 = xz.min(0) - pad
    x1, z1 = xz.max(0) + pad
    nw, nh = int((x1 - x0) / nres) + 1, int((z1 - z0) / nres) + 1
    gx, gz = np.meshgrid(x0 + np.arange(nw) * nres, z0 + np.arange(nh) * nres)
    glon, glat = to_lonlat(gx, gz)
    dem = Mosaic(TERRARIUM, cfg['near_dem_zoom'], 'height')
    dem.prefetch(glon.min(), glat.min(), glon.max(), glat.max())
    near_h = dem.grid(glon, glat)
    print(f'  near grid {nw}x{nh} at {nres} m, heights {near_h.min():.0f}..{near_h.max():.0f} m')

    # Road profile: sample the DEM along the route and smooth it (~60 m window).
    rlon, rlat = to_lonlat(xz[:, 0], xz[:, 1])
    road_e = gaussian_filter1d(dem.grid(rlon, rlat), 12, mode='nearest')
    normals = left_normals(xz)
    raw = near_h.copy()

    # Near imagery: one texture, within 4096 px on the long side.
    ires = max(cfg['near_img_res_m'], max(x1 - x0, z1 - z0) / 4096)
    iw, ih = int((x1 - x0) / ires), int((z1 - z0) / ires)
    ix, iz = np.meshgrid(x0 + (np.arange(iw) + 0.5) * ires, z0 + (np.arange(ih) + 0.5) * ires)
    ilon, ilat = to_lonlat(ix, iz)
    img = Mosaic(USGS_IMG, cfg['near_img_zoom'], 'img')
    img.prefetch(ilon.min(), ilat.min(), ilon.max(), ilat.max())
    near_rgb = img.grid(ilon, ilat)
    near_lit = deshadow(near_rgb, ires)
    Image.fromarray(np.clip(near_lit, 0, 255).astype(np.uint8)).save(out / 'near_img.jpg', quality=88)
    print(f'  near imagery {iw}x{ih} at {ires:.2f} m')

    grid = Grid(x0, z0, nres, raw)
    imgs = ImageSampler(x0, z0, ires, near_rgb)
    lit_imgs = ImageSampler(x0, z0, ires, near_lit)

    # Verge: the ground beside the road, sampled finely across (VERGE_U) so it can
    # never cut into the road the way 8 m terrain triangles can.
    verge = verge_profiles(xz, normals, road_e, grid)
    verge_col = shoulder_colours(xz, normals, lit_imgs)

    # Water from OpenStreetMap: a flat surface, with the terrain shaped beneath it.
    water = np.zeros_like(near_h)
    wet = np.zeros(near_h.shape, bool)
    wpoly = water_polygons(glon.min(), glat.min(), glon.max(), glat.max(), to_xz)
    if wpoly is not None:
        water, wet, near_h = water_surface(wpoly, gx, gz, raw, near_h, xz)
    if cfg.get('sea'):
        sea_wet, near_h = sea_surface(gx, gz, raw, near_h, xz)
        water = np.where(sea_wet & ~wet, 0.0, water)
        wet |= sea_wet
    print(f'  water cells {wet.sum()}')

    # Push the terrain grid below the verge so it never pokes through (after the
    # banks are shaped, which can raise ground near the road).
    near_h = push_grid_under_verge(near_h, gx, gz, xz, normals, road_e, verge)

    # Vegetation and boulders, placed from imagery colour and slope.
    veg = placements(xz, normals, road_e, verge, Grid(x0, z0, nres, near_h), grid, imgs, wet.astype(float), cfg, lit_imgs)
    print(f'  placements: bushes {(veg[:, 3] == 0).sum()}, trees {(veg[:, 3] == 1).sum()}, boulders {(veg[:, 3] == 2).sum()}')

    (out / 'verge.bin').write_bytes(np.clip(np.round(verge * 10), -32000, 32000).astype('<i2').tobytes())
    (out / 'verge_col.bin').write_bytes(verge_col.astype(np.uint8).tobytes())
    (out / 'water.bin').write_bytes(np.where(wet, np.clip(np.round(water * 10) + 10000, 1, 65535), 0).astype('<u2').tobytes())
    (out / 'veg.bin').write_bytes(veg.astype('<f4').tobytes())

    # Far square for the horizon.
    half_far = cfg['far_half_km'] * 1000
    fres = cfg['far_res_m']
    fn = int(2 * half_far / fres) + 1
    fx, fz = np.meshgrid(-half_far + np.arange(fn) * fres, -half_far + np.arange(fn) * fres)
    flon, flat_ = to_lonlat(fx, fz)
    fdem = Mosaic(TERRARIUM, cfg['far_dem_zoom'], 'height')
    fdem.prefetch(flon.min(), flat_.min(), flon.max(), flat_.max())
    far_h = fdem.grid(flon, flat_)
    if cfg.get('sea'):
        far_h = np.maximum(far_h, 0.0)     # the sea's flat surface, not its floor
    fiw = cfg['far_img_px']
    fix, fiz = np.meshgrid(-half_far + (np.arange(fiw) + 0.5) * (2 * half_far / fiw), -half_far + (np.arange(fiw) + 0.5) * (2 * half_far / fiw))
    filon, filat = to_lonlat(fix, fiz)
    fimg = Mosaic(USGS_IMG, cfg['far_img_zoom'], 'img')
    fimg.prefetch(filon.min(), filat.min(), filon.max(), filat.max())
    far_rgb = deshadow(fimg.grid(filon, filat), 2 * half_far / fiw)
    if cfg.get('sea'):
        # Imagery stops a few km offshore (black); paint the open sea its own colour.
        fh = far_h[np.ix_(np.linspace(0, far_h.shape[0] - 1, far_rgb.shape[0]).round().astype(int),
                          np.linspace(0, far_h.shape[1] - 1, far_rgb.shape[1]).round().astype(int))]
        lum = far_rgb.mean(-1)
        sea = fh <= 0.5
        nodata = sea & (lum < 12)
        if (sea & ~nodata).any():
            far_rgb[nodata] = np.median(far_rgb[sea & ~nodata], axis=0)
            print(f'  filled {nodata.mean() * 100:.0f}% of far imagery as open sea')
    Image.fromarray(np.clip(far_rgb, 0, 255).astype(np.uint8)).save(out / 'far_img.jpg', quality=85)
    print(f'  far grid {fn}x{fn} at {fres} m, imagery {fiw} px')

    def write_heights(name, h):
        enc = np.clip(np.round(h * 10) + 10000, 0, 65535).astype('<u2')
        (out / name).write_bytes(enc.tobytes())

    write_heights('near_height.bin', near_h)
    write_heights('far_height.bin', far_h)

    route = {
        'id': cfg['id'],
        'name': cfg['name'],
        'origin': {'lat': lat0, 'lon': lon0},
        'step': 5.0,
        'length': float(s[-1]),
        'points': [[round(float(a), 2), round(float(b), 2), round(float(e), 2)] for (a, b), e in zip(xz, road_e)],
        'near': {'x0': float(x0), 'z0': float(z0), 'res': nres, 'w': nw, 'h': nh,
                 'img': {'w': iw, 'h': ih, 'res': ires}},
        'verge': {'offsets': VERGE_U.tolist()},
        'veg': int(len(veg)),
        'veg_fields': int(veg.shape[1]),
        'far': {'x0': -half_far, 'z0': -half_far, 'res': fres, 'n': fn},
        'sun': cfg.get('sun', {'azimuth': 135, 'elevation': 40}),
        'attribution': [
            'Route: (c) OpenStreetMap contributors, ODbL',
            'Elevation: AWS Terrain Tiles (USGS 3DEP and others)',
            'Imagery: USGS The National Map (public domain)',
        ],
    }
    (out / 'route.json').write_text(json.dumps(route, separators=(',', ':')))
    sizes = {p.name: f'{p.stat().st_size / 1e6:.1f} MB' for p in sorted(out.iterdir())}
    print('  wrote', sizes)


if __name__ == '__main__':
    main(sys.argv[1])
