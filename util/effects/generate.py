"""Regenerate the avatar effect textures referenced by out.json's TextureEffectConfigs.

The originals were never archived, so these are procedural stand-ins inferred from each
config's Name and Vfx parameters:

- `*_masks.png`: RGBA, one tileable greyscale layer per channel. R/G/B/A feed Vfx1..Vfx4,
  which each scroll and tile (ST) their channel independently, so every layer must wrap
  seamlessly.
- `*_lut.png`: a horizontal colour ramp the summed mask value is looked up in; dark at
  the left so empty mask areas add nothing, white-hot at the right.

Usage: python generate.py [out.json] [outdir]
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

SIZE = 512
LUT_W, LUT_H = 256, 16
ALPHA = 0.9  # LUT opacity


# --- tileable primitives -------------------------------------------------------------

def norm(a):
	a = a - a.min()
	m = a.max()
	return a / m if m > 0 else a


def spectral_noise(rng, beta=2.0, fx=1.0, fy=1.0, lo=1.0, hi=None):
	"""Periodic fBm: white noise shaped by a 1/f^beta spectrum. fx/fy stretch it."""
	white = rng.standard_normal((SIZE, SIZE))
	ky = np.fft.fftfreq(SIZE)[:, None] * SIZE / fy
	kx = np.fft.fftfreq(SIZE)[None, :] * SIZE / fx
	k = np.sqrt(kx * kx + ky * ky)
	k[0, 0] = 1
	amp = 1.0 / k ** (beta / 2)
	amp[k < lo] = 0
	if hi:
		amp[k > hi] = 0
	return norm(np.real(np.fft.ifft2(np.fft.fft2(white) * amp)))


def ridged(n, sharp=4.0):
	return norm((1 - np.abs(n * 2 - 1)) ** sharp)


def sample_wrap(img, x, y):
	"""Bilinear sample with wraparound."""
	x0 = np.floor(x).astype(int)
	y0 = np.floor(y).astype(int)
	fx, fy = x - x0, y - y0
	x0 %= SIZE
	y0 %= SIZE
	x1, y1 = (x0 + 1) % SIZE, (y0 + 1) % SIZE
	return (
		img[y0, x0] * (1 - fx) * (1 - fy)
		+ img[y0, x1] * fx * (1 - fy)
		+ img[y1, x0] * (1 - fx) * fy
		+ img[y1, x1] * fx * fy
	)


def warp(rng, img, strength=40.0, beta=3.0):
	wx = spectral_noise(rng, beta) * 2 - 1
	wy = spectral_noise(rng, beta) * 2 - 1
	yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(float)
	return sample_wrap(img, xx + wx * strength, yy + wy * strength)


def voronoi(rng, cells, edges=False):
	"""Tileable Worley noise: F1 distance, or F2-F1 for cell edges."""
	pts = rng.random((cells, 2)) * SIZE
	yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(float)
	d1 = np.full((SIZE, SIZE), np.inf)
	d2 = np.full((SIZE, SIZE), np.inf)
	for px, py in pts:
		dx = np.abs(xx - px)
		dy = np.abs(yy - py)
		dx = np.minimum(dx, SIZE - dx)
		dy = np.minimum(dy, SIZE - dy)
		d = np.sqrt(dx * dx + dy * dy)
		d2 = np.where(d < d1, d1, np.minimum(d2, d))
		d1 = np.minimum(d1, d)
	return norm(d2 - d1) if edges else norm(d1)


def dots(rng, count, rmin, rmax, soft=True):
	"""Tileable field of glowing points (stars, embers)."""
	out = np.zeros((SIZE, SIZE))
	yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(float)
	for _ in range(count):
		px, py = rng.random(2) * SIZE
		r = rng.uniform(rmin, rmax)
		dx = np.abs(xx - px)
		dy = np.abs(yy - py)
		d = np.sqrt(np.minimum(dx, SIZE - dx) ** 2 + np.minimum(dy, SIZE - dy) ** 2)
		b = rng.uniform(0.4, 1.0)
		out = np.maximum(out, b * (np.exp(-((d / r) ** 2)) if soft else (d < r)))
	return out


def glyphs(rng, per_row=4):
	"""Tileable grid of rune-like sigils drawn from random strokes."""
	img = Image.new("L", (SIZE, SIZE), 0)
	draw = ImageDraw.Draw(img)
	cell = SIZE // per_row
	for gy in range(per_row):
		for gx in range(per_row):
			cx = gx * cell + cell / 2 + rng.uniform(-cell * 0.1, cell * 0.1)
			cy = gy * cell + cell / 2 + rng.uniform(-cell * 0.1, cell * 0.1)
			r = cell * 0.3
			draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=255, width=3)
			nodes = [(cx + np.cos(a) * r * 0.75, cy + np.sin(a) * r * 0.75)
				for a in np.linspace(0, 2 * np.pi, 6, endpoint=False) + rng.uniform(0, 1)]
			for _ in range(rng.integers(3, 6)):
				a, b = rng.choice(len(nodes), 2, replace=False)
				draw.line((nodes[a], nodes[b]), fill=255, width=3)
			draw.ellipse((cx - 4, cy - 4, cx + 4, cy + 4), fill=255)
	a = np.asarray(img, dtype=float) / 255
	# soft glow halo around the strokes (blur via FFT, wraps for free)
	k = np.fft.fftfreq(SIZE)
	g = np.exp(-(k[:, None] ** 2 + k[None, :] ** 2) * (SIZE * 0.012) ** 2 * 40)
	halo = norm(np.real(np.fft.ifft2(np.fft.fft2(a) * g)))
	return np.clip(a * 0.8 + halo * 0.6, 0, 1)


# --- per-family masks (R,G,B,A = Vfx1..Vfx4) ------------------------------------------

def fire(rng):
	# Tall flame tongues (stretched vertically), turbulent body, ember sparks, base glow.
	tongues = norm(spectral_noise(rng, 2.6, fx=4, fy=1) ** 2.2)
	body = norm(warp(rng, spectral_noise(rng, 2.8), 30) ** 1.6)
	embers = dots(rng, 70, 1.5, 4)
	glow = spectral_noise(rng, 3.5, lo=1, hi=6)
	return tongues, body, embers, glow


def galaxy(rng):
	# Starfield (tiled 5x in config), nebula clouds, wispy dust lanes, spare sparkles.
	stars = np.clip(dots(rng, 40, 0.8, 2.5) + dots(rng, 6, 3, 6) * 0.7, 0, 1)
	nebula = norm(warp(rng, spectral_noise(rng, 2.6), 50) ** 2)
	wisps = ridged(warp(rng, spectral_noise(rng, 3.2, hi=24), 60), 8)
	sparkle = dots(rng, 25, 1, 3)
	return stars, nebula, wisps, sparkle


def lightning(rng):
	# Crackling cell-edge network, forked ridged bolts, finer bolts, soft charge glow.
	cracks = norm(np.clip(1 - voronoi(rng, 24, edges=True) * 6, 0, 1) ** 2)
	cracks = warp(rng, cracks, 12, beta=1.8)
	bolts = ridged(warp(rng, spectral_noise(rng, 3.0, hi=20), 25, beta=2.2), 24)
	fine = ridged(warp(rng, spectral_noise(rng, 3.0, hi=40), 10, beta=2.0), 30)
	charge = spectral_noise(rng, 3.0)
	return cracks, bolts, fine, charge


def sigil(rng):
	# Drifting haze, twisting vines/roots, static leafy cells, scrolling rune sigils.
	haze = spectral_noise(rng, 2.4)
	vines = ridged(warp(rng, spectral_noise(rng, 3.2, fx=2.5, fy=1, hi=20), 45), 16)
	leaves = norm(1 - voronoi(rng, 18)) ** 3
	runes = glyphs(rng)
	return haze, vines, leaves, runes


def prototype(rng):
	return (spectral_noise(rng, 2.0), ridged(spectral_noise(rng, 3.0, hi=24), 12),
		dots(rng, 50, 1, 3), spectral_noise(rng, 3.0))


FAMILIES = {"Fire": fire, "Galaxy": galaxy, "Lightning": lightning, "Sigil": sigil}


def family_of(name):
	for key, fn in FAMILIES.items():
		if key in name:
			return fn
	return prototype


# --- LUTs ------------------------------------------------------------------------------

# (shadow, mid, highlight) per colour word in the Name.
PALETTES = {
	"Blue": ((0.0, 0.05, 0.25), (0.1, 0.45, 1.0), (0.75, 0.95, 1.0)),
	"Purple": ((0.12, 0.0, 0.25), (0.6, 0.15, 1.0), (0.95, 0.8, 1.0)),
	"Orange": ((0.3, 0.03, 0.0), (1.0, 0.45, 0.05), (1.0, 0.95, 0.6)),
	"Green": ((0.0, 0.18, 0.04), (0.25, 0.95, 0.2), (0.88, 1.0, 0.7)),
	"Yellow": ((0.25, 0.12, 0.0), (1.0, 0.8, 0.1), (1.0, 1.0, 0.85)),
}
PRISMATIC = [(0.0, (0, 0, 0)), (0.2, (0.6, 0, 1)), (0.4, (0, 0.5, 1)), (0.6, (0, 1, 0.4)),
	(0.8, (1, 0.8, 0)), (1.0, (1, 1, 1))]


def palette_of(name):
	for key, p in PALETTES.items():
		if key in name:
			shadow, mid, hi = p
			return [(0.0, (0, 0, 0)), (0.25, shadow), (0.65, mid), (1.0, hi)]
	return PRISMATIC


def make_lut(stops):
	t = np.linspace(0, 1, LUT_W)
	xs = [s[0] for s in stops]
	rgb = np.stack([np.interp(t, xs, [s[1][c] for s in stops]) for c in range(3)], -1)
	# Near-opaque everywhere: a ramp starting at 0 left the effect barely visible in-game.
	alpha = np.full((LUT_W, 1), ALPHA)
	row = np.concatenate([rgb, alpha], -1)
	return (np.repeat(row[None], LUT_H, 0) * 255).round().astype(np.uint8)


# --- preview ---------------------------------------------------------------------------

def preview(cfg, mask, lut):
	"""Approximate the shader at t=0: tiled channels weighted by intensity, through the LUT."""
	yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(float) / SIZE
	acc = np.zeros((SIZE, SIZE))
	for i in range(4):
		v = cfg[f"Vfx{i + 1}"]
		st = v["ST"]
		u = (xx * st["X"] + st["Z"]) * SIZE
		w = (yy * st["Y"] + st["W"]) * SIZE
		acc += sample_wrap(mask[..., i] / 255, u, w) * v["ColorIntensity"] * v["AlphaIntensity"]
	acc = np.clip(acc / max(acc.max(), 1e-6), 0, 1)
	col = lut[0, (acc * (LUT_W - 1)).astype(int), :3]
	return col


def main():
	src = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("out.json"))
	out = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).with_name("textures"))
	(out / "preview").mkdir(parents=True, exist_ok=True)
	configs = json.loads(src.read_text())["TextureEffectConfigs"]
	for cfg in configs:
		# Seed from the config Id so reruns reproduce the same textures.
		rng = np.random.default_rng(int(cfg["Id"].replace("-", ""), 16))
		layers = family_of(cfg["Name"])(rng)
		mask = (np.stack([norm(c) for c in layers], -1) * 255).round().astype(np.uint8)
		lut = make_lut(palette_of(cfg["Name"]))
		Image.fromarray(mask, "RGBA").save(out / cfg["MaskTextureName"])
		Image.fromarray(lut, "RGBA").save(out / cfg["LUTTextureName"])

		# contact sheet: 4 channels | composite, LUT strip underneath
		tile = 256
		sheet = Image.new("RGB", (tile * 5, tile + 32), (20, 20, 20))
		for i in range(4):
			sheet.paste(Image.fromarray(mask[..., i]).resize((tile, tile)), (i * tile, 0))
		sheet.paste(Image.fromarray(preview(cfg, mask, lut)).resize((tile, tile)), (4 * tile, 0))
		sheet.paste(Image.fromarray(lut[..., :3]).resize((tile * 5, 32)), (0, tile))
		sheet.save(out / "preview" / f"{cfg['Name']}.png")
		print(f"{cfg['Name']:28} {cfg['MaskTextureName']}  {cfg['LUTTextureName']}")


if __name__ == "__main__":
	main()
