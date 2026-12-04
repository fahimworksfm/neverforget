/* ==========================================================================
   Living light
   Soft pools of light drifting behind the ring, drawn by one small WebGL
   shader. Calm and slow while there is time; hotter, faster and with a slow
   heartbeat once the siege starts. Mint and still once the week is done.

   Colours are not restated here. They come from the page's own pressure
   colours (--bg, --bg2, --light, --blob, --shade in styles.css), read again
   whenever the body's pressure or state changes, and eased toward so a
   change of mood is a slow shift rather than a cut.

   Decoration only, and built to cost as little as possible:
     - no WebGL at all: nothing happens and the CSS glow stays;
     - reduced motion: one still frame, no animation;
     - drawn at a fraction of screen resolution (the light is all blur, so
       nobody can tell) and at most 30 frames a second;
     - stops entirely while the app is in the background.
   ========================================================================== */

(() => {
  const SCALE = 0.35; // drawing resolution relative to CSS pixels
  const FRAME_MS = 1000 / 30;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const canvas = document.createElement('canvas');
  canvas.className = 'living-light';
  canvas.setAttribute('aria-hidden', 'true');

  const gl =
    canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return; // the CSS glow stays as it is

  const VERT = `
    attribute vec2 p;
    varying vec2 uv;
    void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }
  `;

  // Five soft blobs over a vertical gradient. Positions drift on slow,
  // incommensurate sine waves so the pattern never visibly repeats, and a
  // light domain warp keeps the edges from looking like perfect circles.
  const FRAG = `
    precision mediump float;
    varying vec2 uv;
    uniform float t;       // seconds, already scaled by the mood's speed
    uniform float aspect;  // width / height
    uniform float beat;    // 0..1 heartbeat pulse, siege only
    uniform vec3 bg, bg2, light, blob, shade;

    float pool(vec2 q, vec2 c, float r) {
      vec2 d = q - c;
      d.x *= aspect;
      return exp(-dot(d, d) / (r * r));
    }

    float hash(vec2 v) { return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      vec2 q = uv;
      q.y = 1.0 - q.y; // top of the screen is 0
      q += 0.025 * vec2(sin(q.y * 7.0 + t * 1.3), cos(q.x * 6.0 - t * 1.1));

      vec3 col = mix(bg, bg2, smoothstep(0.0, 1.0, q.y));

      // The big light sits behind the ring and swells with the heartbeat.
      vec2 c0 = vec2(0.38 + 0.10 * sin(t * 0.7), 0.30 + 0.05 * cos(t * 0.9));
      vec2 c1 = vec2(0.78 + 0.08 * cos(t * 0.5 + 1.0), 0.46 + 0.07 * sin(t * 0.6));
      vec2 c2 = vec2(0.30 + 0.09 * sin(t * 0.4 + 2.0), 0.82 + 0.05 * cos(t * 0.5));
      vec2 c3 = vec2(0.85 + 0.06 * sin(t * 0.8 + 3.0), 0.70 + 0.06 * cos(t * 0.7 + 1.0));
      vec2 c4 = vec2(0.50 + 0.12 * cos(t * 0.3 + 4.0), 1.02 + 0.03 * sin(t * 0.6));

      col = mix(col, shade, 0.95 * pool(q, c3, 0.26));
      col = mix(col, shade, 0.95 * pool(q, c4, 0.30));
      col = mix(col, blob, 0.90 * pool(q, c1, 0.27));
      col = mix(col, mix(light, bg, 0.25), 0.85 * pool(q, c2, 0.27));
      col = mix(col, light, 1.0 * pool(q, c0, 0.33 + 0.06 * beat));

      // A hair of noise stops the gradients from banding on cheap screens.
      col += (hash(gl_FragCoord.xy + t) - 0.5) / 255.0;
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  }
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const u = {};
  for (const name of ['t', 'aspect', 'beat', 'bg', 'bg2', 'light', 'blob', 'shade']) {
    u[name] = gl.getUniformLocation(prog, name);
  }

  // ------------------------------------------------------------- the mood

  const NAMES = ['bg', 'bg2', 'light', 'blob', 'shade'];
  const current = {};
  const target = {};

  function parseColor(str) {
    const probe = parseColor.ctx || (parseColor.ctx = document.createElement('canvas').getContext('2d'));
    probe.fillStyle = '#000';
    probe.fillStyle = str.trim() || '#000';
    const hex = probe.fillStyle; // normalised to #rrggbb or rgba()
    if (hex.startsWith('#')) {
      return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    }
    const m = hex.match(/[\d.]+/g) || [0, 0, 0];
    return m.slice(0, 3).map((v) => Number(v) / 255);
  }

  // How fast the light moves, and whether it has a pulse, for each mood.
  let speed = 0.05;
  let pulse = false;

  function readMood() {
    const cs = getComputedStyle(document.body);
    for (const n of NAMES) target[n] = parseColor(cs.getPropertyValue(`--${n}`));
    const level = Number(document.body.dataset.pressure || 1);
    const state = document.body.dataset.state;
    const resolved = state === 'done' || state === 'holiday';
    speed = resolved ? 0.035 : [0.05, 0.05, 0.07, 0.1, 0.2, 0.12][level] ?? 0.05;
    pulse = !resolved && level >= 4;
    // First reading: start at the target rather than easing in from black.
    if (!current.bg) for (const n of NAMES) current[n] = target[n].slice();
    if (reducedMotion.matches) draw(performance.now());
  }

  // The app re-applies the same mood every second; only a real change
  // counts.
  new MutationObserver((changes) => {
    if (changes.some((m) => m.oldValue !== document.body.getAttribute(m.attributeName))) readMood();
  }).observe(document.body, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['data-pressure', 'data-state'],
  });

  // ------------------------------------------------------------- drawing

  function resize() {
    const w = Math.max(1, Math.round(innerWidth * SCALE));
    const h = Math.max(1, Math.round(innerHeight * SCALE));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  let clock = 0; // mood-scaled time, so a speed change never jumps
  let last = performance.now();

  function draw(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    // With reduced motion the light never moves; only its colour follows
    // the mood.
    if (!reducedMotion.matches) clock += dt * speed * 10;

    // Ease colours toward the target over roughly two seconds.
    const k = reducedMotion.matches ? 1 : Math.min(1, dt * 1.5);
    for (const n of NAMES) {
      const c = current[n];
      const g = target[n];
      for (let i = 0; i < 3; i++) c[i] += (g[i] - c[i]) * k;
      gl.uniform3fv(u[n], c);
    }

    // A slow double-beat, like a heart, about once a second.
    const phase = (now / 1000) % 1.1;
    const beat = pulse && !reducedMotion.matches
      ? Math.exp(-Math.pow((phase - 0.1) / 0.06, 2)) + 0.6 * Math.exp(-Math.pow((phase - 0.32) / 0.06, 2))
      : 0;

    resize();
    gl.uniform1f(u.t, clock);
    gl.uniform1f(u.aspect, canvas.width / canvas.height);
    gl.uniform1f(u.beat, beat);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  let raf = 0;
  let lastFrame = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (now - lastFrame < FRAME_MS) return;
    lastFrame = now;
    draw(now);
  }

  function start() {
    if (raf || document.hidden) return;
    last = performance.now();
    if (reducedMotion.matches) {
      draw(last);
      return;
    }
    raf = requestAnimationFrame(loop);
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  reducedMotion.addEventListener?.('change', () => {
    stop();
    start();
  });
  addEventListener('resize', () => reducedMotion.matches && draw(performance.now()));

  // A lost GPU context (the phone reclaiming memory) falls back to the CSS
  // glow rather than leaving a blank layer over it.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    stop();
    document.documentElement.classList.remove('has-light');
    canvas.remove();
  });

  document.body.prepend(canvas);
  readMood();
  draw(performance.now());
  document.documentElement.classList.add('has-light');
  start();
})();
