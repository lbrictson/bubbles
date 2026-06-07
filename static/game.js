(function () {
  "use strict";

  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const scoreEl = document.getElementById("score");
  const fsBtn = document.getElementById("fs-btn");

  let width = 0;
  let height = 0;
  let dpr = 1;

  // Canvas sizing — scale the backing store by devicePixelRatio so drawing
  // stays crisp on high-density phone screens, but keep coordinates in CSS px.
  // We let CSS (#game { width:100vw; height:100dvh }) own the *display* size and
  // measure the element here rather than reading window.innerWidth/innerHeight —
  // those read stale on mobile at the instant fullscreenchange fires, whereas
  // the resolved element box is correct once layout settles. JS only sets the
  // backing store, never an inline width/height that would override the CSS.
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const rect = canvas.getBoundingClientRect();
    width = Math.round(rect.width) || window.innerWidth;
    height = Math.round(rect.height) || window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    reflowField();
  }
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", resize);

  // --- Fullscreen toggle (Fullscreen API, with webkit fallback). ---
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function toggleFullscreen() {
    try {
      if (fullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) exit.call(document);
      } else {
        const el = document.documentElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (req) {
          const p = req.call(el);
          if (p && p.catch) p.catch(function () {});
        }
      }
    } catch (e) {
      /* unsupported (e.g. iPhone Safari) — fail silently */
    }
  }

  function onFullscreenChange() {
    document.body.classList.toggle("is-fullscreen", !!fullscreenElement());
    // Mobile browsers often haven't reflowed to the new viewport at the instant
    // this event fires, so dimensions read stale. Re-measure now, on the next
    // frame, and once more after a short delay to catch late reflow (e.g. the
    // browser-chrome animation). resize() is idempotent, so the repeats are safe.
    resize();
    requestAnimationFrame(resize);
    setTimeout(resize, 250);
  }
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  // Use pointerup and stop propagation so the tap can't fall through to the
  // canvas and pop a bubble underneath the button.
  fsBtn.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
  fsBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    toggleFullscreen();
  });

  // Iridescent palette — bubbles pick a random hue but stay bright and soft.
  function randomHue() {
    return Math.floor(Math.random() * 360);
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  const bubbles = [];
  const pops = [];
  let score = 0;

  // --- Audio: synthesize a short "pop" with the Web Audio API (no asset files). ---
  let audioCtx = null;
  function getAudioCtx() {
    if (audioCtx === null) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    return audioCtx;
  }

  function playPop(radius) {
    try {
      const ac = getAudioCtx();
      if (!ac) return;
      const now = ac.currentTime;

      // Smaller bubble -> higher pitch. Map radius (16..56) to ~880..330 Hz, + detune.
      const norm = Math.min(1, Math.max(0, (radius - 16) / 40));
      const base = 880 - norm * 550;
      const freq = base * (0.94 + Math.random() * 0.12);

      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";

      // Fast downward pitch sweep gives the percussive "bloop".
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.5, now + 0.11);

      // Quick attack, exponential decay. Modest level so rapid popping isn't harsh.
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.22, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

      osc.connect(gain).connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    } catch (e) {
      /* audio is a nicety — never let it break gameplay */
    }
  }

  function createBubble(startBelow) {
    const radius = rand(16, 56);
    return {
      x: rand(radius, width - radius),
      // start just below the bottom edge (or anywhere if seeding the field)
      y: startBelow ? height + radius + rand(0, height) : height + radius,
      radius: radius,
      // smaller bubbles drift a touch faster for a lively feel
      speed: rand(28, 70) * (1 + (56 - radius) / 120),
      hue: randomHue(),
      wobbleAmp: rand(6, 24),
      wobbleFreq: rand(0.6, 1.8),
      phase: rand(0, Math.PI * 2),
      baseX: 0,
    };
  }

  function spawnBubble(startBelow) {
    const b = createBubble(startBelow);
    b.baseX = b.x;
    bubbles.push(b);
  }

  // Target count scales with width; recomputed on every resize so a larger
  // fullscreen viewport gets a fuller field and a smaller one trims down.
  let TARGET_BUBBLES = 0;

  function computeTarget() {
    TARGET_BUBBLES = Math.round(Math.min(28, Math.max(10, width / 28)));
  }

  // Reconcile the existing field to the current width/height after a resize:
  // recompute the target, clamp any bubble (and its wobble anchor) that now sits
  // outside the new bounds, and trim overflow. The frame loop refills lazily.
  function reflowField() {
    computeTarget();
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      const minX = b.radius;
      const maxX = Math.max(b.radius, width - b.radius);
      // Clamp the wobble anchor so sin() wobble can't push bubbles off-screen,
      // then snap the live x in too (handles the viewport shrinking, e.g. on
      // exiting fullscreen — otherwise bubbles get stranded off the right edge).
      b.baseX = Math.min(maxX, Math.max(minX, b.baseX));
      b.x = Math.min(maxX, Math.max(minX, b.x));
    }
    if (bubbles.length > TARGET_BUBBLES) {
      bubbles.length = TARGET_BUBBLES;
    }
  }

  // Seed the screen so it isn't empty on load.
  computeTarget();
  for (let i = 0; i < TARGET_BUBBLES; i++) {
    spawnBubble(true);
  }

  // Initial sizing — done here, after `bubbles` exists, because resize() now
  // calls reflowField() which reads the bubbles array.
  resize();

  function drawBubble(b) {
    const x = b.x;
    const y = b.y;
    const r = b.radius;

    // Soft translucent body with a radial gradient toward a glossy highlight.
    const grad = ctx.createRadialGradient(
      x - r * 0.35, y - r * 0.35, r * 0.1,
      x, y, r
    );
    grad.addColorStop(0, `hsla(${b.hue}, 90%, 85%, 0.95)`);
    grad.addColorStop(0.45, `hsla(${b.hue}, 80%, 65%, 0.45)`);
    grad.addColorStop(1, `hsla(${(b.hue + 40) % 360}, 80%, 55%, 0.28)`);

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Rim
    ctx.lineWidth = Math.max(1, r * 0.04);
    ctx.strokeStyle = `hsla(${b.hue}, 90%, 92%, 0.55)`;
    ctx.stroke();

    // Specular highlight
    ctx.beginPath();
    ctx.arc(x - r * 0.32, y - r * 0.34, r * 0.18, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.7)";
    ctx.fill();
  }

  function drawPop(p) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - p.t);
    // expanding ring
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.radius * (1 + p.t * 0.9), 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, p.radius * 0.12 * (1 - p.t));
    ctx.strokeStyle = `hsla(${p.hue}, 90%, 85%, 0.9)`;
    ctx.stroke();
    // droplets
    for (const d of p.bits) {
      ctx.beginPath();
      ctx.arc(p.x + d.dx * p.t, p.y + d.dy * p.t, d.r * (1 - p.t), 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 90%, 80%, 0.85)`;
      ctx.fill();
    }
    ctx.restore();
  }

  function popBubble(b) {
    const bits = [];
    const count = 6 + Math.floor(b.radius / 8);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + rand(-0.3, 0.3);
      const dist = b.radius * rand(1.0, 2.0);
      bits.push({
        dx: Math.cos(ang) * dist,
        dy: Math.sin(ang) * dist,
        r: rand(2, b.radius * 0.18),
      });
    }
    pops.push({ x: b.x, y: b.y, radius: b.radius, hue: b.hue, t: 0, bits: bits });
    playPop(b.radius);
    score++;
    scoreEl.textContent = score;
  }

  // Pop the topmost (last drawn) bubble under the pointer.
  function handlePointer(clientX, clientY) {
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      const dx = clientX - b.x;
      const dy = clientY - b.y;
      // generous hit area for fingertips
      const hit = b.radius + 6;
      if (dx * dx + dy * dy <= hit * hit) {
        popBubble(b);
        bubbles.splice(i, 1);
        return;
      }
    }
  }

  canvas.addEventListener("pointerdown", function (e) {
    e.preventDefault();
    // Mobile browsers block audio until a user gesture — unlock on first tap.
    const ac = getAudioCtx();
    if (ac && ac.state === "suspended") ac.resume();
    const rect = canvas.getBoundingClientRect();
    handlePointer(e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  let last = performance.now();

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    ctx.clearRect(0, 0, width, height);

    // Update + draw bubbles
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      b.y -= b.speed * dt;
      b.phase += b.wobbleFreq * dt;
      b.x = b.baseX + Math.sin(b.phase) * b.wobbleAmp;

      // Recycle bubbles that floated off the top.
      if (b.y + b.radius < -10) {
        bubbles.splice(i, 1);
        continue;
      }
      drawBubble(b);
    }

    // Keep the field populated endlessly.
    while (bubbles.length < TARGET_BUBBLES) {
      spawnBubble(false);
    }

    // Update + draw pop effects
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      p.t += dt * 2.2;
      if (p.t >= 1) {
        pops.splice(i, 1);
        continue;
      }
      drawPop(p);
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
