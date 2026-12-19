/* ---------------------------------------------------------------------------
   Interactive water droplet lens (press-and-hold, wall cling + liquid bridge,
   direction splashes, splash refraction).
   Optional feature: to remove it, delete droplet.js + droplet.css and the
   <script src="./droplet.js"></script> tag in index.html.
   It injects its own CSS link and DOM nodes and hooks into the site's
   pointer/resize/scroll/visibility events without touching the base script.
--------------------------------------------------------------------------- */
(function loadDropletStyles() {
  if (document.querySelector('link[data-droplet-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  const src = document.currentScript && document.currentScript.src;
  link.href = new URL('droplet.css', src || location.href).href;
  link.dataset.dropletCss = '';
  document.head.appendChild(link);
})();

(function injectDropletDom() {
  if (document.getElementById('droplet')) return;
  const markup = `
    <svg class="drop-defs" aria-hidden="true" focusable="false">
      <defs>
        <filter id="drop-refract" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1">
          <feImage id="drop-refract-map" x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="map"/>
          <feDisplacementMap id="drop-refract-warp" in="SourceGraphic" in2="map" scale="0" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
        <filter id="splash-refract" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1">
          <feImage id="splash-refract-map" x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="map"/>
          <feDisplacementMap id="splash-refract-warp" in="SourceGraphic" in2="map" scale="0" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
      </defs>
    </svg>
    <div class="drop-lens" id="droplet-lens" aria-hidden="true" inert hidden>
      <div class="drop-stage" id="droplet-stage">
        <div class="drop-warp" id="droplet-warp">
          <div class="drop-source" id="droplet-source"></div>
        </div>
      </div>
    </div>
    <canvas id="droplet-goo" aria-hidden="true" hidden></canvas>
    <canvas id="droplet-fluid" aria-hidden="true" hidden></canvas>
    <canvas id="droplet" aria-hidden="true" hidden></canvas>`;
  const ascii = document.getElementById('ascii');
  if (ascii) ascii.insertAdjacentHTML('afterend', markup);
  else document.body.insertAdjacentHTML('beforeend', markup);
})();

/* ---------- droplet lens ---------- */
const HOLD_MS = 2000;
const HOLD_DELAY = 160;
const HOLD_MOVE = 7;
const GRAB_MOVE = 5;
const MAX_R = 62;
const GROW_MS = 760;
const NECK = 26;
const MAG = 1.6;
const SPLASH_MAG = 2.0;      // magnification through each splash droplet
const SPLASH_BLOB_R = 2.45;  // particle radius → rendered water-blob radius
const WEBKIT_NO_FEIMAGE = /AppleWebKit\//.test(navigator.userAgent) &&
  !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(navigator.userAgent);
const SPRING_K = 190;      // neck stiffness per unit mass
const SPRING_CX = 3.2;     // horizontal damping relative to the cursor
const SPRING_CY = 2.4;     // vertical damping in world space
const HANG_G = 1500;       // gravity pulling the drop into a pendulum
const SNAP_SPEED = 1200;   // cursor speed that tears the neck (px/s)
const SNAP_STRETCH = 34;   // extra neck length that tears it (px)
const WOBBLE_K = 190;
const WOBBLE_C = 9.5;
const FLY_G = 1850;
const P_G = 1700;
const P_BOUNCE = .16;
const WALL_BOUNCE = .42;
const WALL_SPLASH_SPEED = 340; // normal impact speed that bursts a flung drop on a side wall
const SLAM_SPEED = 950;        // cursor speed that splashes a still-attached drop into an edge
const DRAIN_PULL = 3.4;
const DRAIN_FRICTION = 1.6;
const WALL_MARGIN = 1.5;   // keep the water inside the viewport edge
const WALL_SQUASH = .3;    // max analytic squash before the ring relaxes it against a wall
const WALL_G = FLY_G * .94; // near free-fall gravity along a vertical pane
const WALL_DRAG = .16;      // gentle thin-film drag while rolling
const WALL_MAX_V = 2200;    // safety cap, almost free-fall speed
const WALL_TETHER_K = 320;  // cursor-tethered cling stiffness
const WALL_TETHER_C = 26;   // cursor-tethered cling damping
const TAU = Math.PI * 2;
const neckRest = r => Math.max(1.5, NECK + r * .92 - HANG_G / SPRING_K);

const fx = document.getElementById('droplet');
const fxCtx = fx.getContext('2d');
const lensEl = document.getElementById('droplet-lens');
const stageEl = document.getElementById('droplet-stage');
const warpEl = document.getElementById('droplet-warp');
const sourceEl = document.getElementById('droplet-source');
const refractFilter = document.getElementById('drop-refract');
const refractMapEl = document.getElementById('drop-refract-map');
const refractWarpEl = document.getElementById('drop-refract-warp');
const warpCanvas = document.createElement('canvas');
const warpCtx = warpCanvas.getContext('2d');
const pageEl = document.querySelector('main.wrap');
const splashFilterEl = document.getElementById('splash-refract');
const splashMapEl = document.getElementById('splash-refract-map');
const splashWarpEl = document.getElementById('splash-refract-warp');
const splashMapCanvas = document.createElement('canvas');
const splashMapCtx = splashMapCanvas.getContext('2d');
let splashMapImg = null;
let splashFilterOn = false;
let splashSumW = null, splashSumX = null, splashSumY = null;
let splashPrevTouched = [], splashCurTouched = [];
let splashMapW = 0, splashMapH = 0;
let splashClones = null;
const SPLASH_LENS_SLOTS = 3;
const SPLASH_FRAME_SLOTS = 2;
const fmt = n => String(Math.round(n * 100) / 100);

const drop = {
  state: 'idle', t0: 0, lastT: 0, pointerDown: false,
  anchorX: 0, anchorY: 0, startX: 0, startY: 0,
  bx: 0, by: 0, vx: 0, vy: 0, pvx: 0, pvy: 0, rawVx: 0, rawVy: 0,
  r: 0, rDraw: 0, rMax: MAX_R, growStart: 0, pSpeed: 0, lastPX: 0, lastPY: 0, scrollY: 0,
  wob: 0, wobV: 0, faceX: 0, faceY: 1, flyElong: 0, _flyG: null,
  wall: 0, wallWob: 0, wallWobV: 0,
  wallTether: false, wallTetherY: 0, wallPeelX: 0,
  stickCool: 0, snapCool: 0, grab: null,
  mirror: null, mctx: null, iframes: []
};
let beads = [];
let particles = [];
let residuals = [];

/* goo canvas (blurred additive blobs, thresholded by CSS filter) */
const goo = document.getElementById('droplet-goo');
const gooCtx = goo.getContext('2d');
let gooSprite = null;

function resizeDroplet() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const cv of [fx, goo]) {
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px';
    cv.style.height = H + 'px';
  }
  fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  gooCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!gooSprite) {
    gooSprite = document.createElement('canvas');
    gooSprite.width = 96; gooSprite.height = 96;
    const s = gooSprite.getContext('2d');
    const g = s.createRadialGradient(48, 48, 0, 48, 48, 48);
    g.addColorStop(0, 'rgba(245,252,255,1)');
    g.addColorStop(.32, 'rgba(180,220,255,.95)');
    g.addColorStop(.6, 'rgba(110,175,250,.58)');
    g.addColorStop(.84, 'rgba(60,115,205,.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    s.fillStyle = g;
    s.fillRect(0, 0, 96, 96);
  }
  resizeFluid();
}


/* WebGL splash fluid: particles -> density field -> lit water surface */
const fluid = document.getElementById('droplet-fluid');
let fluidGl = null, fluidFailed = false;

const FLUID_DENSITY_VS = `
  attribute vec2 aPos;
  attribute float aSize;
  uniform vec2 uView;
  uniform vec2 uRes;
  void main() {
    vec2 clip = vec2(aPos.x / uView.x * 2.0 - 1.0, 1.0 - aPos.y / uView.y * 2.0);
    gl_Position = vec4(clip, 0.0, 1.0);
    gl_PointSize = max(1.0, aSize * uRes.x / uView.x);
  }
`;
const FLUID_DENSITY_FS = `
  precision mediump float;
  uniform float uGain;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float k = 1.0 - r2;
    gl_FragColor = vec4(k * k * uGain, 0.0, 0.0, 1.0);
  }
`;
const FLUID_SHADE_VS = `
  attribute vec2 aClip;
  varying vec2 vUv;
  void main() {
    vUv = aClip * 0.5 + 0.5;
    gl_Position = vec4(aClip, 0.0, 1.0);
  }
`;
const FLUID_SHADE_FS = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  varying vec2 vUv;
  uniform sampler2D uDensity;
  uniform vec2 uRes;
  uniform vec2 uCss;
  uniform float uDensScale;
  uniform float uTime;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  }

  void main() {
    vec2 uv = vUv;
    vec2 tx = 1.0 / uRes;
    float d = texture2D(uDensity, uv).r;
    if (d < 0.22) {
      gl_FragColor = vec4(0.0);
      return;
    }
    float dl = texture2D(uDensity, uv - vec2(tx.x, 0.0)).r;
    float dr = texture2D(uDensity, uv + vec2(tx.x, 0.0)).r;
    float dd = texture2D(uDensity, uv - vec2(0.0, tx.y)).r;
    float du = texture2D(uDensity, uv + vec2(0.0, tx.y)).r;

    const float ISO = 0.38;
    float edge = smoothstep(ISO - 0.012, ISO + 0.03, d);
    /* crisp contour core + wider soft inner falloff; the body itself
       stays see-through, with light only hugging the curved surface */
    float shell = edge * (1.0 - smoothstep(ISO + 0.025, ISO + 0.09, d));
    float shellSoft = edge * (1.0 - smoothstep(ISO + 0.02, ISO + 0.2, d));
    float inside = smoothstep(ISO + 0.004, ISO + 0.045, d);

    /* inner offset strokes: shifting the density lookup toward the light
       pulls the iso-contour inside the water on the lit side for glossy
       oval sheen, opposite shift gives a caustic bounce on the shadow side */
    vec2 lightUv = normalize(vec2(-0.48, 0.62));
    float dLit = texture2D(uDensity, uv + lightUv * (4.6 / uCss)).r;
    float dShade = texture2D(uDensity, uv - lightUv * (5.2 / uCss)).r;
    float litShell = smoothstep(ISO - 0.014, ISO + 0.032, dLit) *
                     (1.0 - smoothstep(ISO + 0.02, ISO + 0.1, dLit));
    float shadeShell = smoothstep(ISO - 0.014, ISO + 0.032, dShade) *
                       (1.0 - smoothstep(ISO + 0.02, ISO + 0.1, dShade));
    float sheen = inside * litShell;
    float bounce = inside * shadeShell;

    /* broad translucent gloss bands hugging the lit/shadow flanks: these
       give droplets volume on a black backdrop without filling the body */
    float dLitSoft = texture2D(uDensity, uv + lightUv * (11.0 / uCss)).r;
    float dShadeSoft = texture2D(uDensity, uv - lightUv * (12.0 / uCss)).r;
    float litGlow = inside * (1.0 - smoothstep(ISO - 0.05, ISO + 0.22, dLitSoft));
    float shadeGlow = inside * (1.0 - smoothstep(ISO - 0.05, ISO + 0.22, dShadeSoft));

    vec2 g = vec2(dr - dl, du - dd) * (4.2 / uDensScale);
    vec3 N = normalize(vec3(-g * 30.0, 1.0));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 L1 = normalize(vec3(-0.48, 0.62, 0.62));
    vec3 H = normalize(L1 + V);
    float nh = clamp(dot(N, H), 0.0, 1.0);
    float specHot = pow(nh, 120.0);
    float specSoft = pow(nh, 16.0);
    float rim = clamp(1.0 - N.z, 0.0, 1.0);
    float fres = pow(rim, 2.0);
    float fresSoft = pow(rim, 1.1);
    float lightFacing = clamp(dot(N.xy, L1.xy) * 1.3 + 0.35, 0.0, 1.0);
    float litEdge = smoothstep(0.4, 0.93, lightFacing);
    float litSide = smoothstep(0.34, 0.88, lightFacing);
    float shadeSide = smoothstep(0.34, 0.88, 1.0 - lightFacing);

    vec2 q = uv * uCss;
    float ca = sin(q.x * 0.052 + sin(q.y * 0.043 + uTime * 1.5) * 2.3 + uTime * 1.1);
    float cb = sin(q.y * 0.047 - sin(q.x * 0.037 - uTime * 1.2) * 2.1 - uTime * 0.9);
    float caustic = pow(clamp(ca * cb * 0.8 + 0.24, 0.0, 1.0), 4.5);

    /* curved-surface body light: translucent gloss band on the lit flank
       and violet caustic shimmer on the shadow flank — center stays clear */
    float surface = smoothstep(ISO + 0.002, ISO + 0.035, d) * fresSoft;
    float bodyLitA = surface * litSide * (0.2 + 0.22 * caustic);
    float bodyShadeA = surface * shadeSide * (0.08 + 0.18 * caustic);
    float litGlowA = litGlow * (0.2 + 0.17 * caustic);
    float shadeGlowA = shadeGlow * (0.11 + 0.19 * caustic);

    /* soft luminous halo just outside the rim so water reads on black */
    float halo = (1.0 - smoothstep(ISO - 0.02, ISO + 0.008, d)) *
                 smoothstep(ISO - 0.15, ISO - 0.012, d);
    float haloA = halo * (0.05 + 0.09 * litSide + 0.03 * shadeSide);

    float fresCol = fres * (0.42 + 0.58 * lightFacing);
    float rimA = shellSoft * (0.07 + 0.17 * fresCol);
    float rimWhiteA = shell * litEdge * (0.55 + 0.5 * fresCol);
    float specA = shell * (specHot * 1.2 + specSoft * 0.55);
    float sheenA = sheen * (0.42 + 0.55 * fresCol);
    float causticA = shell * caustic * 0.06 +
                     bounce * (0.4 + 0.46 * caustic) * (0.55 + 0.45 * (1.0 - lightFacing));
    float alphaRaw = rimA + rimWhiteA + specA + sheenA + causticA +
                     bodyLitA + bodyShadeA + litGlowA + shadeGlowA + haloA;
    float alpha = clamp(alphaRaw, 0.0, 0.96);

    /* keep premultiplied colour within alpha so nothing paints as an
       opaque body over the page */
    vec3 premul = vec3(0.8, 0.92, 1.0) * (rimA * (0.75 + 0.25 * fresCol));
    premul += vec3(1.0, 0.99, 0.97) * (rimWhiteA * 0.96 + specA);
    premul += vec3(0.99, 1.0, 1.0) * sheenA;
    premul += vec3(0.76, 0.69, 1.0) * causticA;
    premul += vec3(0.84, 0.95, 1.0) * (bodyLitA + litGlowA);
    premul += vec3(0.68, 0.7, 1.0) * (bodyShadeA + shadeGlowA);
    premul += vec3(0.83, 0.94, 1.0) * haloA;
    premul = min(premul, vec3(alpha));

    float n = hash(gl_FragCoord.xy + uTime * 31.0) - 0.5;
    premul += n * 0.0015 * alpha;
    gl_FragColor = vec4(premul, alpha);
  }
`;

function fluidCompile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}
function fluidLink(gl, vsSrc, fsSrc) {
  const vs = fluidCompile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = fluidCompile(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs); gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { gl.deleteProgram(p); return null; }
  return p;
}

function initFluid() {
  if (fluidFailed) return false;
  const gl = fluid.getContext('webgl', {
    alpha: true, premultipliedAlpha: true, antialias: false,
    depth: false, stencil: false, powerPreference: 'high-performance'
  });
  if (!gl) { fluidFailed = true; return false; }
  const densityProg = fluidLink(gl, FLUID_DENSITY_VS, FLUID_DENSITY_FS);
  const shadeProg = fluidLink(gl, FLUID_SHADE_VS, FLUID_SHADE_FS);
  if (!densityProg || !shadeProg) { fluidFailed = true; return false; }
  const pointBuf = gl.createBuffer();
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const densTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, densTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const densFbo = gl.createFramebuffer();
  fluidGl = {
    gl, densityProg, shadeProg, pointBuf, quadBuf, densTex, densFbo,
    aPos: gl.getAttribLocation(densityProg, 'aPos'),
    aSize: gl.getAttribLocation(densityProg, 'aSize'),
    dView: gl.getUniformLocation(densityProg, 'uView'),
    dRes: gl.getUniformLocation(densityProg, 'uRes'),
    dGain: gl.getUniformLocation(densityProg, 'uGain'),
    sClip: gl.getAttribLocation(shadeProg, 'aClip'),
    sDensity: gl.getUniformLocation(shadeProg, 'uDensity'),
    sRes: gl.getUniformLocation(shadeProg, 'uRes'),
    sCss: gl.getUniformLocation(shadeProg, 'uCss'),
    sDensScale: gl.getUniformLocation(shadeProg, 'uDensScale'),
    sTime: gl.getUniformLocation(shadeProg, 'uTime'),
    data: new Float32Array(220 * 3),
    dw: 0, dh: 0, fw: 0, fh: 0
  };
  fluid.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    fluidGl = null;
    fluidFailed = true;
    fluid.hidden = true;
  });
  return true;
}

function resizeFluid() {
  if (!fluidGl && !initFluid()) return;
  const f = fluidGl, gl = f.gl;
  const fdpr = Math.min(window.devicePixelRatio || 1, 2);
  f.fw = Math.max(1, Math.round(W * fdpr));
  f.fh = Math.max(1, Math.round(H * fdpr));
  f.dw = Math.max(1, Math.round(W * clamp(3200 / Math.max(W, 1), 1.25, 2)));
  f.dh = Math.max(1, Math.round(H * clamp(3200 / Math.max(W, 1), 1.25, 2)));
  fluid.width = f.fw; fluid.height = f.fh;
  fluid.style.width = W + 'px'; fluid.style.height = H + 'px';
  gl.bindTexture(gl.TEXTURE_2D, f.densTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, f.dw, f.dh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, f.densFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.densTex, 0);
  gl.viewport(0, 0, f.dw, f.dh);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, f.fw, f.fh);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

function renderFluid(now) {
  if (!fluidGl) return false;
  const f = fluidGl, gl = f.gl;
  const count = Math.min(particles.length, 220);
  if (!count) return false;
  const data = f.data;
  for (let i = 0; i < count; i++) {
    const p = particles[i];
    data[i * 3] = p.x;
    data[i * 3 + 1] = p.y;
    data[i * 3 + 2] = p.r * 9.6;
  }

  /* pass 1: additive particle kernels -> scalar density field */
  gl.bindFramebuffer(gl.FRAMEBUFFER, f.densFbo);
  gl.viewport(0, 0, f.dw, f.dh);
  gl.disable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(f.densityProg);
  gl.uniform2f(f.dView, W, H);
  gl.uniform2f(f.dRes, f.dw, f.dh);
  gl.uniform1f(f.dGain, .62);
  gl.bindBuffer(gl.ARRAY_BUFFER, f.pointBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 3), gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(f.aPos);
  gl.vertexAttribPointer(f.aPos, 2, gl.FLOAT, false, 12, 0);
  gl.enableVertexAttribArray(f.aSize);
  gl.vertexAttribPointer(f.aSize, 1, gl.FLOAT, false, 12, 8);
  gl.drawArrays(gl.POINTS, 0, count);
  gl.disableVertexAttribArray(f.aPos);
  gl.disableVertexAttribArray(f.aSize);

  /* pass 2: shade the iso-surface */
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, f.fw, f.fh);
  gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(f.shadeProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, f.densTex);
  gl.uniform1i(f.sDensity, 0);
  gl.uniform2f(f.sRes, f.dw, f.dh);
  gl.uniform2f(f.sCss, W, H);
  gl.uniform1f(f.sDensScale, clamp(3200 / Math.max(W, 1), 1.25, 2));
  gl.uniform1f(f.sTime, now / 1000);
  gl.bindBuffer(gl.ARRAY_BUFFER, f.quadBuf);
  gl.enableVertexAttribArray(f.sClip);
  gl.vertexAttribPointer(f.sClip, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.disableVertexAttribArray(f.sClip);
  return !gl.isContextLost();
}

function findGrabTarget(mx, my) {
  if (!anim) {
    const l = nearestLetter(mx, my);
    if (l) return { type: 'letter', obj: l };
  }
  const p = nearestPetal(mx, my);
  if (p) return { type: 'petal', obj: p };
  return null;
}

function beginDrag(target, mx, my) {
  if (!target || drag || drop.state === 'attached' || drop.state === 'flying') return;
  pendingDrag = null;
  cancelHold();
  drag = target.obj;
  if (target.type === 'letter') { target.obj.held = true; target.obj.thrown = false; }
  else target.obj.thrown = true;
  if (mx !== undefined) { pointer.x = mx; pointer.y = my; }
  blockClick = true;
  document.body.style.cursor = 'grabbing';
  document.documentElement.classList.add('no-select');
}

function startHold(e) {
  if (reduced || drop.state !== 'idle' || e.pointerType === 'touch') return;
  if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
  const t = e.target;
  if (t && t.closest && t.closest('.name-menu')) return;
  const now = performance.now();
  drop.state = 'holding';
  drop.t0 = now; drop.lastT = now;
  drop.pointerDown = true;
  drop.startX = drop.anchorX = pointer.x = e.clientX;
  drop.startY = drop.anchorY = pointer.y = e.clientY;
  drop.lastPX = e.clientX; drop.lastPY = e.clientY;
  drop.pSpeed = 0; drop.pvx = 0; drop.pvy = 0; drop.rawVx = 0; drop.rawVy = 0;
}

function cancelHold() {
  if (drop.state === 'holding') {
    drop.state = 'idle';
    drop.pointerDown = false;
  }
}

function activateDrop(now) {
  if (drop.state !== 'holding') return;
  pendingDrag = null;
  drop.state = 'attached';
  drop.growStart = now; drop.lastT = now;
  drop.rMax = MAX_R;
  drop.r = 0; drop.rDraw = 0;
  drop.wob = 0; drop.wobV = 0;
  drop.wall = 0; drop.wallWob = 0; drop.wallWobV = 0;
  drop.wallTether = false; drop.wallPeelX = 0;
  drop.stickCool = 0; drop.snapCool = 0; drop.grab = null;
  drop.anchorX = pointer.x; drop.anchorY = pointer.y;
  drop.lastPX = pointer.x; drop.lastPY = pointer.y;
  drop.pSpeed = 0; drop.pvx = 0; drop.pvy = 0; drop.rawVx = 0; drop.rawVy = 0;
  drop.bx = pointer.x;
  drop.by = pointer.y + neckRest(0) + HANG_G / SPRING_K;
  drop.vx = 0; drop.vy = 0;
  blockClick = true;
  document.documentElement.classList.add('drop-active');
  buildLens();
}

function buildLens() {
  const scrollY = window.scrollY;
  drop.scrollY = scrollY;
  const bg = getComputedStyle(document.body).backgroundColor;
  stageEl.style.background = bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#0a0a0c';
  sourceEl.replaceChildren();
  sourceEl.style.width = document.documentElement.clientWidth + 'px';

  const mirror = document.createElement('canvas');
  mirror.className = 'drop-mirror';
  mirror.width = c.width; mirror.height = c.height;
  mirror.style.width = W + 'px';
  mirror.style.height = H + 'px';
  mirror.style.top = scrollY + 'px';
  sourceEl.append(mirror);
  drop.mirror = mirror;
  drop.mctx = mirror.getContext('2d');

  drop.iframes = [];
  const page = document.querySelector('main.wrap');
  if (page) {
    const clone = page.cloneNode(true);
    const srcFrames = page.querySelectorAll('iframe');
    clone.querySelectorAll('iframe').forEach((frame, i) => {
      const src = frame.getAttribute('src');
      if (src && !frame.hasAttribute('srcdoc') && srcFrames[i]) {
        const rect = srcFrames[i].getBoundingClientRect();
        drop.iframes.push({ el: frame, src, rect, loaded: false });
        frame.removeAttribute('src');
      } else if (!frame.hasAttribute('srcdoc')) {
        frame.removeAttribute('src');
      }
    });
    const srcCanvas = page.querySelectorAll('canvas');
    clone.querySelectorAll('canvas').forEach((dst, i) => {
      const src = srcCanvas[i];
      if (!src) return;
      dst.width = src.width; dst.height = src.height;
      try { dst.getContext('2d').drawImage(src, 0, 0); } catch (err) {}
    });
    clone.style.position = 'relative';
    clone.style.zIndex = '1';
    clone.style.filter = '';
    sourceEl.append(clone);
  }
  lensEl.hidden = false;
  lensEl.style.opacity = '1';
}

function hideLens() {
  lensEl.hidden = true;
  lensEl.style.opacity = '';
  stageEl.style.clipPath = '';
  stageEl.style.webkitClipPath = '';
  sourceEl.replaceChildren();
  drop.mirror = null; drop.mctx = null; drop.iframes = [];
}

function disableSplashRefract() {
  if (splashFilterOn) {
    pageEl.style.filter = '';
    splashFilterOn = false;
  }
  hideSplashClones();
}

/* WebKit cannot render feImage, so the SVG displacement filter is a
   no-op there (including every iOS browser); Chromium/Gecko also do not
   run an ancestor CSS displacement filter over a cross-origin iframe.
   Fall back to compositor lens layers: clipped copies of the page that
   carry a copy of the keyboard iframe and magnify 2x around the splash
   droplets, plus text-only copies (with the iframe cut out) on WebKit for
   the remaining droplets. */
function splashCloneSignature() {
  const kb = document.getElementById('keyboard');
  const kbFrame = document.getElementById('keyboard-embed');
  const open = kb && kb.open ? '1' : '0';
  const src = open && kbFrame && kbFrame.getAttribute('src') ? '1' : '0';
  return `${W}x${H}|${open}|${src}|${document.documentElement.clientWidth}`;
}

function splashIframeRect() {
  const kb = document.getElementById('keyboard');
  if (!kb || !kb.open) return null;
  const frame = document.getElementById('keyboard-embed');
  if (!frame) return null;
  const rect = frame.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= W || rect.top >= H) return null;
  return rect;
}

function splashParticleHitsRect(p, rect) {
  const R = p.r * SPLASH_BLOB_R * .95;
  const nx = clamp(p.x, rect.left, rect.right);
  const ny = clamp(p.y, rect.top, rect.bottom);
  const dx = p.x - nx, dy = p.y - ny;
  return dx * dx + dy * dy < R * R;
}

function refreshSplashCloneBackground(holeRect) {
  if (!splashClones) return;
  if (splashClones.bgColor === undefined) {
    const bg = getComputedStyle(document.body).backgroundColor;
    splashClones.bgColor = bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#0a0a0c';
    let bgImage = '';
    const asciiCv = document.getElementById('ascii');
    if (asciiCv && asciiCv.width && asciiCv.height) {
      try { bgImage = `url(${asciiCv.toDataURL('image/png')})`; } catch (err) {}
    }
    splashClones.bgImage = bgImage;
  }
  const hole = holeRect && holeRect.width > 1 && holeRect.height > 1 ? holeRect : null;
  const key = hole
    ? [Math.round(hole.left), Math.round(hole.top), Math.round(hole.right), Math.round(hole.bottom)].join(',')
    : 'full';
  if (splashClones.bgKey === key) return;
  splashClones.bgKey = key;
  const color = splashClones.bgColor, img = splashClones.bgImage;
  for (const slot of splashClones.slots) {
    let rects;
    if (slot.hasFrame || !hole) {
      rects = [[0, 0, W, H]];
    } else {
      const l = clamp(hole.left, 0, W), t = clamp(hole.top, 0, H);
      const r = clamp(hole.right, 0, W), b = clamp(hole.bottom, 0, H);
      rects = [
        [0, 0, W, t],
        [0, b, W, Math.max(0, H - b)],
        [0, t, l, Math.max(0, b - t)],
        [r, t, Math.max(0, W - r), Math.max(0, b - t)]
      ];
    }
    for (let k = 0; k < slot.bgs.length; k++) {
      const el = slot.bgs[k];
      const rr = rects[k] || [0, 0, 0, 0];
      if (rr[2] < .5 || rr[3] < .5) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = rr[0] + 'px';
      el.style.top = rr[1] + 'px';
      el.style.width = rr[2] + 'px';
      el.style.height = rr[3] + 'px';
      el.style.backgroundColor = color;
      if (img) {
        el.style.backgroundImage = img;
        el.style.backgroundSize = `${W}px ${H}px`;
        el.style.backgroundRepeat = 'no-repeat';
        el.style.backgroundPosition = `-${rr[0]}px -${rr[1]}px`;
      } else {
        el.style.backgroundImage = 'none';
      }
    }
  }
}

function destroySplashClones() {
  if (splashClones) {
    splashClones.root.remove();
    splashClones = null;
  }
}

function hideSplashClones() {
  if (!splashClones || !splashClones.active) return;
  splashClones.active = false;
  splashClones.root.style.opacity = '0';
  for (const slot of splashClones.slots) {
    slot.particle = null;
    slot.el.style.clipPath = 'none';
    slot.el.style.webkitClipPath = 'none';
  }
}

function buildSplashClones(warm) {
  if (!pageEl) return;
  destroySplashClones();
  const root = document.createElement('div');
  root.className = 'splash-lens';
  root.setAttribute('aria-hidden', 'true');
  const kb = document.getElementById('keyboard');
  const kbOpen = !!(kb && kb.open);
  const liveKbFrame = document.getElementById('keyboard-embed');
  const kbSrc = kbOpen && liveKbFrame ? liveKbFrame.getAttribute('src') : '';
  const frameCount = kbOpen && kbSrc ? SPLASH_FRAME_SLOTS : 0;
  const rect = pageEl.getBoundingClientRect();
  const docLeft = rect.left + window.scrollX;
  const docTop = rect.top + window.scrollY;
  const srcCanvases = pageEl.querySelectorAll('canvas');
  const makeBg = () => {
    const d = document.createElement('div');
    d.className = 'splash-lens-bg';
    d.style.cssText = 'position:absolute;pointer-events:none;display:none;';
    return d;
  };
  const slots = [];
  for (let i = 0; i < SPLASH_LENS_SLOTS; i++) {
    const slotEl = document.createElement('div');
    slotEl.className = 'splash-lens-slot';
    const withFrame = i < frameCount;
    const bgs = withFrame ? [makeBg()] : [makeBg(), makeBg(), makeBg(), makeBg()];
    for (const bg of bgs) slotEl.append(bg);
    const clone = pageEl.cloneNode(true);
    clone.style.position = 'absolute';
    clone.style.left = docLeft + 'px';
    clone.style.top = docTop + 'px';
    clone.style.width = rect.width + 'px';
    clone.style.margin = '0';
    clone.style.filter = '';
    clone.style.pointerEvents = 'none';
    if (!withFrame) clone.querySelectorAll('iframe').forEach(f => f.remove());
    const cloneFrames = clone.querySelectorAll('iframe');
    cloneFrames.forEach(f => { f.style.pointerEvents = 'none'; });
    const slot = { el: slotEl, clone, particle: null, ready: true, hasFrame: false, bgs };
    if (cloneFrames.length) {
      const frame = cloneFrames[0];
      if (!frame.getAttribute('src')) {
        frame.remove();
      } else {
        /* load frame copies one at a time so extra embeds never
           burst the Oryx API (which rate-limits concurrent layouts) */
        frame.removeAttribute('src');
        slot.hasFrame = true;
        slot.ready = false;
        slot.frame = frame;
        slot.frameSrc = kbSrc;
        slot.started = false;
      }
    }
    clone.querySelectorAll('canvas').forEach((dst, k) => {
      const src = srcCanvases[k];
      if (!src) return;
      dst.width = src.width; dst.height = src.height;
      try { dst.getContext('2d').drawImage(src, 0, 0); } catch (err) {}
    });
    if (withFrame && kbOpen) {
      const origWrap = pageEl.querySelector('.embed-wrapper');
      const cloneWrap = clone.querySelector('.embed-wrapper');
      if (origWrap && cloneWrap) {
        const ow = origWrap.getBoundingClientRect();
        cloneWrap.style.width = ow.width + 'px';
        cloneWrap.style.left = 'auto';
        cloneWrap.style.transform = 'none';
        cloneWrap.style.marginLeft = (ow.left + window.scrollX - docLeft) + 'px';
      }
    }
    slotEl.append(clone);
    slotEl.style.clipPath = 'none';
    slotEl.style.webkitClipPath = 'none';
    root.append(slotEl);
    slots.push(slot);
  }
  document.body.append(root);
  splashClones = { root, slots, sig: splashCloneSignature(), active: false, docLeft, docTop };
  refreshSplashCloneBackground(null);
  if (warm && kbOpen) {
    /* sit invisibly behind the real page at 1:1 so the cross-origin
       keyboard embed is laid out and painted, and is already loaded
       by the time a splash needs to magnify it */
    root.style.zIndex = '-1';
    root.style.opacity = '1';
    for (const slot of slots) {
      for (const bg of slot.bgs) bg.style.display = 'none';
    }
    setTimeout(() => {
      if (splashClones && splashClones.root === root && !splashClones.active) {
        root.style.opacity = '0';
      }
    }, 14000);
  } else {
    root.style.opacity = '0';
  }
  startNextSplashFrameSlot();
}

function startNextSplashFrameSlot() {
  if (!splashClones) return;
  const slot = splashClones.slots.find(sl => sl.hasFrame && !sl.started && sl.frame && sl.frameSrc);
  if (!slot) return;
  slot.started = true;
  slot._fallback = setTimeout(() => finishSplashFrameSlot(slot), 6500);
  slot.frame.addEventListener('load', () => {
    setTimeout(() => markSplashFrameSlotReady(slot), 1200);
    setTimeout(() => finishSplashFrameSlot(slot), 1900);
  }, { once: true });
  slot.frame.setAttribute('src', slot.frameSrc);
}

function markSplashFrameSlotReady(slot) {
  if (!splashClones || !splashClones.slots.includes(slot) || slot.ready) return;
  if (slot._fallback) { clearTimeout(slot._fallback); slot._fallback = 0; }
  slot.ready = true;
  if (!splashClones.active && splashClones.slots.every(sl => !sl.hasFrame || sl.ready)) {
    setTimeout(() => {
      if (splashClones && splashClones.slots.includes(slot) && !splashClones.active) {
        splashClones.root.style.opacity = '0';
      }
    }, 250);
  }
}

function finishSplashFrameSlot(slot) {
  if (!splashClones || !splashClones.slots.includes(slot)) return;
  markSplashFrameSlotReady(slot);
  startNextSplashFrameSlot();
}

function primeSplashClones() {
  if (!pageEl) return;
  const kb = document.getElementById('keyboard');
  const kbFrame = document.getElementById('keyboard-embed');
  const kbReady = !!(kb && kb.open && kbFrame && kbFrame.getAttribute('src'));
  if (!WEBKIT_NO_FEIMAGE && !kbReady) return;
  const sig = splashCloneSignature();
  if (!splashClones || splashClones.sig !== sig) buildSplashClones(true);
}

function updateSplashClones() {
  if (!pageEl || !particles.length) return;
  const liveFrame = splashIframeRect();
  if (!WEBKIT_NO_FEIMAGE && !liveFrame) { hideSplashClones(); return; }
  if (splashClones && splashClones.sig !== splashCloneSignature()) destroySplashClones();
  if (!splashClones) buildSplashClones(false);
  if (!splashClones) return;
  if (!splashClones.active) {
    splashClones.active = true;
    splashClones.root.style.zIndex = '4';
    splashClones.root.style.opacity = '1';
    splashClones.bgKey = null;
    refreshSplashCloneBackground(liveFrame);
  } else {
    refreshSplashCloneBackground(liveFrame);
  }
  const slots = splashClones.slots;
  const eligible = [];
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    if (!p.draining && p.r >= 4.8) eligible.push(p);
  }
  eligible.sort((a, b) => b.r - a.r);
  for (const slot of slots) slot.particle = null;
  const used = new Set();
  const readyFrame = slots.filter(sl => sl.ready && sl.hasFrame);
  const readyText = WEBKIT_NO_FEIMAGE ? slots.filter(sl => sl.ready && !sl.hasFrame) : [];
  if (liveFrame) {
    const over = eligible.filter(p => splashParticleHitsRect(p, liveFrame));
    for (const slot of readyFrame) {
      const p = over.find(q => !used.has(q));
      if (p) { slot.particle = p; used.add(p); }
    }
  }
  if (WEBKIT_NO_FEIMAGE) {
    const restSlots = readyFrame.concat(readyText);
    for (const slot of restSlots) {
      if (slot.particle) continue;
      const p = eligible.find(q => !used.has(q));
      if (p) { slot.particle = p; used.add(p); }
    }
  }
  const scrollX = window.scrollX, scrollY = window.scrollY;
  const s = SPLASH_MAG;
  const docLeft = splashClones.docLeft, docTop = splashClones.docTop;
  for (const slot of slots) {
    const p = slot.particle;
    if (!p) {
      const zero = 'circle(0px at 0px 0px)';
      if (slot.el.style.clipPath !== zero) {
        slot.el.style.clipPath = zero;
        slot.el.style.webkitClipPath = zero;
      }
      continue;
    }
    const R = p.r * SPLASH_BLOB_R;
    const clip = `circle(${fmt(R)}px at ${fmt(p.x)}px ${fmt(p.y)}px)`;
    slot.el.style.clipPath = clip;
    slot.el.style.webkitClipPath = clip;
    const tx = p.x - s * p.x - s * scrollX + (s - 1) * docLeft;
    const ty = p.y - s * p.y - s * scrollY + (s - 1) * docTop;
    slot.clone.style.transformOrigin = '0 0';
    slot.clone.style.transform = `translate3d(${fmt(tx)}px,${fmt(ty)}px,0) scale(${s})`;
  }
}

function updateSplashRefract() {
  if (!pageEl || !particles.length) { disableSplashRefract(); return; }
  updateSplashClones();
  if (WEBKIT_NO_FEIMAGE) return;
  /* cover the viewport with a light displacement field: each splash
     droplet becomes a tiny curved lens (same profile as the droplet),
     magnified in the middle and relaxing to identity at the rim so it
     warps live page text and keyboard iframe content seamlessly. */
  const cell = Math.max(1.15, Math.sqrt((W * H) / 130000));
  const mw = Math.max(16, Math.round(W / cell));
  const mh = Math.max(16, Math.round(H / cell));
  if (splashMapW !== mw || splashMapH !== mh) {
    splashMapW = mw; splashMapH = mh;
    splashMapCanvas.width = mw;
    splashMapCanvas.height = mh;
    splashMapImg = splashMapCtx.createImageData(mw, mh);
    const d = splashMapImg.data;
    for (let i = 0, n = mw * mh; i < n; i++) {
      const q = i * 4;
      d[q] = 128; d[q + 1] = 128; d[q + 2] = 128; d[q + 3] = 255;
    }
    const n = mw * mh;
    splashSumW = new Float32Array(n);
    splashSumX = new Float32Array(n);
    splashSumY = new Float32Array(n);
    splashPrevTouched = [];
    splashCurTouched = [];
  }
  const data = splashMapImg.data;
  for (let k = 0; k < splashPrevTouched.length; k++) {
    const q = splashPrevTouched[k] * 4;
    data[q] = 128; data[q + 1] = 128; data[q + 2] = 128; data[q + 3] = 255;
  }
  splashPrevTouched.length = 0;
  splashCurTouched.length = 0;
  const sumW = splashSumW, sumX = splashSumX, sumY = splashSumY;
  const cellX = W / mw, cellY = H / mh;
  const magK = 1 - 1 / SPLASH_MAG;
  let maxPR = 0;
  for (let k = 0; k < particles.length; k++) {
    if (particles[k].r > maxPR) maxPR = particles[k].r;
  }
  for (let pIdx = 0; pIdx < particles.length; pIdx++) {
    const p = particles[pIdx];
    const R = p.r * SPLASH_BLOB_R;
    if (R < 1.2) continue;
    const R2 = R * R;
    const i0 = Math.max(0, Math.floor((p.x - R) / cellX - .5));
    const i1 = Math.min(mw - 1, Math.ceil((p.x + R) / cellX - .5));
    const j0 = Math.max(0, Math.floor((p.y - R) / cellY - .5));
    const j1 = Math.min(mh - 1, Math.ceil((p.y + R) / cellY - .5));
    for (let j = j0; j <= j1; j++) {
      const py = (j + .5) * cellY;
      const dy = py - p.y;
      const dy2 = dy * dy;
      if (dy2 >= R2) continue;
      const row = j * mw;
      for (let i = i0; i <= i1; i++) {
        const px = (i + .5) * cellX;
        const dx = px - p.x;
        const r2 = dx * dx + dy2;
        if (r2 >= R2) continue;
        const w = 1 - r2 / R2;
        const idx = row + i;
        if (sumW[idx] === 0) splashCurTouched.push(idx);
        sumW[idx] += w;
        const ww = w * w;
        sumX[idx] += dx * ww;
        sumY[idx] += dy * ww;
      }
    }
  }
  const peak = Math.max(.35, magK * SPLASH_BLOB_R * maxPR * .3849);
  for (let k = 0; k < splashCurTouched.length; k++) {
    const idx = splashCurTouched[k];
    const sw = sumW[idx];
    let ox = 0, oy = 0;
    if (sw > 1e-5) {
      const inv = magK / (sw * peak);
      ox = -sumX[idx] * inv;
      oy = -sumY[idx] * inv;
    }
    const q = idx * 4;
    data[q] = Math.max(0, Math.min(255, Math.round(127.5 + 127.5 * ox)));
    data[q + 1] = Math.max(0, Math.min(255, Math.round(127.5 + 127.5 * oy)));
    data[q + 2] = 128; data[q + 3] = 255;
    sumW[idx] = 0; sumX[idx] = 0; sumY[idx] = 0;
  }
  const tmp = splashPrevTouched;
  splashPrevTouched = splashCurTouched;
  splashCurTouched = tmp;
  splashMapCtx.putImageData(splashMapImg, 0, 0);
  const rect = pageEl.getBoundingClientRect();
  const fx = -rect.left, fy = -rect.top;
  splashMapEl.setAttribute('href', splashMapCanvas.toDataURL('image/png'));
  splashMapEl.setAttribute('x', String(fx));
  splashMapEl.setAttribute('y', String(fy));
  splashMapEl.setAttribute('width', String(W));
  splashMapEl.setAttribute('height', String(H));
  splashFilterEl.setAttribute('x', String(fx));
  splashFilterEl.setAttribute('y', String(fy));
  splashFilterEl.setAttribute('width', String(W));
  splashFilterEl.setAttribute('height', String(H));
  splashWarpEl.setAttribute('scale', String(2 * peak));
  if (!splashFilterOn) {
    pageEl.style.filter = 'url(#splash-refract)';
    splashFilterOn = true;
  }
}

function resetDropVisuals() {
  disableSplashRefract();
  hideLens();
  beads = [];
  particles = [];
  residuals = [];
  fx.hidden = true;
  fxCtx.clearRect(0, 0, W, H);
  goo.hidden = true;
  gooCtx.clearRect(0, 0, W, H);
  fluid.hidden = true;
}

function abortDrop(force) {
  if (!force && drop.state === 'idle' && lensEl.hidden) return;
  drop.state = 'idle';
  drop.pointerDown = false;
  drop.wall = 0; drop.wallTether = false; drop.wallPeelX = 0;
  drop.stickCool = 0; drop.snapCool = 0; drop.grab = null;
  resetDropVisuals();
  document.documentElement.classList.remove('drop-active', 'no-select');
}

function spawnBeads(x, y, count) {
  for (let i = 0; i < count; i++) {
    beads.push({
      x: x + (Math.random() - .5) * 8,
      y: y + (Math.random() - .5) * 8,
      vx: (Math.random() - .5) * 170 + drop.vx * .16,
      vy: -30 - Math.random() * 130 + drop.vy * .12,
      r: 1.3 + Math.random() * 2.4,
      t: 0, ttl: .32 + Math.random() * .26
    });
  }
  if (beads.length > 14) beads.splice(0, beads.length - 14);
}

function stepBeads(dt) {
  if (!beads.length) return;
  for (const b of beads) {
    b.t += dt;
    b.vy += 1250 * dt;
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.y > H - b.r) { b.y = H - b.r; b.vy *= -.25; }
  }
  beads = beads.filter(b => b.t < b.ttl);
}

/* directional splash on any boundary: the impact normal is the spray
   axis (up from the floor, down from the ceiling, into the room from a
   wall) and the tangent carries the drop's incoming sideways momentum,
   so the sheet spreads along the surface and forward in the travel
   direction like a real droplet bursting on contact. */
function splashDrop(surface, cx, cy, vx, vy, r) {
  const floor = H - 2;
  const bottom = surface === 'floor', top = surface === 'ceiling';
  const left = surface === 'left', right = surface === 'right';
  let nx = 0, ny = 0, tx = 1, ty = 0, vn = 0, vt = 0;
  if (bottom) { ny = -1; vn = Math.max(0, vy); vt = vx; }
  else if (top) { ny = 1; vn = Math.max(0, -vy); vt = vx; }
  else if (left) { nx = 1; tx = 0; ty = 1; vn = Math.max(0, -vx); vt = vy; }
  else { nx = -1; tx = 0; ty = 1; vn = Math.max(0, vx); vt = vy; }

  let ox, oy;
  if (bottom) { ox = clamp(cx, 0, W); oy = floor; }
  else if (top) { ox = clamp(cx, 0, W); oy = 0; }
  else if (left) { ox = 0; oy = clamp(cy, 0, floor); }
  else { ox = W; oy = clamp(cy, 0, floor); }

  const power = clamp((vn + Math.abs(vt) * .35) / 1000 + .1, .35, 1.7);
  const n = Math.round(clamp(r * r / 20 * (.72 + .24 * power), 24, 196));
  const eject = Math.round(n * .52);
  /* a handful of larger globules in the crown: they carry the glassy
     lens effect that fine mist droplets are too small to show */
  const bigN = Math.min(eject, Math.round(clamp(3 + power * 3, 3, 7)));
  const tCarry = vt * .34;
  const nCarry = Math.min(vn, 1900) * .16;
  const bias = clamp(vt / (Math.abs(vt) + 750), -.32, .32);
  for (let i = 0; i < n; i++) {
    let px, py, pvx, pvy, pr;
    if (i < eject) {
      /* crown: droplets thrown out in a fan above the surface, faster
         and more forward-biased with impact speed */
      const big = i < bigN;
      const side = Math.random() < .5 + bias ? 1 : -1;
      const elev = big ? .3 + Math.random() * 1.05 : .06 + Math.random() * 1.24;
      const sp = (170 + 480 * power) * (big ? .5 + Math.random() * .35 : .3 + Math.random() * .7);
      const dirx = tx * side * Math.cos(elev) + nx * Math.sin(elev);
      const diry = ty * side * Math.cos(elev) + ny * Math.sin(elev);
      const toff = (Math.random() - .5) * r * 1.05;
      const noff = 4 + Math.random() * (big ? 12 : 9);
      px = ox + tx * toff + nx * noff;
      py = oy + ty * toff + ny * noff;
      pvx = dirx * sp + tx * (tCarry + (Math.random() - .5) * 50) +
        nx * nCarry * Math.random();
      pvy = diry * sp + ty * (tCarry + (Math.random() - .5) * 50) +
        ny * nCarry * Math.random();
      pr = big ? 5.2 + Math.random() * 3.0 : 2.4 + Math.random() * 2.3;
    } else {
      /* flattened remains on the surface spreading tangentially */
      const ang = Math.random() * TAU;
      const rad = Math.sqrt(Math.random()) * r * 1.03;
      const toff = Math.cos(ang) * rad;
      const noff = 3 + Math.abs(Math.sin(ang)) * rad * .2;
      px = ox + tx * toff + nx * noff;
      py = oy + ty * toff + ny * noff;
      const outSp = Math.abs(Math.sin(ang)) * (36 + Math.random() * 82) * power;
      const tangSp = Math.cos(ang) * (48 + Math.random() * 140) * (.7 + .3 * power) +
        tCarry * .7 + (Math.random() - .5) * 40;
      pvx = tx * tangSp + nx * (outSp + nCarry * .4);
      pvy = ty * tangSp + ny * (outSp + nCarry * .4);
      pr = 2.8 + Math.random() * 2.2;
    }
    px = clamp(px, pr, Math.max(pr, W - pr));
    py = clamp(py, pr, Math.max(pr, floor - pr));
    particles.push({ x: px, y: py, vx: pvx, vy: pvy, r: pr, draining: false, t: 0 });
  }
  if (particles.length > 220) particles.splice(0, particles.length - 220);
}

function burstDrop(surface, cx, cy, vx, vy, r) {
  hideLens();
  drop.state = 'idle';
  drop.pointerDown = false;
  drop.grab = null;
  drop.wall = 0; drop.wallTether = false; drop.wallPeelX = 0;
  drop.wallWob = 0; drop.wallWobV = 0;
  drop.wob = 0; drop.wobV = 0; drop.flyElong = 0; drop._flyG = null;
  drop.pvx = 0; drop.pvy = 0; drop.vx = 0; drop.vy = 0;
  drop.stickCool = 0; drop.snapCool = 0;
  beads = [];
  splashDrop(surface, cx, cy, vx, vy, r);
}

function detachDrop(mode) {
  if (drop.state !== 'attached') return;
  const held = pointerShape();
  drop.bx = held.bx; drop.by = held.by;
  const mx = lerp(drop.anchorX, drop.bx, .32);
  const my = lerp(drop.anchorY, drop.by, .32);
  spawnBeads(mx, my, mode === 'snap' ? 5 : 3);
  drop.state = 'flying';
  if (mode === 'snap') {
    /* release the stored momentum: body speed plus the flick of the cursor */
    drop.vx = drop.vx * .5 + drop.pvx * .95 + drop.rawVx * .15;
    drop.vy = drop.vy * .5 + drop.pvy * .95 + drop.rawVy * .15;
  } else {
    drop.vx = drop.vx + drop.pvx * .28;
    drop.vy = drop.vy + drop.pvy * .28;
  }
  drop.vx = clamp(drop.vx, -3200, 3200);
  drop.vy = clamp(drop.vy, -3200, 3200);
  drop.rDraw = drop.r;
  const fsp = Math.hypot(drop.vx, drop.vy);
  if (fsp > 40) { drop.faceX = drop.vx / fsp; drop.faceY = drop.vy / fsp; }
  else { drop.faceX = 0; drop.faceY = 1; }
  drop._flyG = null;
  /* the stretched neck snaps back when it tears: start the capillary
     wobble contracting then rebounding along the flight axis */
  drop.wob = mode === 'snap' ? .08 : 0;
  drop.wobV = mode === 'snap' ? -1.9 : -1.1;
  drop.flyElong = 0;
}

function pushCubic(pts, x0, y0, c1x, c1y, c2x, c2y, x1, y1, steps, includeStart, includeEnd) {
  const start = includeStart ? 0 : 1;
  const end = includeEnd ? steps : steps - 1;
  for (let i = start; i <= end; i++) {
    const t = i / steps, it = 1 - t;
    const a = it * it * it, b = 3 * it * it * t, c = 3 * it * t * t, d = t * t * t;
    pts.push({ x: a * x0 + b * c1x + c * c2x + d * x1, y: a * y0 + b * c1y + c * c2y + d * y1 });
  }
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a * .5;
}

function polygonCentroid(pts, fallbackX, fallbackY) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const cr = p.x * q.y - q.x * p.y;
    a += cr;
    cx += (p.x + q.x) * cr;
    cy += (p.y + q.y) * cr;
  }
  if (Math.abs(a) < 1e-3) return { x: fallbackX, y: fallbackY };
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

function resampleClosed(raw, count) {
  const n = raw.length, seg = new Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p = raw[i], q = raw[(i + 1) % n];
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    seg[i] = d; total += d;
  }
  const step = total / count;
  const out = new Array(count);
  if (total < 1e-6) {
    for (let j = 0; j < count; j++) out[j] = { x: raw[0].x, y: raw[0].y };
    return out;
  }
  let si = 0, acc = 0;
  for (let j = 0; j < count; j++) {
    const target = j * step;
    while (si < n - 1 && acc + seg[si] < target) { acc += seg[si]; si++; }
    const p = raw[si], q = raw[(si + 1) % n];
    const t = seg[si] > 1e-9 ? (target - acc) / seg[si] : 0;
    out[j] = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
  }
  return out;
}

/* Relax the outline as a tensioned liquid ring: neighbour-coupled
   Laplacian smoothing removes kinks, shoelace area pressure keeps the
   volume so wall contact bulges the free side, and wall penetration is
   pushed back softly rather than clamped point by point. */
function relaxRing(raw, margin, areaTarget, count) {
  count = count || 128;
  let pts = resampleClosed(raw, count);
  const target = areaTarget || Math.abs(polygonArea(pts));
  const SMOOTH = .42, PRESSURE = .9, GIVE = .72;
  for (let pass = 0; pass < 4; pass++) {
    const smooth = new Array(count);
    for (let i = 0; i < count; i++) {
      const p = pts[i], a = pts[(i + count - 1) % count], b = pts[(i + 1) % count];
      smooth[i] = {
        x: p.x + ((a.x + b.x) * .5 - p.x) * SMOOTH,
        y: p.y + ((a.y + b.y) * .5 - p.y) * SMOOTH
      };
    }
    pts = smooth;

    const area = polygonArea(pts);
    const abs = Math.abs(area);
    if (Math.abs(target - abs) > .02) {
      let perim = 0;
      for (let i = 0; i < count; i++) {
        const p = pts[i], q = pts[(i + 1) % count];
        perim += Math.hypot(q.x - p.x, q.y - p.y);
      }
      const h = clamp((target - abs) / Math.max(perim, 1), -3, 3) * PRESSURE;
      const sign = area >= 0 ? 1 : -1;
      const pushed = new Array(count);
      for (let i = 0; i < count; i++) {
        const p = pts[i], a = pts[(i + count - 1) % count], b = pts[(i + 1) % count];
        let nx = (b.y - a.y) * sign, ny = -(b.x - a.x) * sign;
        const nl = Math.hypot(nx, ny) || 1;
        pushed[i] = { x: p.x + nx / nl * h, y: p.y + ny / nl * h };
      }
      pts = pushed;
    }

    for (let i = 0; i < count; i++) {
      const p = pts[i];
      if (p.x < margin) p.x += (margin - p.x) * GIVE;
      else if (p.x > W - margin) p.x += (W - margin - p.x) * GIVE;
      if (p.y < margin) p.y += (margin - p.y) * GIVE;
      else if (p.y > H - margin) p.y += (H - margin - p.y) * GIVE;
    }
  }
  for (let i = 0; i < count; i++) {
    const p = pts[i];
    p.x = clamp(p.x, margin, Math.max(margin, W - margin));
    p.y = clamp(p.y, margin, Math.max(margin, H - margin));
  }
  return pts;
}

/* a drop clinging to a vertical pane: a rounded egg-shaped bead whose
   contact patch flattens softly against the glass while the rest bulges
   into the page. Gravity along the pane makes the lower lobe slightly
   heavier and stretches both lobes a little while rolling; leaning the
   cursor away tilts the rounded top off the glass as it peels. No
   pointed tail or sharp corner where the drop meets the wall. */
function stuckGeomFor(o) {
  const r = Math.max(o.rDraw || o.r, .01);
  const side = o.wall < 0 ? -1 : 1;
  const wallX = side < 0 ? WALL_MARGIN : W - WALL_MARGIN;
  const into = -side;
  const slide = clamp(o.vy / 1500, 0, 1);
  const s = clamp(slide * .22 + o.wallWob, -.10, .40);
  let lean = 0;
  if (o.wallTether) {
    /* lean the rounded top toward the cursor as it pulls away, so
       peeling feels responsive before the drop actually lets go */
    const base = r * .55;
    const span = Math.max(8, o.wallPeelX - base - 6);
    const pull = clamp((wallAwayFor(o, pointer.x) - base) / span, 0, 1);
    lean = pull * pull * (3 - 2 * pull);
  }
  const aTop = r * (.94 + s * .14);
  const aBot = r * (1.16 + s * .44);
  /* across-wall half-width keeps the egg's area at πr² before the wall
     contact flattens it; relaxRing then restores the lost area as bulge */
  const b = 2 * r * r / (aTop + aBot);
  const d = r * .76;
  const bx = wallX + into * (d + r * .10 * lean);
  const by = o.by;
  return {
    r, side, wallX, into, bx, by, s, lean, aTop, aBot, b, d,
    e1x: 0, e1y: r * (1 + s * .18), e2x: into * b, e2y: 0,
    ux: 0, uy: 1, top: by - aTop, bottom: by + aBot
  };
}

function stuckGeom() { return stuckGeomFor(drop); }

/* conservative half-heights along the pane used by the rolling physics
   (matches stuckGeom plus the small area-pressure bulge from flattening) */
function stuckReachFor(o) {
  const r = Math.max(o.rDraw || o.r, .01);
  const slide = clamp(o.vy / 1500, 0, 1);
  const s = clamp(slide * .22 + o.wallWob, -.10, .40);
  return {
    up: r * (.94 + s * .14) * 1.04,
    down: r * (1.16 + s * .44) * 1.04
  };
}

function stuckReach(r) {
  return stuckReachFor({ r, rDraw: r, vy: drop.vy, wallWob: drop.wallWob });
}

function wallBlobPoint(sg, th) {
  const c = Math.cos(th), sn = Math.sin(th);
  const t = (c >= 0 ? sg.aBot : sg.aTop) * c;
  const topness = clamp(-t / sg.aTop, 0, 1);
  const lift = sg.lean * sg.r * .30 * Math.pow(topness, 1.6);
  return { x: sg.bx + sg.into * (sn * sg.b + lift), y: sg.by + t };
}

function wallBlobShapeFor(o) {
  const sg = stuckGeomFor(o);
  const raw = [];
  const N = 96;
  for (let i = 0; i < N; i++) raw.push(wallBlobPoint(sg, TAU * i / N));
  const pts = relaxRing(raw, WALL_MARGIN);
  const centroid = polygonCentroid(pts, sg.bx, sg.by);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    mode: 'drop', ax: sg.bx, ay: sg.top, bx: sg.bx, by: sg.by,
    cx: centroid.x, cy: centroid.y, r: sg.r,
    ra: Math.hypot(sg.e1x, sg.e1y), rb: Math.hypot(sg.e2x, sg.e2y),
    rot: 0, ux: sg.ux, uy: sg.uy,
    d: sg.aTop + sg.aBot,
    e1x: sg.e1x, e1y: sg.e1y, e2x: sg.e2x, e2y: sg.e2y,
    ex: Math.max(sg.bx - minX, maxX - sg.bx),
    ey: Math.max(sg.by - minY, maxY - sg.by),
    pts, minX, maxX, minY, maxY
  };
}

function wallAwayFor(o, x) {
  const wallX = o.wall < 0 ? WALL_MARGIN : W - WALL_MARGIN;
  return o.wall < 0 ? x - wallX : wallX - x;
}

function wallAway(x) { return wallAwayFor(drop, x); }
function bridgePinchDist(r) { return r * 3.2 + 26; }

function stickToWall(side, fromAttached, now) {
  const r = Math.max(drop.r, drop.rDraw || 0, .01);
  drop.r = r;
  drop.rDraw = r;
  drop.state = 'stuck';
  drop.wall = side < 0 ? -1 : 1;
  const carry = fromAttached ? 0 : clamp(drop.vy, 0, WALL_MAX_V);
  drop.vx = 0; drop.vy = carry;
  drop.wallWob = 0;
  drop.wallWobV = fromAttached ? 0 : .9;
  const floor = H - 2;
  const reach = stuckReach(r);
  const minBy = reach.up + WALL_MARGIN;
  const maxBy = Math.max(minBy, floor - reach.down);
  drop.by = clamp(drop.by, minBy, maxBy);
  drop.wob = 0; drop.wobV = 0; drop.flyElong = 0; drop._flyG = null;
  /* a drop coming from the cursor stays tethered: it can be guided along
     the pane, peeled off by moving away, or released to roll down */
  drop.wallTether = fromAttached;
  drop.wallTetherY = drop.by - pointer.y;
  drop.wallPeelX = fromAttached ? r * 1.45 + 18 : 0;
  drop.stickCool = 0;
  drop.snapCool = 0;
  drop.grab = null;
  if (!fromAttached) drop.growStart = 0;
}

function peelFromWall(now) {
  if (drop.state !== 'stuck') return;
  const g = stuckGeom();
  drop.state = 'attached';
  drop.wall = 0; drop.wallTether = false; drop.wallPeelX = 0;
  drop.wallWob = 0; drop.wallWobV = 0;
  drop.wob = 0; drop.wobV = 0;
  drop.anchorX = pointer.x; drop.anchorY = pointer.y;
  drop.lastPX = pointer.x; drop.lastPY = pointer.y;
  /* keep the bulb where it is so peeling lifts it off smoothly instead
     of teleporting it under the cursor */
  drop.bx = g.bx; drop.by = g.by;
  drop.vx = clamp((pointer.x - g.bx) * 3.2, -700, 700);
  drop.vy = clamp(drop.vy, -300, 300);
  drop.pvx = 0; drop.pvy = 0; drop.rawVx = 0; drop.rawVy = 0; drop.pSpeed = 0;
  drop.rDraw = drop.r;
  drop.stickCool = .35;
  drop.snapCool = .55;
  drop.grab = null;
  drop.growStart = now - GROW_MS;
  drop.rMax = drop.r;
  drop.pointerDown = false;
  document.body.style.cursor = '';
  spawnBeads(g.wallX + g.into * 5, g.by, 2);
}

function dropFromWall(now) {
  if (drop.state !== 'stuck') return;
  const g = stuckGeom();
  const r = g.r;
  drop.state = 'flying';
  drop.bx = clamp(g.wallX + g.into * (r + 2), r, Math.max(r, W - r));
  drop.by = g.by;
  drop.vx = g.into * 150;
  drop.vy = clamp(drop.vy * .35 + 90, 90, 360);
  drop.rDraw = drop.r;
  drop.wall = 0; drop.wallTether = false; drop.wallPeelX = 0;
  drop.wallWob = 0; drop.wallWobV = 0;
  const wsp = Math.hypot(drop.vx, drop.vy) || 1;
  drop.faceX = drop.vx / wsp; drop.faceY = drop.vy / wsp;
  drop.wob = .05; drop.wobV = 1.25; drop.flyElong = 0; drop._flyG = null;
  drop.stickCool = .3;
  drop.grab = null;
  spawnBeads(g.wallX + g.into * 5, g.by, 2);
}

/* the stretched neck pinches off: most of the liquid stays clinging to
   the pane as a fresh wobbling blob, while the rest snaps back onto the
   cursor as a smaller teardrop */
function pinchFromWall(now) {
  if (drop.state !== 'stuck') return;
  const r = Math.max(drop.rDraw || drop.r, .01);
  const side = drop.wall < 0 ? -1 : 1;
  const wallX = side < 0 ? WALL_MARGIN : W - WALL_MARGIN;
  const into = -side;
  const rCur = r * .76;
  const rWall = r * Math.sqrt(Math.max(.2, 1 - .76 * .76));
  residuals.push({
    wall: side, by: drop.by, r: rWall, rDraw: rWall,
    vy: drop.vy, wallWob: 0, wallWobV: 1.25,
    wallTether: false, wallPeelX: 0
  });
  const breakX = clamp(pointer.x + (wallX - pointer.x) * .16, 2, W - 2);
  const breakY = clamp(pointer.y + (drop.by - pointer.y) * .18, 2, H - 2);
  spawnBeads(breakX, breakY, 3);
  drop.state = 'attached';
  drop.wall = 0; drop.wallTether = false; drop.wallPeelX = 0;
  drop.wallWob = 0; drop.wallWobV = 0;
  drop.r = rCur; drop.rDraw = rCur; drop.rMax = rCur;
  drop.growStart = now - GROW_MS;
  drop.anchorX = pointer.x; drop.anchorY = pointer.y;
  drop.lastPX = pointer.x; drop.lastPY = pointer.y;
  drop.bx = pointer.x;
  drop.by = pointer.y + neckRest(rCur) + HANG_G / SPRING_K;
  drop.vx = 0; drop.vy = 0; drop.pvx = 0; drop.pvy = 0;
  drop.rawVx = 0; drop.rawVy = 0; drop.pSpeed = 0;
  drop.wob = .06; drop.wobV = -1.7;
  drop.stickCool = .35; drop.snapCool = .55;
  drop.grab = null; drop.pointerDown = false;
  drop._flyG = null;
  document.body.style.cursor = '';
}

function stepResiduals(dt) {
  if (!residuals.length) return;
  const floor = H - 2;
  for (let i = residuals.length - 1; i >= 0; i--) {
    const b = residuals[i];
    b.wallWobV += ((0 - b.wallWob) * 110 - b.wallWobV * 9) * dt;
    b.wallWob += b.wallWobV * dt;
    b.wallWob = clamp(b.wallWob, -.14, .26);
    b.vy = Math.min(WALL_MAX_V, b.vy + (WALL_G - WALL_DRAG * b.vy) * dt);
    b.by += b.vy * dt;
    const reach = stuckReachFor(b);
    const minBy = reach.up + WALL_MARGIN;
    const maxBy = Math.max(minBy, floor - reach.down);
    if (b.by < minBy) { b.by = minBy; b.vy = Math.max(b.vy, 0); }
    if (b.by >= maxBy) {
      b.by = maxBy;
      const side = b.wall, wallX = side < 0 ? WALL_MARGIN : W - WALL_MARGIN;
      const into = -side;
      const gv = Math.max(260, b.vy);
      const ix = clamp(wallX + into * b.r * 1.15, b.r * 1.05, Math.max(b.r * 1.05, W - b.r * 1.05));
      splashDrop('floor', ix, floor, into * b.r * .9, gv, b.r);
      residuals.splice(i, 1);
      continue;
    }
    b._g = wallBlobShapeFor(b);
  }
}

function flyAxis() {
  let fx = drop.faceX, fy = drop.faceY;
  const fl = Math.hypot(fx, fy);
  if (fl < 1e-4) { fx = 0; fy = 1; } else { fx /= fl; fy /= fl; }
  return { ux: fx, uy: fy, nx: fy, ny: -fx };
}

/* Free-falling drop: surface tension keeps a slow drop round, while
   dynamic pressure stretches it along its path into a rounded leading
   bulb with a tapered trailing tail (a teardrop aligned with velocity).
   The tail exponent and lengths grow smoothly with the Weber-like
   speed²·radius term, and the outline is rescaled across the flow so
   the enclosed area stays πr² (volume conservation). Capillary wobble
   (drop.wob) rings down around that equilibrium. relaxRing() then
   applies the same surface-tension smoothing, area pressure and soft
   wall push-back as the clinging drop, so wall contact flattens the
   drop against the pane and bulges the free side instead of clipping. */
function flyGeom() {
  const r = Math.max(drop.rDraw || drop.r, .01);
  const { ux, uy, nx, ny } = flyAxis();
  const e = clamp(drop.flyElong, -.14, 1.12);
  const t = Math.max(0, e);
  const alpha = .5 + .28 * t, beta = .5;
  const La = r * (1 + .19 * e), Lt = r * (1 + .48 * e);
  const peak = Math.pow(alpha / (alpha + beta), alpha) *
    Math.pow(beta / (alpha + beta), beta);
  const N = 44;
  const local = [];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    local.push({
      x: -Lt + (La + Lt) * s,
      y: Math.pow(s, alpha) * Math.pow(1 - s, beta) / peak
    });
  }
  for (let i = N - 1; i >= 1; i--) {
    const s = i / N;
    local.push({
      x: -Lt + (La + Lt) * s,
      y: -Math.pow(s, alpha) * Math.pow(1 - s, beta) / peak
    });
  }
  const a0 = Math.abs(polygonArea(local));
  const k = a0 > 1e-4 ? Math.PI * r * r / a0 : 1;
  for (const p of local) p.y *= k;
  const lc = polygonCentroid(local, 0, 0);
  /* unrelaxed extents drive wall/floor collision and sticking so contact
     is detected on the true teardrop outline, not its relaxed clamp */
  let rawMinX = Infinity, rawMaxX = -Infinity, rawMinY = Infinity, rawMaxY = -Infinity;
  const raw = [];
  for (const p of local) {
    const lx = p.x - lc.x, ly = p.y - lc.y;
    const x = drop.bx + lx * ux + ly * nx;
    const y = drop.by + lx * uy + ly * ny;
    raw.push({ x, y });
    if (x < rawMinX) rawMinX = x;
    if (x > rawMaxX) rawMaxX = x;
    if (y < rawMinY) rawMinY = y;
    if (y > rawMaxY) rawMaxY = y;
  }
  const pts = relaxRing(raw, WALL_MARGIN);
  const centroid = polygonCentroid(pts, drop.bx, drop.by);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const e1x = r * (1 + .15 * t) * ux, e1y = r * (1 + .15 * t) * uy;
  const e2x = k * nx, e2y = k * ny;
  return {
    mode: 'drop', ax: drop.bx - ux * La, ay: drop.by - uy * La,
    bx: drop.bx, by: drop.by, cx: centroid.x, cy: centroid.y, r,
    ra: Math.hypot(e1x, e1y), rb: Math.hypot(e2x, e2y),
    rot: Math.atan2(uy, ux), ux, uy, d: Math.max(La, Lt),
    e1x, e1y, e2x, e2y,
    ex: Math.max(drop.bx - minX, maxX - drop.bx),
    ey: Math.max(drop.by - minY, maxY - drop.by),
    pts, minX, maxX, minY, maxY,
    rawMinX, rawMaxX, rawMinY, rawMaxY
  };
}

/* Liquid bridge while a cursor-tethered drop clings to the pane: a
   curved tapering neck runs from the cursor apex to the wall blob's
   shoulder, merging into the blob's rounded outline. The whole outline
   is relaxed with a fixed πr² area target so stretching the neck thins
   it and draws volume from the blob, like surface tension conserving
   liquid volume before pinch-off. */
function stuckBridgeShape(sg, stretch) {
  const r = sg.r;
  const ax = clamp(pointer.x, WALL_MARGIN, Math.max(WALL_MARGIN, W - WALL_MARGIN));
  const ay = clamp(pointer.y, WALL_MARGIN, Math.max(WALL_MARGIN, H - WALL_MARGIN));
  /* attachment direction on the egg facing the cursor */
  const vt = (ay - sg.by) / Math.max(1, (sg.aTop + sg.aBot) * .5);
  const vs = (ax - sg.bx) * sg.into / Math.max(1, sg.b);
  const thA = Math.atan2(vs, vt);
  const spread = .44;
  const th1 = thA - spread, th2 = thA + spread;
  const P1 = wallBlobPoint(sg, th1), P2 = wallBlobPoint(sg, th2);
  let chx = P2.x - P1.x, chy = P2.y - P1.y;
  const chord = Math.hypot(chx, chy) || 1;
  chx /= chord; chy /= chord;
  const bxm = (P1.x + P2.x) * .5, bym = (P1.y + P2.y) * .5;
  const dx = bxm - ax, dy = bym - ay;
  const len = Math.hypot(dx, dy) || 1;
  const sag = Math.min(34, len * .07);
  const cx = ax + dx * .45, cy = ay + dy * .45 + sag;
  const pt = t => {
    const u = 1 - t;
    return {
      x: u * u * ax + 2 * u * t * cx + t * t * bxm,
      y: u * u * ay + 2 * u * t * cy + t * t * bym
    };
  };
  const nrm = t => {
    const u = 1 - t;
    const tx = 2 * u * (cx - ax) + 2 * t * (bxm - cx);
    const ty = 2 * u * (cy - ay) + 2 * t * (bym - cy);
    const tl = Math.hypot(tx, ty) || 1;
    return { x: -ty / tl, y: tx / tl };
  };
  const nEnd = nrm(1);
  const sign = nEnd.x * chx + nEnd.y * chy >= 0 ? 1 : -1;
  const st = clamp(stretch, 0, 1);
  const wA = Math.max(2.0, r * .26 * Math.pow(1 - Math.pow(st, 1.7), 1.05) + .6);
  const w1 = chord * .5;
  const M = 14, K = 64;
  const sideA = [], sideB = [];
  for (let i = 1; i <= M; i++) {
    const t = i / M;
    const p = pt(t);
    let n = nrm(t);
    n = { x: n.x * sign, y: n.y * sign };
    const bl = clamp((t - .72) / .28, 0, 1);
    const fb = bl * bl * (3 - 2 * bl);
    if (fb > 0) {
      n.x = n.x * (1 - fb) + chx * fb;
      n.y = n.y * (1 - fb) + chy * fb;
      const nl = Math.hypot(n.x, n.y) || 1;
      n.x /= nl; n.y /= nl;
    }
    const w = (wA + (w1 - wA) * Math.pow(t, 1.9)) * (1 + .07 * Math.sin(Math.PI * t));
    sideA.push({ x: p.x + n.x * w, y: p.y + n.y * w });
    sideB.push({ x: p.x - n.x * w, y: p.y - n.y * w });
  }
  sideA[M - 1] = { x: P2.x, y: P2.y };
  sideB[M - 1] = { x: P1.x, y: P1.y };
  const raw = [{ x: ax, y: ay }];
  for (const p of sideA) raw.push(p);
  for (let i = 1; i < K; i++) {
    const th = th2 + (th1 + TAU - th2) * i / K;
    raw.push(wallBlobPoint(sg, th));
  }
  for (let i = M - 1; i >= 0; i--) raw.push(sideB[i]);
  const pts = relaxRing(raw, WALL_MARGIN, Math.PI * r * r, 192);
  const centroid = polygonCentroid(pts, sg.bx, sg.by);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    mode: 'drop', bridge: true, ax, ay, bx: sg.bx, by: sg.by,
    cx: centroid.x, cy: centroid.y, r,
    ra: Math.hypot(sg.e1x, sg.e1y), rb: Math.hypot(sg.e2x, sg.e2y),
    rot: 0, ux: sg.ux, uy: sg.uy, d: sg.aTop + sg.aBot,
    e1x: sg.e1x, e1y: sg.e1y, e2x: sg.e2x, e2y: sg.e2y,
    ex: Math.max(sg.bx - minX, maxX - sg.bx),
    ey: Math.max(sg.by - minY, maxY - sg.by),
    pts, minX, maxX, minY, maxY
  };
}

function pointerShape() {
  const r = Math.max(drop.rDraw, .01);
  if (drop.state === 'stuck') {
    if (drop.wallTether) {
      const away = wallAway(pointer.x);
      const startAway = drop.wallPeelX;
      if (away > startAway + .5) {
        const sg = stuckGeom();
        const stretch = clamp((away - startAway) / Math.max(1, bridgePinchDist(r) - startAway), 0, 1.2);
        return stuckBridgeShape(sg, stretch);
      }
    }
    return wallBlobShapeFor(drop);
  }
  if (drop.state !== 'attached') {
    if (drop.state === 'flying') return drop._flyG || flyGeom();
    const bx = drop.bx, by = drop.by;
    return {
      mode: 'circle', ax: bx, ay: by - r, bx, by, cx: bx, cy: by,
      r, ra: r, rb: r, rot: 0, ux: 0, uy: 1, d: r,
      e1x: 0, e1y: r, e2x: r, e2y: 0, ex: r, ey: r, pts: null,
      minX: bx - r, maxX: bx + r, minY: by - r, maxY: by + r
    };
  }
  const ax = clamp(drop.anchorX, 0, W), ay = clamp(drop.anchorY, 0, H);
  const rawBx = drop.bx, rawBy = drop.by;
  const wob = drop.wob;
  const raBase = r * (1 + wob);
  const rbBase = r / Math.sqrt(1 + wob);
  let dx = rawBx - ax, dy = rawBy - ay, d = Math.hypot(dx, dy);
  let ux = 0, uy = 1;
  if (d > .0001) { ux = dx / d; uy = dy / d; } else { d = .0001; }
  let nx = uy, ny = -ux;

  /* bulb ellipse basis: e1 runs along the neck, e2 across it */
  let e1x = raBase * ux, e1y = raBase * uy;
  let e2x = rbBase * nx, e2y = rbBase * ny;
  const ex0 = Math.hypot(e1x, e2x), ey0 = Math.hypot(e1y, e2y);

  /* how far the unconstrained drop pushes past each window edge;
     at the top the cursor root itself is what presses against the frame */
  const pushX = Math.max(0, ex0 - (rawBx - WALL_MARGIN), ex0 - (W - WALL_MARGIN - rawBx));
  const pushY = Math.max(0, ey0 - (rawBy - WALL_MARGIN), ey0 - (H - WALL_MARGIN - rawBy), ey0 - (ay - WALL_MARGIN));
  const txRaw = clamp(pushX / ex0, 0, 1), tyRaw = clamp(pushY / ey0, 0, 1);
  /* ease the squash in so contact does not kink where a wall is first touched */
  const tx = txRaw * txRaw * (3 - 2 * txRaw), ty = tyRaw * tyRaw * (3 - 2 * tyRaw);
  let sx = 1, sy = 1;
  if (tx > 0 || ty > 0) {
    const fx = 1 - WALL_SQUASH * tx, fy = 1 - WALL_SQUASH * ty;
    if (tx > 0 && ty > 0) {
      const area = 1 / Math.sqrt(fx * fy);
      sx = fx * area; sy = fy * area;
    } else if (tx > 0) {
      sx = fx; sy = 1 / fx;
    } else {
      sy = fy; sx = 1 / fy;
    }
  }

  /* flatten against the window border, bulge along it, then re-aim the bulb from
     the cursor at its fitted centre so the teardrop neck always leaves the root */
  let bx = rawBx, by = rawBy, halfX = ex0, halfY = ey0;
  for (let pass = 0; pass < 5; pass++) {
    e1x = raBase * ux * sx; e1y = raBase * uy * sy;
    e2x = rbBase * nx * sx; e2y = rbBase * ny * sy;
    halfX = Math.hypot(e1x, e2x); halfY = Math.hypot(e1y, e2y);
    const loX = WALL_MARGIN + halfX, hiX = W - WALL_MARGIN - halfX;
    const loY = WALL_MARGIN + halfY, hiY = H - WALL_MARGIN - halfY;
    const nbx = loX <= hiX ? clamp(rawBx, loX, hiX) : W * .5;
    const nby = loY <= hiY ? clamp(rawBy, loY, hiY) : H * .5;
    let ndx = nbx - ax, ndy = nby - ay, nd = Math.hypot(ndx, ndy);
    let nux = 0, nuy = 1;
    if (nd > .0001) { nux = ndx / nd; nuy = ndy / nd; }
    const settled = Math.abs(nbx - bx) < .01 && Math.abs(nby - by) < .01 &&
      Math.abs(nux - ux) < .00005 && Math.abs(nuy - uy) < .00005;
    bx = nbx; by = nby; ux = nux; uy = nuy; d = Math.max(nd, .0001);
    nx = uy; ny = -ux;
    if (settled) break;
  }
  e1x = raBase * ux * sx; e1y = raBase * uy * sy;
  e2x = rbBase * nx * sx; e2y = rbBase * ny * sy;
  halfX = Math.hypot(e1x, e2x); halfY = Math.hypot(e1y, e2y);

  /* classic teardrop silhouette: a smooth tapered cone from the cursor
     apex down to the bulb's widest line, then an elliptical bulb base.
     Width follows sin(pi/2 * s) so the flanks stay convex and meet the
     bulb vertically without a neck crease; relaxRing softens the tip. */
  const det = e1x * e2y - e1y * e2x;
  let rho = Infinity;
  if (Math.abs(det) > 1e-4) {
    const adx = ax - bx, ady = ay - by;
    const c1 = (adx * e2y - ady * e2x) / det;
    const c2 = (e1x * ady - e1y * adx) / det;
    rho = Math.hypot(c1, c2);
  }
  const anchorInside = rho < 1.04;
  const TAPER_W = .86;
  const raw = [];
  let outE2x = e2x, outE2y = e2y;
  if (anchorInside) {
    const blobN = 96;
    for (let i = 0; i < blobN; i++) {
      const th = TAU * i / blobN, c = Math.cos(th), s = Math.sin(th);
      raw.push({ x: bx + c * e1x + s * e2x, y: by + c * e1y + s * e2y });
    }
  } else {
    outE2x = e2x * TAPER_W; outE2y = e2y * TAPER_W;
    const sideN = 40;
    raw.push({ x: ax, y: ay });
    for (let i = 1; i <= sideN; i++) {
      const s = i / sideN, w = Math.sin(Math.PI * .5 * s);
      const mx = ax + (bx - ax) * s, my = ay + (by - ay) * s;
      raw.push({ x: mx - outE2x * w, y: my - outE2y * w });
    }
    const arcN = 56;
    for (let i = 1; i <= arcN; i++) {
      const th = Math.PI * 1.5 + Math.PI * i / arcN;
      const c = Math.cos(th), s = Math.sin(th);
      raw.push({ x: bx + c * e1x + s * outE2x, y: by + c * e1y + s * outE2y });
    }
    for (let i = sideN - 1; i >= 1; i--) {
      const s = i / sideN, w = Math.sin(Math.PI * .5 * s);
      const mx = ax + (bx - ax) * s, my = ay + (by - ay) * s;
      raw.push({ x: mx + outE2x * w, y: my + outE2y * w });
    }
  }

  const pts = relaxRing(raw, WALL_MARGIN);
  const centroid = polygonCentroid(pts, bx, by);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    mode: 'drop', ax, ay, bx, by, cx: centroid.x, cy: centroid.y,
    r, ra: Math.hypot(e1x, e1y), rb: Math.hypot(outE2x, outE2y),
    rot: Math.atan2(e1y, e1x), ux, uy, d,
    e1x, e1y, e2x: outE2x, e2y: outE2y, ex: halfX, ey: halfY,
    pts, minX, maxX, minY, maxY
  };
}

function shapePath(g, ox, oy) {
  const r = g.r;
  const bx = g.bx - ox, by = g.by - oy;
  if (g.mode === 'circle') {
    return `M${fmt(bx - r)} ${fmt(by)}A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(bx + r)} ${fmt(by)}A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(bx - r)} ${fmt(by)}Z`;
  }
  let d = '';
  for (let i = 0; i < g.pts.length; i++) {
    const p = g.pts[i];
    d += (i ? 'L' : 'M') + fmt(p.x - ox) + ' ' + fmt(p.y - oy);
  }
  return d + 'Z';
}

function stepParticles(dt) {
  if (!particles.length) return;
  const passes = Math.max(1, Math.ceil(dt / .017));
  const h = dt / passes;
  for (let pass = 0; pass < passes; pass++) {
    const floor = H - 2, xc = W * .5;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.t += h;
      if (p.t > 8) { particles.splice(i, 1); continue; }
      if (p.draining) {
        p.vx += ((xc - p.x) * 28 - p.vx * 9) * h;
        p.vy += ((floor - 3 - p.y) * 24 - p.vy * 9) * h;
        p.x += p.vx * h; p.y += p.vy * h;
        p.r *= Math.exp(-8.5 * h);
        if (p.r < .5) particles.splice(i, 1);
        continue;
      }
      p.vy += P_G * h;
      p.vx *= Math.exp(-.15 * h);
      p.vy *= Math.exp(-.04 * h);
      const onFloor = p.y + p.r >= floor - 1.5;
      if (onFloor) {
        p.vx += (xc - p.x) * DRAIN_PULL * h;
        p.vx *= Math.exp(-DRAIN_FRICTION * h);
      }
      p.x += p.vx * h; p.y += p.vy * h;
      if (p.x - p.r < 0) { p.x = p.r; if (p.vx < 0) p.vx *= -WALL_BOUNCE; }
      else if (p.x + p.r > W) { p.x = W - p.r; if (p.vx > 0) p.vx *= -WALL_BOUNCE; }
      if (p.y - p.r < 0) { p.y = p.r; if (p.vy < 0) p.vy *= -.35; }
      if (p.y + p.r >= floor) {
        p.y = floor - p.r;
        p.vx *= Math.exp(-.5 * h);
        if (p.vy > 60) p.vy = -p.vy * P_BOUNCE;
        else p.vy = 0;
      }
      if (Math.abs(p.x - xc) < 20 && p.y + p.r >= floor - 6) {
        p.draining = true;
        p.vx *= .35; p.vy = 0;
      }
    }

    for (let i = 0; i < particles.length; i++) {
      const a = particles[i];
      if (a.draining) continue;
      for (let j = i + 1; j < particles.length; j++) {
        const b = particles[j];
        if (b.draining) continue;
        const minD = (a.r + b.r) * .7;
        let dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        dx /= d; dy /= d;
        const overlap = (minD - d) * .5;
        const ma = a.r * a.r, mb = b.r * b.r, inv = 1 / (ma + mb);
        const wa = mb * inv, wb = ma * inv;
        a.x -= dx * overlap * wa; a.y -= dy * overlap * wa;
        b.x += dx * overlap * wb; b.y += dy * overlap * wb;
        const vn = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
        if (vn < 0) {
          const imp = -vn * 1.02;
          a.vx -= dx * imp * wa; a.vy -= dy * imp * wa;
          b.vx += dx * imp * wb; b.vy += dy * imp * wb;
        }
      }
    }

    for (const p of particles) {
      if (p.draining) continue;
      if (p.x < p.r) p.x = p.r;
      else if (p.x > W - p.r) p.x = W - p.r;
      if (p.y < p.r) { p.y = p.r; if (p.vy < 0) p.vy = 0; }
      else if (p.y > floor - p.r) { p.y = floor - p.r; if (p.vy > 0) p.vy = 0; }
    }
  }
  if (particles.length > 220) particles.length = 220;
}

function drawParticles() {
  /* no blurred glow fallback: the water stays transparent and only
     faint contour strokes + glints are painted in drawGlints() */
  if (!goo.hidden) { goo.hidden = true; gooCtx.clearRect(0, 0, W, H); }
}

function drawGlints() {
  const ctx = fxCtx;
  for (const p of particles) {
    const r = Math.max(.6, p.r);
    const fade = p.draining ? clamp(r / 3, .25, 1) : 1;
    /* glassy rim like the drop: bright upper-left arc fading to cool
       blue and a violet caustic bounce on the lower-right */
    const ring = ctx.createLinearGradient(p.x - r, p.y - r, p.x + r, p.y + r);
    ring.addColorStop(0, `rgba(248,253,255,${.9 * fade})`);
    ring.addColorStop(.42, `rgba(205,228,255,${.46 * fade})`);
    ring.addColorStop(.78, `rgba(170,200,250,${.24 * fade})`);
    ring.addColorStop(1, `rgba(167,139,250,${.55 * fade})`);
    ctx.strokeStyle = ring;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * .94, 0, TAU);
    ctx.clip();

    /* soft specular oval carried at the upper-left, as on the bulb */
    const sx = p.x - r * .36, sy = p.y - r * .4;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-.62);
    ctx.scale(1, .5);
    const oval = ctx.createRadialGradient(0, 0, 0, 0, 0, r * .62);
    oval.addColorStop(0, `rgba(255,255,255,${.74 * fade})`);
    oval.addColorStop(.42, `rgba(235,247,255,${.3 * fade})`);
    oval.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = oval;
    ctx.beginPath(); ctx.arc(0, 0, r * .62, 0, TAU); ctx.fill();
    ctx.restore();

    /* hot specular dot */
    ctx.shadowColor = `rgba(255,255,255,${.75 * fade})`;
    ctx.shadowBlur = r * .16;
    ctx.fillStyle = `rgba(255,255,255,${.95 * fade})`;
    ctx.beginPath();
    ctx.arc(sx - r * .1, sy + r * .05, Math.max(.55, r * .13), 0, TAU);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';

    /* violet caustic bounce inside the shadow side */
    const cx = p.x + r * .42, cy = p.y + r * .46;
    const bounce = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * .62);
    bounce.addColorStop(0, `rgba(196,176,255,${.52 * fade})`);
    bounce.addColorStop(.55, `rgba(167,139,250,${.2 * fade})`);
    bounce.addColorStop(1, 'rgba(167,139,250,0)');
    ctx.fillStyle = bounce;
    ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    ctx.restore();
  }
}

function dropMaxRadius(g) {
  const cx = g.cx ?? g.bx, cy = g.cy ?? g.by;
  if (!g.pts) return g.r;
  let maxR = g.r * .5;
  for (const p of g.pts) {
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d > maxR) maxR = d;
  }
  return maxR;
}

/* radial distance from the lens centre (polygon centroid) to the free
   surface for 64 directions; lets the refraction warp stay matched to
   the actual teardrop / wall-clinging outline as it deforms */
function rayRadii(g, cx, cy, maxR) {
  const bins = 320, radii = new Float32Array(bins);
  if (!g.pts) { radii.fill(g.r); return radii; }
  const pts = g.pts, n = pts.length;
  for (let k = 0; k < bins; k++) {
    const ang = TAU * k / bins, dx = Math.cos(ang), dy = Math.sin(ang);
    let minT = Infinity;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const ax = p.x - cx, ay = p.y - cy;
      const ex = q.x - p.x, ey = q.y - p.y;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-7) continue;
      const t = (ax * ey - ay * ex) / denom;
      const u = (ax * dy - ay * dx) / denom;
      if (t > 1e-3 && u >= -1e-4 && u <= 1 + 1e-4 && t < minT) minT = t;
    }
    radii[k] = Number.isFinite(minT) ? minT : maxR;
  }
  /* soften polygon facets so compression near the rim bends text smoothly */
  let tmp = new Float32Array(bins);
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k < bins; k++) {
      const a = radii[(k + bins - 1) % bins], b = radii[k], c = radii[(k + 1) % bins];
      tmp[k] = (a + 2 * b + c) * .25;
    }
    radii.set(tmp);
  }
  return radii;
}

/* Curved-surface refraction map for the SVG feDisplacementMap: at the
   centre the sample matches the 1.6x lens, and toward the rim the sample
   shifts outward smoothly so it lands on the live page at the outline.
   The image just inside the rim therefore matches the page outside (no
   hard zoom cut) while text bends and compresses around the curved flank. */
function updateRefractMap(g, minX, minY, stageW, stageH, cx, cy, maxR) {
  const mw = Math.max(40, Math.min(190, Math.round(stageW / 1.5)));
  const mh = Math.max(40, Math.min(240, Math.round(stageH / 1.5)));
  if (warpCanvas.width !== mw || warpCanvas.height !== mh) {
    warpCanvas.width = mw;
    warpCanvas.height = mh;
  }
  const img = warpCtx.createImageData(mw, mh);
  const data = img.data;
  const cxL = cx - minX, cyL = cy - minY;
  const radii = rayRadii(g, cx, cy, maxR);
  const bins = radii.length;
  const peak = Math.max(1, (MAG - 1) * maxR);
  for (let y = 0, idx = 0; y < mh; y++) {
    const py = (y + .5) * stageH / mh - cyL;
    for (let x = 0; x < mw; x++, idx += 4) {
      const px = (x + .5) * stageW / mw - cxL;
      const r2 = px * px + py * py;
      let ox = 0, oy = 0;
      if (r2 > 1e-4) {
        const r = Math.sqrt(r2);
        let ang = Math.atan2(py, px);
        if (ang < 0) ang += TAU;
        const fi = ang / TAU * bins;
        const i0 = Math.floor(fi) % bins;
        const i1 = (i0 + 1) % bins;
        const fr = fi - Math.floor(fi);
        const R = radii[i0] + (radii[i1] - radii[i0]) * fr;
        const u = r / Math.max(R, .001);
        /* keep the outward sweep continuous across the rim: clamping the
           radial factor only (not zeroing displacement) avoids a jump at
           the polygon edge, so the sample meets the page outside exactly */
        const f = Math.min(1, u * u);
        ox = px * f / maxR;
        oy = py * f / maxR;
      }
      data[idx] = Math.max(0, Math.min(255, Math.round(127.5 + 127.5 * ox)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(127.5 + 127.5 * oy)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  warpCtx.putImageData(img, 0, 0);
  refractMapEl.setAttribute('href', warpCanvas.toDataURL('image/png'));
  refractMapEl.setAttribute('x', '0');
  refractMapEl.setAttribute('y', '0');
  refractMapEl.setAttribute('width', String(stageW));
  refractMapEl.setAttribute('height', String(stageH));
  refractFilter.setAttribute('x', '0');
  refractFilter.setAttribute('y', '0');
  refractFilter.setAttribute('width', String(stageW));
  refractFilter.setAttribute('height', String(stageH));
  refractWarpEl.setAttribute('scale', String(2 * peak));
}

function updateLens(g) {
  if (drop.mctx && drop.mirror) {
    drop.mctx.clearRect(0, 0, drop.mirror.width, drop.mirror.height);
    drop.mctx.drawImage(c, 0, 0);
  }
  if (drop.iframes.length) {
    const reach = 220;
    for (const f of drop.iframes) {
      if (f.loaded) continue;
      if (g.bx + g.r + reach > f.rect.left && g.bx - g.r - reach < f.rect.right &&
          g.by + g.r + reach > f.rect.top && g.by - g.r - reach < f.rect.bottom) {
        f.loaded = true;
        f.el.src = f.src;
      }
    }
  }

  const cx = g.cx ?? g.bx, cy = g.cy ?? g.by;
  const maxR = dropMaxRadius(g);
  /* the warp samples up to MAG * R from the lens centre, so the filter
     box must extend far enough past the silhouette to contain that sweep */
  const pad = Math.ceil(6 + (MAG - 1) * maxR);
  const minX = Math.floor(g.minX - pad);
  const minY = Math.floor(g.minY - pad);
  const maxX = Math.ceil(g.maxX + pad);
  const maxY = Math.ceil(g.maxY + pad);
  const stageW = Math.max(1, maxX - minX);
  const stageH = Math.max(1, maxY - minY);
  stageEl.style.left = minX + 'px';
  stageEl.style.top = minY + 'px';
  stageEl.style.width = stageW + 'px';
  stageEl.style.height = stageH + 'px';
  warpEl.style.width = stageW + 'px';
  warpEl.style.height = stageH + 'px';
  updateRefractMap(g, minX, minY, stageW, stageH, cx, cy, maxR);
  const clip = `path("${shapePath(g, minX, minY)}")`;
  stageEl.style.clipPath = clip;
  stageEl.style.webkitClipPath = clip;

  const s = MAG;
  const X = cx - s * cx;
  const Y = cy - s * (cy + drop.scrollY);
  sourceEl.style.transform = `translate3d(${fmt(X - minX)}px,${fmt(Y - minY)}px,0) scale(${s})`;
  lensEl.style.opacity = '1';
}

function stepDrop(now) {
  const dt = clamp((now - (drop.lastT || now)) / 1000, .001, .05);
  drop.lastT = now;
  if (drop.stickCool > 0) drop.stickCool = Math.max(0, drop.stickCool - dt);
  if (drop.snapCool > 0) drop.snapCool = Math.max(0, drop.snapCool - dt);

  if (drop.state === 'holding' && now - drop.t0 >= HOLD_MS) activateDrop(now);

  let g = null, path = null;
  drop._flyG = null;

  if (drop.state === 'attached') {
    const gp = clamp((now - drop.growStart) / GROW_MS, 0, 1);
    const rMax = drop.rMax || MAX_R;
    drop.r = rMax * gp * gp * (3 - 2 * gp);
    drop.rDraw = drop.r * (1 + Math.sin(now * .011) * .004);
    drop.anchorX = pointer.x;
    drop.anchorY = pointer.y;

    const rawVx = (drop.anchorX - drop.lastPX) / dt;
    const rawVy = (drop.anchorY - drop.lastPY) / dt;
    drop.rawVx = rawVx; drop.rawVy = rawVy;
    drop.lastPX = drop.anchorX; drop.lastPY = drop.anchorY;
    const aV = 1 - Math.exp(-dt * 28);
    drop.pvx += (rawVx - drop.pvx) * aV;
    drop.pvy += (rawVy - drop.pvy) * aV;
    drop.pSpeed = Math.hypot(drop.pvx, drop.pvy);

    const hang = NECK + drop.r * .92;
    const L0 = neckRest(drop.r);
    const steps = Math.max(1, Math.ceil(dt / .01));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      let dx = drop.bx - drop.anchorX, dy = drop.by - drop.anchorY;
      let d = Math.hypot(dx, dy);
      let ux = 0, uy = 1;
      if (d > .0001) { ux = dx / d; uy = dy / d; } else { d = .0001; }
      /* a hanging drop only pulls on the cursor when the neck is taut;
         never push the bulb away when the cursor is closer than rest */
      const ext = Math.max(0, d - L0);
      const ax = -ux * SPRING_K * ext - (drop.vx - drop.pvx) * SPRING_CX;
      const ay = -uy * SPRING_K * ext - drop.vy * SPRING_CY + HANG_G;
      drop.vx += ax * h;
      drop.vy += ay * h;
      drop.bx += drop.vx * h;
      drop.by += drop.vy * h;
    }

    const dx = drop.bx - drop.anchorX, dy = drop.by - drop.anchorY;
    const d = Math.hypot(dx, dy) || .0001;
    const ux = dx / d, uy = dy / d;
    const stretch = d - hang;
    const radialRel = (drop.vx - drop.pvx) * ux + (drop.vy - drop.pvy) * uy;
    const wobTarget = clamp(stretch * .004 + radialRel * .0001, -.09, .2);
    for (let i = 0; i < steps; i++) {
      const wa = (wobTarget - drop.wob) * WOBBLE_K - drop.wobV * WOBBLE_C;
      drop.wobV += wa * h;
      drop.wob += drop.wobV * h;
    }
    drop.wob = clamp(drop.wob, -.13, .28);

    /* a fast slam into any edge also bursts even while still attached */
    const gripR = drop.rDraw * .86;
    const edgeOut = (x) => Math.max(0, x);
    let burst = false;
    if (drop.r > 14) {
      const downSp = Math.max(edgeOut(drop.vy), edgeOut(drop.pvy));
      const upSp = Math.max(edgeOut(-drop.vy), edgeOut(-drop.pvy));
      const leftSp = Math.max(edgeOut(-drop.vx), edgeOut(-drop.pvx));
      const rightSp = Math.max(edgeOut(drop.vx), edgeOut(drop.pvx));
      if (drop.by + drop.rDraw >= H - WALL_MARGIN - 1 && downSp >= SLAM_SPEED) {
        burstDrop('floor', drop.bx, H - 2, drop.vx,
          drop.vy > 0 ? Math.max(drop.vy, drop.pvy) : drop.pvy, drop.rDraw);
        burst = true;
      } else if (pointer.y <= WALL_MARGIN + 1 && upSp >= SLAM_SPEED) {
        burstDrop('ceiling', drop.bx, 0, drop.vx,
          drop.vy < 0 ? Math.min(drop.vy, drop.pvy) : drop.pvy, drop.rDraw);
        burst = true;
      } else if (drop.stickCool <= 0 && drop.bx - gripR <= WALL_MARGIN + 1 && leftSp >= SLAM_SPEED) {
        burstDrop('left', 0, drop.by, Math.min(drop.vx, drop.pvx), drop.vy, drop.rDraw);
        burst = true;
      } else if (drop.stickCool <= 0 && drop.bx + gripR >= W - WALL_MARGIN - 1 && rightSp >= SLAM_SPEED) {
        burstDrop('right', W, drop.by, Math.max(drop.vx, drop.pvx), drop.vy, drop.rDraw);
        burst = true;
      }
    }
    /* the teardrop bulb touching a vertical pane adheres to it: the
       neck lets go and the drop becomes a clinging rolling drop */
    if (!burst && drop.state === 'attached') {
      let stickSide = 0;
      if (drop.bx - gripR <= WALL_MARGIN + 1) stickSide = -1;
      else if (drop.bx + gripR >= W - WALL_MARGIN - 1) stickSide = 1;
      if (stickSide && drop.r > 14 && drop.stickCool <= 0) {
        stickToWall(stickSide, true, now);
      } else if (drop.snapCool <= 0 && now - drop.growStart > 320 && ((drop.pSpeed > 120 && stretch > SNAP_STRETCH) || drop.pSpeed > SNAP_SPEED)) {
        detachDrop('snap');
      }
    }
  } else if (drop.state === 'flying') {
    drop.vy += FLY_G * dt;
    drop.vx *= Math.exp(-.2 * dt);
    drop.vy *= Math.exp(-.025 * dt);
    drop.bx += drop.vx * dt;
    drop.by += drop.vy * dt;
    const rr = drop.rDraw = Math.max(drop.r, .01);
    const speed = Math.hypot(drop.vx, drop.vy);
    /* align the fall axis smoothly with the direction of travel */
    if (speed > 30) {
      const tvx = drop.vx / speed, tvy = drop.vy / speed;
      const aA = 1 - Math.exp(-dt * 16);
      const nfx = drop.faceX + (tvx - drop.faceX) * aA;
      const nfy = drop.faceY + (tvy - drop.faceY) * aA;
      const nfl = Math.hypot(nfx, nfy) || 1;
      drop.faceX = nfx / nfl; drop.faceY = nfy / nfl;
    }
    /* capillary wobble: surface tension restores the equilibrium shape,
       viscosity damps it, letting the drop ring briefly after release */
    const steps = Math.max(1, Math.ceil(dt / .01));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const wa = -WOBBLE_K * drop.wob - WOBBLE_C * drop.wobV;
      drop.wobV += wa * h;
      drop.wob += drop.wobV * h;
    }
    drop.wob = clamp(drop.wob, -.16, .18);
    /* Weber-like deformation: grows with speed² and drop radius, so
       smaller / slower drops stay near-spherical, fast big drops taper */
    const qs = clamp(speed / 1500, 0, 1.45);
    const we = (rr / MAX_R) * qs * qs;
    drop.flyElong = clamp(clamp(we, -.04, .92) + drop.wob, -.14, 1.12);
    const fg = drop._flyG = flyGeom();
    const floor = H - 2;
    if (fg.rawMaxY >= floor) {
      /* floor splash: crown sprays up/outward, biased by travel direction */
      burstDrop('floor', drop.bx, floor, drop.vx, Math.max(drop.vy, 0), rr);
    } else if (fg.rawMinY <= 0) {
      /* ceiling splash: spray bursts down and sideways below the impact */
      burstDrop('ceiling', drop.bx, 0, drop.vx, drop.vy, rr);
    } else {
      const hitLeft = fg.rawMinX <= WALL_MARGIN;
      const hitRight = fg.rawMaxX >= W - WALL_MARGIN;
      if (hitLeft || hitRight) {
        const side = hitLeft ? -1 : 1;
        const impact = Math.max(0, hitLeft ? -drop.vx : drop.vx);
        if (drop.stickCool <= 0 && impact >= WALL_SPLASH_SPEED) {
          /* flung hard into a side pane: burst outward into the room */
          burstDrop(hitLeft ? 'left' : 'right', hitLeft ? 0 : W,
            drop.by, drop.vx, drop.vy, rr);
        } else if (drop.stickCool <= 0) {
          /* gentle contact clings instead: roll down the pane, set the
             body against the wall by the true outline reach */
          const reach = side < 0 ? drop.bx - fg.rawMinX : fg.rawMaxX - drop.bx;
          drop.bx = side < 0 ? WALL_MARGIN + reach : W - WALL_MARGIN - reach;
          stickToWall(side, false, now);
        } else {
          if (fg.rawMinX < WALL_MARGIN) {
            drop.bx += WALL_MARGIN - fg.rawMinX;
            if (drop.vx < 0) drop.vx *= -.45;
          } else if (fg.rawMaxX > W - WALL_MARGIN) {
            drop.bx -= fg.rawMaxX - (W - WALL_MARGIN);
            if (drop.vx > 0) drop.vx *= -.45;
          }
        }
      }
    }
  } else if (drop.state === 'stuck') {
    /* sticking to a vertical pane: a cursor-tethered drop follows the
       pointer up/down the wall (and peels off when the cursor moves away),
       while a released drop runs down under near-free-fall gravity as a
       rounded bead that stretches and wobbles until it splashes */
    if (drop.growStart > 0 && now - drop.growStart < GROW_MS) {
      const gp = clamp((now - drop.growStart) / GROW_MS, 0, 1);
      drop.r = MAX_R * gp * gp * (3 - 2 * gp);
    }
    const r = Math.max(drop.r, .01);
    drop.rDraw = r;
    drop.wallWobV += ((0 - drop.wallWob) * 110 - drop.wallWobV * 9) * dt;
    drop.wallWob += drop.wallWobV * dt;
    drop.wallWob = clamp(drop.wallWob, -.14, .26);

    const floor = H - 2;
    const reach = stuckReach(r);
    const minBy = reach.up + WALL_MARGIN;
    const maxBy = Math.max(minBy, floor - reach.down);
    if (drop.wallTether) {
      if (wallAway(pointer.x) >= bridgePinchDist(r)) {
        pinchFromWall(now);
      } else {
        const targetY = clamp(pointer.y + drop.wallTetherY, minBy, maxBy);
        const ay = (targetY - drop.by) * WALL_TETHER_K - drop.vy * WALL_TETHER_C;
        drop.vy += ay * dt;
        drop.by += drop.vy * dt;
        if (targetY >= maxBy - .01 || drop.by >= maxBy - .6) drop.by = maxBy;
      }
    }
    if (drop.state === 'stuck') {
      if (!drop.wallTether) {
        if (drop.pointerDown && drop.grab) {
          /* grabbing a rolling drop holds it still until peeled or clicked */
          drop.vy = 0;
        } else {
          drop.vy += (WALL_G - WALL_DRAG * drop.vy) * dt;
          drop.vy = Math.min(drop.vy, WALL_MAX_V);
          drop.by += drop.vy * dt;
        }
      }
      drop.by = Math.max(drop.by, minBy);
      if (drop.by >= maxBy) {
        drop.by = maxBy;
        const gv = Math.max(260, drop.vy);
        const side = drop.wall;
        const wallX = side < 0 ? WALL_MARGIN : W - WALL_MARGIN;
        const into = -side;
        const ix = clamp(wallX + into * r * 1.15, r * 1.05, Math.max(r * 1.05, W - r * 1.05));
        burstDrop('floor', ix, floor, into * r * .9, gv, r);
      }
    }
  }

  stepBeads(dt);
  stepResiduals(dt);
  stepParticles(dt);
  if (particles.length) {
    updateSplashRefract();
    let rendered = false;
    if (fluidGl) {
      rendered = renderFluid(now);
      if (rendered) {
        fluid.hidden = false;
        if (!goo.hidden) { goo.hidden = true; gooCtx.clearRect(0, 0, W, H); }
      }
    }
    if (!rendered) drawParticles();
  } else {
    disableSplashRefract();
    if (!goo.hidden) { goo.hidden = true; gooCtx.clearRect(0, 0, W, H); }
    if (!fluid.hidden) fluid.hidden = true;
  }

  if (drop.state === 'attached' || drop.state === 'flying' || drop.state === 'stuck') {
    g = pointerShape();
    path = shapePath(g, 0, 0);
    updateLens(g);
  }

  const holdingRing = drop.state === 'holding' && now - drop.t0 >= HOLD_DELAY;
  if (!holdingRing && !g && !beads.length && !particles.length && !residuals.length) {
    if (!fx.hidden) { fxCtx.clearRect(0, 0, W, H); fx.hidden = true; }
    return;
  }
  fx.hidden = false;
  fxCtx.clearRect(0, 0, W, H);
  if (particles.length && !fluidGl) drawGlints();
  if (beads.length) drawBeads();
  if (holdingRing) drawHold(now);
  for (const b of residuals) {
    if (!b._g) b._g = wallBlobShapeFor(b);
    drawGlass(b._g, shapePath(b._g, 0, 0), 1, { vx: 0, vy: b.vy });
  }
  if (g) drawGlass(g, path, 1);
}

function drawHold(now) {
  const p = clamp((now - drop.t0) / HOLD_MS, 0, 1);
  const x = drop.anchorX, y = drop.anchorY;
  fxCtx.save();
  fxCtx.lineCap = 'round';
  fxCtx.lineWidth = 1.5;
  fxCtx.strokeStyle = 'rgba(167,139,250,.24)';
  fxCtx.beginPath(); fxCtx.arc(x, y, 14, 0, TAU); fxCtx.stroke();
  if (p > .002) {
    fxCtx.strokeStyle = 'rgba(196,181,253,.96)';
    fxCtx.shadowColor = 'rgba(167,139,250,.9)';
    fxCtx.shadowBlur = 8;
    fxCtx.beginPath(); fxCtx.arc(x, y, 14, -Math.PI / 2, -Math.PI / 2 + TAU * p); fxCtx.stroke();
  }
  fxCtx.fillStyle = `rgba(196,181,253,${.38 + .55 * p})`;
  fxCtx.shadowColor = 'rgba(167,139,250,.9)';
  fxCtx.shadowBlur = 8;
  fxCtx.beginPath(); fxCtx.arc(x, y, 1.8 + 2.6 * p, 0, TAU); fxCtx.fill();
  fxCtx.restore();
}

function drawGlass(g, path, alpha, vel) {
  const { bx, by, r } = g;
  if (r < .8) return;
  const v = vel || drop;
  const ctx = fxCtx;
  const pathObj = new Path2D(path);
  const cx = g.cx ?? bx, cy = g.cy ?? by;
  const hx = clamp(-v.vx * .008, -r * .08, r * .08);
  const hy = clamp(-v.vy * .006, -r * .06, r * .06);
  /* light comes from the upper left; offsets ride the centroid */
  const ldx = hx - r * .26;
  const ldy = hy - r * .30;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.clip(pathObj);

  /* clear center, cool rim: gradient anchored at the centroid and
     stretched slightly along the velocity vector */
  const speed = Math.hypot(v.vx, v.vy);
  ctx.save();
  ctx.translate(cx, cy);
  if (speed > 30) {
    const va = Math.atan2(v.vy, v.vx);
    const st = clamp(speed / 5200, 0, .1);
    ctx.rotate(va);
    ctx.scale(1 + st, 1 - st * .55);
    ctx.rotate(-va);
  }
  const g1 = ctx.createRadialGradient(ldx * .85, ldy * .85, r * .1, 0, 0, r * 1.12);
  g1.addColorStop(0, 'rgba(255,255,255,0)');
  g1.addColorStop(.7, 'rgba(170,205,255,0)');
  g1.addColorStop(.88, 'rgba(120,160,240,.06)');
  g1.addColorStop(1, 'rgba(120,160,240,0)');
  ctx.fillStyle = g1;
  ctx.fillRect(-r * 3.2, -r * 3.2, r * 6.4, r * 6.4);
  ctx.restore();

  /* soft caustic bloom opposite the light + lit haze, inside the clip */
  const caucx = cx - ldx * 1.35, caucY = cy - ldy * 1.35;
  const gc = ctx.createRadialGradient(caucx, caucY, r * .08, caucx, caucY, r * 1.05);
  gc.addColorStop(0, 'rgba(150,205,255,.11)');
  gc.addColorStop(.45, 'rgba(150,205,255,.045)');
  gc.addColorStop(1, 'rgba(150,205,255,0)');
  ctx.fillStyle = gc;
  ctx.fillRect(cx - r * 1.6, cy - r * 1.6, r * 3.2, r * 3.2);

  /* soft specular oval + hot dot, carried by the bulb basis */
  ctx.save();
  ctx.translate(bx, by);
  ctx.transform(g.e2x / r, g.e2y / r, g.e1x / r, g.e1y / r, 0, 0);
  const sx = hx - r * .36, sy = hy - r * .4;
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(-.62);
  ctx.scale(1.12, .4);
  const g2 = ctx.createRadialGradient(0, 0, 0, 0, 0, r * .34);
  g2.addColorStop(0, 'rgba(255,255,255,.64)');
  g2.addColorStop(.36, 'rgba(242,250,255,.28)');
  g2.addColorStop(.72, 'rgba(225,240,255,.07)');
  g2.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g2;
  ctx.beginPath(); ctx.arc(0, 0, r * .34, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.shadowColor = 'rgba(255,255,255,.82)';
  ctx.shadowBlur = r * .075;
  ctx.fillStyle = 'rgba(255,255,255,.94)';
  ctx.beginPath(); ctx.arc(sx - r * .07, sy + r * .02, Math.max(.9, r * .043), 0, TAU); ctx.fill();
  ctx.restore();

  /* clipped inner strokes: shift the same deformed outline toward the
     light (or away from it) so rims, sheen and caustics bend with the
     silhouette and wall contact instead of sitting on top as fixed arcs */
  const strokeRim = (dx, dy, stops, width, blur, shadow) => {
    ctx.save();
    ctx.translate(dx, dy);
    const grad = ctx.createLinearGradient(g.minX - dx, g.minY - dy, g.maxX - dx, g.maxY - dy);
    for (const st of stops) grad.addColorStop(st[0], st[1]);
    ctx.strokeStyle = grad;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (blur) { ctx.shadowColor = shadow; ctx.shadowBlur = blur; }
    ctx.stroke(pathObj);
    ctx.restore();
  };
  strokeRim(
    0, 0,
    [[0, 'rgba(6,10,24,.24)'], [.55, 'rgba(6,10,24,.1)'], [1, 'rgba(6,10,24,.2)']],
    Math.max(2, r * .085), 0, ''
  );
  strokeRim(
    ldx * .42, ldy * .42,
    [[0, 'rgba(255,255,255,.24)'], [.4, 'rgba(225,240,255,.1)'], [.68, 'rgba(200,225,255,0)']],
    Math.max(2, r * .2), r * .13, 'rgba(210,235,255,.42)'
  );
  strokeRim(
    ldx * .34, ldy * .34,
    [[0, 'rgba(255,255,255,1)'], [.4, 'rgba(238,249,255,.58)'], [.72, 'rgba(205,230,255,0)']],
    Math.max(1.2, r * .034), r * .09, 'rgba(225,243,255,.72)'
  );
  strokeRim(
    -ldx * .46, -ldy * .46,
    [[0, 'rgba(180,220,255,0)'], [.46, 'rgba(190,224,255,0)'], [.78, 'rgba(200,231,255,.42)'], [1, 'rgba(167,139,250,.34)']],
    Math.max(1.4, r * .055), r * .15, 'rgba(175,215,255,.5)'
  );
  strokeRim(
    -ldx * .72, -ldy * .72,
    [[0, 'rgba(215,240,255,0)'], [.42, 'rgba(215,240,255,0)'], [.76, 'rgba(236,249,255,.58)'], [1, 'rgba(255,255,255,.9)']],
    Math.max(1.4, r * .046), r * .11, 'rgba(225,244,255,.7)'
  );
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = alpha * .9;
  const rim = ctx.createLinearGradient(
    cx + ldx * 1.6, cy + ldy * 1.6,
    cx - ldx * 1.8, cy - ldy * 1.8
  );
  rim.addColorStop(0, 'rgba(245,252,255,.62)');
  rim.addColorStop(.36, 'rgba(205,228,255,.22)');
  rim.addColorStop(.72, 'rgba(160,190,245,.1)');
  rim.addColorStop(1, 'rgba(190,170,255,.3)');
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1;
  ctx.stroke(pathObj);
  ctx.restore();
}

function drawBeads() {
  for (const b of beads) {
    const a = clamp(1 - b.t / b.ttl, 0, 1);
    const gr = fxCtx.createRadialGradient(b.x - b.r * .3, b.y - b.r * .3, 0, b.x, b.y, b.r);
    gr.addColorStop(0, `rgba(255,255,255,${.9 * a})`);
    gr.addColorStop(.45, `rgba(196,181,253,${.55 * a})`);
    gr.addColorStop(1, `rgba(109,91,208,${.25 * a})`);
    fxCtx.fillStyle = gr;
    fxCtx.beginPath(); fxCtx.arc(b.x, b.y, b.r, 0, TAU); fxCtx.fill();
  }
}


/* ---------- site integration (base script owns pointer/glyph dragging) ---------- */
let pendingDrag = null;

addEventListener('pointerdown', (e) => {
  if (e.button === 2) {
    if (drop.state !== 'idle') abortAll();
    return;
  }
  if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
  const st = drop.state;
  if (st === 'attached') {
    pointer.x = e.clientX; pointer.y = e.clientY;
    drop.pointerDown = true;
    blockClick = true;
    document.documentElement.classList.add('drop-active');
    detachDrop('click');
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  if (st === 'stuck') {
    pointer.x = e.clientX; pointer.y = e.clientY;
    if (drop.wallTether) {
      drop.pointerDown = true;
      drop.grab = null;
      blockClick = true;
      document.documentElement.classList.add('drop-active');
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const g = pointerShape();
    const near = e.clientX > g.minX - 12 && e.clientX < g.maxX + 12 &&
      e.clientY > g.minY - 12 && e.clientY < g.maxY + 12;
    if (near) {
      drop.pointerDown = true;
      drop.grab = { x: pointer.x, y: pointer.y, away0: wallAway(pointer.x) };
      blockClick = true;
      document.documentElement.classList.add('drop-active');
      e.preventDefault();
    }
    e.stopImmediatePropagation();
    return;
  }
  if (st !== 'idle') {
    e.stopImmediatePropagation();
    return;
  }
  if (e.pointerType === 'touch') return;
  pointer.x = e.clientX; pointer.y = e.clientY;
  const t = e.target;
  const ui = t.closest && t.closest('a, summary, button, iframe, input, select, textarea, label, .name-menu');
  if (!ui) {
    const target = findGrabTarget(e.clientX, e.clientY);
    if (target) pendingDrag = { ...target, x: e.clientX, y: e.clientY };
  }
  startHold(e);
  if (!ui) e.stopImmediatePropagation();
}, true);

addEventListener('pointermove', (e) => {
  const st = drop.state;
  if (st === 'idle' && !pendingDrag) return;
  pointer.x = e.clientX; pointer.y = e.clientY;
  if (st === 'stuck') {
    if (drop.wallTether) {
      if (!drop.pointerDown) document.body.style.cursor = 'grab';
      e.stopImmediatePropagation();
      return;
    }
    if (drop.pointerDown) {
      if (drop.grab) {
        const away = wallAway(pointer.x);
        const r = drop.rDraw || drop.r;
        const clearW = r * .96 + 6;
        const peel = away > clearW && away > drop.grab.away0 + 14 &&
          Math.hypot(pointer.x - drop.grab.x, pointer.y - drop.grab.y) > 12;
        if (peel) peelFromWall(performance.now());
      }
      e.stopImmediatePropagation();
      return;
    }
    const g = pointerShape();
    const near = pointer.x > g.minX - 12 && pointer.x < g.maxX + 12 &&
      pointer.y > g.minY - 12 && pointer.y < g.maxY + 12;
    document.body.style.cursor = near ? 'grab' : '';
    e.stopImmediatePropagation();
    return;
  }
  if (pendingDrag) {
    if (Math.hypot(e.clientX - pendingDrag.x, e.clientY - pendingDrag.y) > GRAB_MOVE) {
      const target = pendingDrag;
      pendingDrag = null;
      beginDrag(target, e.clientX, e.clientY);
    }
    return;
  }
  if (drop.state === 'holding' && Math.hypot(e.clientX - drop.startX, e.clientY - drop.startY) > HOLD_MOVE) {
    pendingDrag = null;
    cancelHold();
    return;
  }
  if (drop.state === 'idle') return;
  e.stopImmediatePropagation();
}, true);

addEventListener('selectstart', (e) => {
  if (drag || pendingDrag || drop.state === 'attached' || drop.state === 'stuck') e.preventDefault();
});

addEventListener('dragstart', (e) => {
  if (drag || pendingDrag || drop.state === 'attached' || drop.state === 'flying' || drop.state === 'stuck') {
    e.preventDefault();
    return;
  }
  if (drop.state === 'holding') cancelHold();
});

function abortAll() {
  pendingDrag = null;
  if (drag) drag.thrown = true;
  drag = null;
  blockClick = false;
  abortDrop(true);
  document.body.style.cursor = '';
  document.documentElement.classList.remove('no-select', 'drop-active');
}

function releaseDrop(e) {
  if (e && e.button !== 0) return;
  const involved = pendingDrag || drag || drop.state !== 'idle' || drop.pointerDown || drop.grab;
  pendingDrag = null;
  if (drop.state === 'holding') cancelHold();
  else if (drop.state === 'attached' && drop.pointerDown) drop.pointerDown = false;
  else if (drop.state === 'stuck' && drop.pointerDown) {
    if (drop.wallTether) {
      drop.wallTether = false;
      drop.vy = clamp(Math.max(drop.vy, 0), 0, WALL_MAX_V);
    } else if (drop.grab) {
      dropFromWall(performance.now());
    }
  }
  drop.pointerDown = false;
  drop.grab = null;
  if (involved) {
    document.body.style.cursor = '';
    document.documentElement.classList.remove('no-select', 'drop-active');
  }
}
addEventListener('pointerup', releaseDrop, true);
addEventListener('pointercancel', abortAll, true);
/* non-capture: a capturing blur listener would also fire for element blurs
   (e.g. the focused name-menu button) and cancel a hold on the next press */
addEventListener('blur', abortAll);
addEventListener('contextmenu', () => {
  if (drop.state !== 'idle') abortAll();
}, true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) abortAll();
});

addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (drop.state === 'holding') cancelHold();
  else if (drop.state === 'attached') detachDrop('click');
});

addEventListener('scroll', () => {
  if (drop.state !== 'idle') abortDrop();
}, { passive: true });

function dropletFrame(now) {
  stepDrop(now);
  requestAnimationFrame(dropletFrame);
}

addEventListener('resize', () => {
  pendingDrag = null;
  abortDrop(true);
  resizeDroplet();
  setTimeout(primeSplashClones, 180);
});

resizeDroplet();
setTimeout(primeSplashClones, 180);
{
  const kbEl = document.getElementById('keyboard');
  if (kbEl) {
    kbEl.addEventListener('toggle', () => {
      destroySplashClones();
      if (!kbEl.open) return;
      requestAnimationFrame(() => primeSplashClones());
    });
    if (kbEl.open) requestAnimationFrame(() => primeSplashClones());
  }
}
requestAnimationFrame(dropletFrame);
