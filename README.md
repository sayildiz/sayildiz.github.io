# sayildiz.github.io

Personal site for [sametyildiz.dev](https://sametyildiz.dev), published with GitHub Pages.

## What's here

- `index.html` + `styles.css` — homepage. The name and drifting glyph field are
  drawn on a `<canvas>`; the markup stays readable without JavaScript. Holding
  the mouse still for two seconds grows a droplet that sticks to the cursor and
  refracts whatever is under it (magnified in the middle, bending and compressing
  text around the curved rim). Touching a side pane makes the drop cling to
  the glass: while tethered to the cursor you can guide it up and down the wall,
  move the cursor away to peel it smoothly back off, or click (or release a held
  drag) to let go — it then rolls down under near-normal gravity with the tail
  stretching and bulb wobbling until it splashes at the floor. Free drops that
  hit a wall on their own cling and roll too; press one to peel it off or click
  it to drop it. A hard fling into a wall, the ceiling, the floor, or a down/side
  slam bursts the drop into a directional splash — spray fans out from the impact
  normal, inherits sideways momentum along the surface, then falls and drains
  toward the bottom centre like a burst droplet. Gentle wall contact still
  clings and rolls instead. The water is transparent WebGL-rendered glass with
  glossy lit rims, soft body sheen, violet caustic bounce and a faint halo
  readable even on the black background.
- `playground/` — a Three.js scene with rigged SpongeBob and Patrick models.
- `fonts/` — self-hosted JetBrains Mono (no external font requests).
- `404.html`, `favicon.svg`, `robots.txt`, `sitemap.xml` — site plumbing.
- `boxcut/` and `caffeine/` are **not** committed. The deploy workflow builds
  them from their own repositories (`sayildiz/boxcut`, `sayildiz/caffeine-tracker`)
  and copies them into the published site.
- `deeper-ascent/` is **not** committed. Its release workflow in
  `sayildiz/deeper-ascent` builds the WebAssembly bundle and force-pushes it to the
  `deeper-ascent-dist` branch of this repo, then dispatches `deeper-ascent-updated`
  to trigger this site's deploy workflow, which copies it into `_site/deeper-ascent/`.

## Local preview

Any static file server works:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

`boxcut/` and `caffeine/` will 404 locally unless you build those repos into
those folders (both are gitignored). The playground loads Three.js from
`cdn.jsdelivr.net`, so it needs network access.

## Deploy

Push to `main`, or run the **Deploy site** workflow manually. The workflow:

1. checks out this repo plus the `boxcut` and `caffeine-tracker` repos,
2. builds both with Bun,
3. checks out the latest `deeper-ascent-dist` branch build, if present,
4. assembles `_site/` from this repo and the three builds,
5. publishes `_site/` to GitHub Pages.

## Contact and spam

Keep the address out of `<script>` blocks, including the JSON-LD. Cloudflare
Email Address Obfuscation rewrites emails in page text and `<a href>`, but not
inside `<script>` or `<noscript>`. The domain uses Cloudflare Email Routing, so
prefer a rotatable alias (for example `hello@`) over a primary inbox.

## Editing notes

- The canvas measures the real `<h1 id="name">`, so keep that element in the
  normal document flow — don't position it absolutely or hide it from layout.
- Type sizes are in `rem`, and the name is measured in JetBrains Mono. Keep the
  `@font-face` and the font preload in `index.html` in sync.
- New animation should honour `prefers-reduced-motion`, as the homepage and
  playground already do. The droplet is mouse/pen only and is disabled there.
- The droplet lens refracts a clone of `main.wrap` plus a live mirror of the
  `#ascii` canvas. If page content moves outside `main.wrap`, add it to the
  lens snapshot in `buildLens()`; cross-origin iframes are cloned and loaded
  lazily when the drop gets close. `.drop-warp` applies the inline SVG filter
  `#drop-refract`: `updateRefractMap()` builds a small radial displacement map
  from `rayRadii()` (smoothed 320-direction ray distances to the polygon) so the
  centre matches the 1.6× lens while the rim samples outward to meet the live
  page exactly — that's what bends text like a curved surface without a hard
  zoom cut. The map is centred on the polygon centroid `cx/cy`, and `.drop-stage`
  is padded by `(MAG - 1) * maxR` so the filter box contains the outer sample
  sweep. Radial displacement is continuous across the rim (`min(1, u*u)`), so
  don't re-add a hard `u < 1` zero cutoff or rim text will shred.
- The stuck drop's outline comes from `pointerShape()`: a classic teardrop with a
  tapered apex at the cursor and a slightly narrowed bulb base. It softly squashes
  against window edges (falling back to the bulb blob when wall clamping pulls the
  bulb around the cursor), then passes the ring through `relaxRing()`: uniform
  resampling, neighbour-coupled smoothing, shoelace area pressure and soft wall
  push-back. The relaxed polygon feeds the `.drop-stage` clip, glass and lens
  bounds. If you change the outline, keep `ex`/`ey`, `cx`/`cy`, `minX/maxX` and
  the local bulb basis in sync. Glass highlights are clipped inner strokes of the
  same deformed path shifted toward or away from the light, plus a soft caustic
  bloom opposite the highlight and a tightened specular oval + hot dot, so they
  bend with wall contact instead of being fixed arcs.
- Wall-clinging drops use a separate `'stuck'` state. `stuckGeom()` builds a
  teardrop tail hugging the pane with a bulb bulging into the page, flattened by
  the same `relaxRing()`. A drop that arrives from the cursor sets `wallTether`:
  `stepDrop()` springs it to the cursor along the wall (`WALL_TETHER_K/C`,
  preserving the cursor-to-bulb offset in `wallTetherY`). The tail leans toward
  the cursor as it pulls away, and the drop peels when the cursor passes
  `wallPeelX`; releasing the click clears the tether. Untethered drops accelerate
  down the pane under near-free-fall gravity (`WALL_G = FLY_G * .94`, light
  `WALL_DRAG`, `WALL_MAX_V`) until the floor triggers `splashDrop()`. Pressing a
  rolling drop pins it (`pointerDown && grab`) so `peelFromWall()` can lift it
  off continuously from its current bulb position; `snapCool` briefly suppresses
  flick-snapping while the peeled drop catches up to the cursor, and the attached
  spring only pulls when the neck is taut (never pushes the bulb away).
  `stickToWall()` / `dropFromWall()` handle gentle arrivals and click-to-fall.
  Keeping the tail/bulb bounds in `stuckGeom()` consistent with the floor check
  in `stepDrop()` matters if `MAX_R` or the taper changes. A free drop hitting a
  side wall at normal speed ≥ `WALL_SPLASH_SPEED` bursts instead of sticking;
  the floor and ceiling always burst a flying drop, and a still-attached drop
  slammed into an edge at ≥ `SLAM_SPEED` bursts on contact. `burstDrop()` hides
  the lens, clears the drop state and calls `splashDrop(surface, cx, cy, vx, vy, r)`
  with `'floor' | 'ceiling' | 'left' | 'right'`: the surface normal is the spray
  axis and the tangent carries the incoming velocity, with spawn velocities
  biased along the travel direction. Particles bounce off the ceiling as well as
  walls/floor before draining.
- Splash droplets from any surface are stepped in `stepParticles()` and drawn by `renderFluid()`:
  an additive density pass into a WebGL framebuffer, then a water-surface shader
  whose centre stays fully transparent — only glass-style highlights are painted:
  crisp lit rim, shifted inner sheen arc, hot glint, violet caustic bounce,
  broad translucent gloss bands on the lit/shadow flanks (`litGlow` / `shadeGlow`
  via offset density samples), moving caustic shimmer, and a faint outer halo so
  the water reads on the black background without hiding the page or glyphs
  beneath. `#droplet-fluid` adds a soft drop-shadow bloom. When WebGL is
  unavailable, `drawGlints()` paints the same translucent rim, specular oval,
  hot dot and violet bounce per droplet on `#droplet`; `#droplet-goo` stays
  hidden.
