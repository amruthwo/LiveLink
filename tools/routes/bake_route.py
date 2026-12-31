#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Bake a real-world route into a LiveLink TV route pack.

The pack holds everything the TV needs to draw the route, so the device only renders:

  route.json        centreline every 5 m (x, z, elevation), extents, attribution
  near_height.bin   uint16 heights (decimetres + 10000) for the corridor, road burned in
  near_img.jpg      aerial imagery for the corridor
  far_height.bin    uint16 heights for an ~80 km square, for the horizon
  far_img.jpg       imagery for the far square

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


# --- Bake ------------------------------------------------------------------------

def main(config_path):
    cfg = json.loads(Path(config_path).read_text())
    out = HERE.parents[1] / 'android/tv/src/main/assets/world/routes' / cfg['id']
    out.mkdir(parents=True, exist_ok=True)
    print(f"Baking {cfg['name']} -> {out}")

    ways = overpass_ways(cfg['overpass'])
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

    # Road profile: sample the DEM along the route, smooth it, cap the grade.
    rlon, rlat = to_lonlat(xz[:, 0], xz[:, 1])
    road_e = dem.grid(rlon, rlat)
    road_e = gaussian_filter1d(road_e, 12, mode='nearest')  # ~60 m window
    # Burn the road into the near DEM: flat at road height within half width,
    # blended back to the terrain over the shoulder.
    half, blend = cfg['road_half_width_m'], cfg['road_blend_m']
    tree = cKDTree(xz)
    dist, idx = tree.query(np.stack([gx.ravel(), gz.ravel()], 1), distance_upper_bound=half + blend + 5)
    hit = np.isfinite(dist)
    flat = near_h.ravel()
    t = np.clip((dist[hit] - half) / blend, 0, 1)
    t = t * t * (3 - 2 * t)
    flat[hit] = road_e[idx[hit]] - 0.15 + (flat[hit] - road_e[idx[hit]] + 0.15) * t
    near_h = flat.reshape(nh, nw)

    # Near imagery.
    # One texture: keep it within 4096 px on the long side.
    ires = max(cfg['near_img_res_m'], max(x1 - x0, z1 - z0) / 4096)
    iw, ih = int((x1 - x0) / ires), int((z1 - z0) / ires)
    ix, iz = np.meshgrid(x0 + (np.arange(iw) + 0.5) * ires, z0 + (np.arange(ih) + 0.5) * ires)
    ilon, ilat = to_lonlat(ix, iz)
    img = Mosaic(USGS_IMG, cfg['near_img_zoom'], 'img')
    img.prefetch(ilon.min(), ilat.min(), ilon.max(), ilat.max())
    near_rgb = img.grid(ilon, ilat)
    Image.fromarray(np.clip(near_rgb, 0, 255).astype(np.uint8)).save(out / 'near_img.jpg', quality=88)
    print(f'  near imagery {iw}x{ih} at {ires} m')

    # Far square for the horizon.
    half_far = cfg['far_half_km'] * 1000
    fres = cfg['far_res_m']
    fn = int(2 * half_far / fres) + 1
    fx, fz = np.meshgrid(-half_far + np.arange(fn) * fres, -half_far + np.arange(fn) * fres)
    flon, flat_ = to_lonlat(fx, fz)
    fdem = Mosaic(TERRARIUM, cfg['far_dem_zoom'], 'height')
    fdem.prefetch(flon.min(), flat_.min(), flon.max(), flat_.max())
    far_h = fdem.grid(flon, flat_)
    fiw = cfg['far_img_px']
    fix, fiz = np.meshgrid(-half_far + (np.arange(fiw) + 0.5) * (2 * half_far / fiw), -half_far + (np.arange(fiw) + 0.5) * (2 * half_far / fiw))
    filon, filat = to_lonlat(fix, fiz)
    fimg = Mosaic(USGS_IMG, cfg['far_img_zoom'], 'img')
    fimg.prefetch(filon.min(), filat.min(), filon.max(), filat.max())
    far_rgb = fimg.grid(filon, filat)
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
