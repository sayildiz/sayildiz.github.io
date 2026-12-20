# sayildiz.github.io

Personal site for [sametyildiz.dev](https://sametyildiz.dev), published with GitHub Pages.

## What's here

- `index.html` + `styles.css` — homepage. The name and drifting glyph field are
  drawn on a `<canvas>`; the markup stays readable without JavaScript.
- `droplet.js` + `droplet.css` — optional interactive water droplet lens. Fully
  self-contained: `droplet.js` injects its stylesheet link and DOM nodes and
  hooks into the page's pointer/resize/scroll/visibility events. `index.html`
  only loads it with one `<script src="./droplet.js"></script>` tag; removing
  that tag (and optionally the two files) removes the whole feature without
  touching the rest of the site.
- `playground/` — a Three.js scene with rigged SpongeBob and Patrick models.
- `fonts/` — self-hosted JetBrains Mono (no external font requests).
- `404.html`, `robots.txt`, `sitemap.xml`, and the favicon/app icon set
  (`favicon.ico`, `favicon-16x16.png`, `favicon-32x32.png`,
  `apple-touch-icon.png`, `android-chrome-192x192.png`,
  `android-chrome-512x512.png`, `site.webmanifest`) — site plumbing.
- `boxcut/` and `caffeine/` are **not** committed. The deploy workflow builds
  them from their own repositories (`sayildiz/boxcut`, `sayildiz/caffeine-tracker`)
  and copies them into the published site.
- `deeper-ascent/` is **not** committed. Its release workflow in
  `sayildiz/deeper-ascent` builds the WebAssembly bundle and force-pushes it to the
  `deeper-ascent-dist` branch of this repo, then dispatches `deeper-ascent-updated`
  to trigger this site's deploy workflow, which copies it into `_site/deeper-ascent/`.

## Water droplet lens (optional)

Holding the mouse still for two seconds grows a glassy teardrop that sticks to
the cursor and refracts/magnifies whatever is under it. Drag it to a side pane
to make it cling: guide it along the wall, pull away to stretch a liquid bridge
that pinches off (leaving a residual blob on the pane while a smaller teardrop
snaps back onto the cursor), or click/release to let it fall and splash. Free
drops roll down walls, fling into directional burst splashes on walls, floor,
ceiling and edges, and splash droplets refract/magnify page content and the
keyboard iframe on WebKit via compositor clone lenses. Mouse/pen only (touch is
intentionally ignored) and disabled under `prefers-reduced-motion`.

To remove the feature: delete `droplet.js` and `droplet.css`, and remove the
`<!-- Water-droplet lens ... -->` + `<script src="./droplet.js"></script>`
lines at the bottom of `index.html`.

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
  playground already do.
