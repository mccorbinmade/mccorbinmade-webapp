/** MONT33 particle Earth. No runtime libraries; geography is bundled locally. */
const canvas = document.querySelector('#earth');
const motionButton = document.querySelector('#motion');
const motionLabel = document.querySelector('#motion-label');
const status = document.querySelector('#render-status');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = window.matchMedia('(pointer: coarse)');

let paused = reducedMotion.matches;
let width = 0, height = 0, pixelRatio = 1, centerX = 0, centerY = 0, radius = 0;
let geometry, offsets, velocities, screenData, count = 0;
let rotation = .42, lastTime = 0, frameId = 0, lastDraw = 0;
let pointer = { x: -1000, y: -1000, active: false };
let burst = { x: 0, y: 0, age: 10 };
let gl, ctx, program, buffer, glowSprite;
let pointScale;
let ready = false;
const STRIDE = 7;

function shader(type, source) {
  const result = gl.createShader(type);
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result));
  return result;
}

function setupRenderer() {
  gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) {
    ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas rendering is unavailable.');
    glowSprite = document.createElement('canvas');
    glowSprite.width = glowSprite.height = 32;
    const spriteContext = glowSprite.getContext('2d');
    const gradient = spriteContext.createRadialGradient(16, 16, 0, 16, 16, 16);
    gradient.addColorStop(0, 'rgba(190,231,163,1)');
    gradient.addColorStop(.18, 'rgba(190,231,163,.75)');
    gradient.addColorStop(.5, 'rgba(160,210,136,.14)');
    gradient.addColorStop(1, 'rgba(160,210,136,0)');
    spriteContext.fillStyle = gradient;
    spriteContext.fillRect(0, 0, 32, 32);
    return;
  }
  program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `
    attribute vec2 a_position;
    attribute float a_size;
    attribute vec4 a_color;
    uniform vec2 u_resolution;
    uniform float u_pixelRatio;
    varying vec4 v_color;
    void main() {
      gl_Position = vec4(a_position / u_resolution * vec2(2.0,-2.0) + vec2(-1.0,1.0), 0.0, 1.0);
      gl_PointSize = a_size * u_pixelRatio;
      v_color = a_color;
    }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    varying vec4 v_color;
    void main() {
      float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
      // A small luminous core surrounded by a broad, smoothly fading halo.
      float core = exp(-d*d*32.0);
      float glow = exp(-d*d*5.5) * 0.22;
      float alpha = (core + glow) * (1.0-smoothstep(0.75,1.0,d)) * v_color.a;
      gl_FragColor = vec4(v_color.rgb * alpha, alpha);
    }`));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Unable to link the Earth renderer.');
  gl.useProgram(program);
  buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [name, size, offset] of [['a_position', 2, 0], ['a_size', 1, 2], ['a_color', 4, 3]]) {
    const attribute = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
  }
  gl.enable(gl.BLEND);
  // Additive light keeps both hemispheres visible without depth occlusion.
  gl.blendFunc(gl.ONE, gl.ONE);
  pointScale = gl.getUniformLocation(program, 'u_pixelRatio');
  gl.clearColor(0, 0, 0, 0);
}

function resize() {
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  if (width <= 560) {
    radius = Math.min(width * .265, height * .30);
    centerX = width * .31;
    centerY = height * .52;
  } else if (width <= 900) {
    radius = Math.min(width * .255, height * .365);
    centerX = width * .29;
    centerY = height * .52;
  } else {
    radius = Math.min(width * .255, height * .385);
    centerX = width * .29;
    centerY = height * .52;
  }
  if (gl) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(gl.getUniformLocation(program, 'u_resolution'), width, height);
    gl.uniform1f(pointScale, pixelRatio);
  }
  if (ctx) ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  if (ready && paused) draw(1);
}

function draw(step) {
  const sin = Math.sin(rotation), cos = Math.cos(rotation);
  const tiltSin = -.16, tiltCos = Math.sqrt(1 - tiltSin * tiltSin);
  const interactionRadius = Math.max(65, radius * .29);
  const influenceSquared = interactionRadius * interactionRadius;
  const damping = Math.pow(.88, step);
  const force = .62 * step;
  const pulse = burst.age < 1.5;
  let visible = 0;

  for (let i = 0; i < count; i++) {
    const g = i * 5, o = i * 2;
    const gx = geometry[g], gy = geometry[g+1], gz = geometry[g+2];
    const kind = geometry[g+3], seed = geometry[g+4];
    const rotatedX = gx * cos + gz * sin;
    const z = -gx * sin + gz * cos;
    const x = rotatedX * tiltCos - gy * tiltSin;
    const y = rotatedX * tiltSin + gy * tiltCos;
    const perspective = 3.8 / (3.8 - z * .8);
    const px = centerX + x * radius * perspective;
    const py = centerY - y * radius * perspective;
    const front = Math.min(1, Math.max(0, (z + .2) / .65));
    const depthWeight = .42 + front * .58;
    if (!paused) {
      let vx = velocities[o], vy = velocities[o+1];
      if (pointer.active) {
        const dx = px + offsets[o] - pointer.x;
        const dy = py + offsets[o+1] - pointer.y;
        const distanceSquared = dx*dx + dy*dy;
        if (distanceSquared < influenceSquared) {
          const distance = Math.sqrt(distanceSquared) || 1;
          const influence = (1-distance/interactionRadius)**2 * force * 5 * depthWeight;
          vx += (dx/distance - dy/distance * .28) * influence;
          vy += (dy/distance + dx/distance * .28) * influence;
        }
      }
      if (pulse) {
        const dx = px - burst.x, dy = py - burst.y;
        const distance = Math.sqrt(dx*dx + dy*dy) || 1;
        const wave = Math.abs(distance - burst.age * radius * 1.3);
        if (wave < 35) {
          const push = (1-wave/35) * (1-burst.age/1.5) * step * 1.5 * depthWeight;
          vx += dx/distance * push;
          vy += dy/distance * push;
        }
      }
      // A damped spring returns every displaced particle to its rotating home.
      vx = (vx - offsets[o] * .018 * step) * damping;
      vy = (vy - offsets[o+1] * .018 * step) * damping;
      offsets[o] += vx * step;
      offsets[o+1] += vy * step;
      velocities[o] = vx;
      velocities[o+1] = vy;
    }
    const halo = kind === 2;
    const land = kind === 1;
    const brightness = .55 + seed * .45;
    const lighting = .72 + Math.max(0, -.4*x + .25*y + .7*z) * .28;
    const alpha = (land ? .82 : halo ? .12 : .12) * brightness * depthWeight * lighting;
    const out = visible * STRIDE;
    screenData[out] = px + offsets[o];
    screenData[out+1] = py + offsets[o+1];
    screenData[out+2] = (land ? 3.5 + seed * 1.5 : halo ? 2.5 + seed : 2 + seed) * Math.max(.5, radius/340) * perspective;
    screenData[out+3] = land ? .62 + front * .11 : .48;
    screenData[out+4] = land ? .77 + front * .12 : .64;
    screenData[out+5] = land ? .59 + front * .02 : .42;
    screenData[out+6] = alpha;
    visible++;
  }
  if (gl) {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bufferData(gl.ARRAY_BUFFER, screenData.subarray(0, visible*STRIDE), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, visible);
  } else {
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < visible; i++) {
      const p = i*STRIDE;
      const size = screenData[p+2];
      ctx.globalAlpha = screenData[p+6];
      ctx.drawImage(glowSprite, screenData[p]-size/2, screenData[p+1]-size/2, size, size);
    }
    ctx.globalAlpha = 1;
  }
}

function frame(time) {
  frameId = 0;
  if (paused || document.hidden || !ready || gl?.isContextLost()) return;
  // Budget mobile/fallback rendering to 30fps; desktop WebGL follows the display.
  if ((coarsePointer.matches || ctx) && time - lastDraw < 30) {
    frameId = requestAnimationFrame(frame);
    return;
  }
  const seconds = lastTime ? Math.min((time-lastTime)/1000, .035) : 1/60;
  lastTime = time;
  lastDraw = time;
  rotation += seconds * .026;
  burst.age += seconds;
  draw(seconds * 60);
  frameId = requestAnimationFrame(frame);
}

function syncMotion() {
  motionButton.setAttribute('aria-pressed', String(paused));
  motionButton.setAttribute('aria-label', paused ? 'Resume animation' : 'Pause animation');
  motionLabel.textContent = paused ? 'Resume motion' : 'Pause motion';
  cancelAnimationFrame(frameId);
  lastTime = 0;
  if (!paused && ready && !document.hidden) frameId = requestAnimationFrame(frame);
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = event.clientX - rect.left;
  pointer.y = event.clientY - rect.top;
  pointer.active = true;
}
window.addEventListener('pointermove', event => {
  if (event.pointerType !== 'touch' || event.buttons) pointerPosition(event);
}, { passive: true });
canvas.addEventListener('pointerdown', event => {
  pointerPosition(event);
  if (!paused) burst = { x: pointer.x, y: pointer.y, age: 0 };
}, { passive: true });
window.addEventListener('pointerup', event => { if (event.pointerType === 'touch') pointer.active = false; });
window.addEventListener('pointercancel', () => { pointer.active = false; });
document.addEventListener('pointerleave', () => { pointer.active = false; });
window.addEventListener('blur', () => { pointer.active = false; });
motionButton.addEventListener('click', () => { paused = !paused; syncMotion(); });
reducedMotion.addEventListener('change', event => { paused = event.matches; syncMotion(); });
document.addEventListener('visibilitychange', syncMotion);
window.addEventListener('resize', resize, { passive: true });
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  cancelAnimationFrame(frameId);
});
canvas.addEventListener('webglcontextrestored', () => {
  setupRenderer(); resize(); draw(1); syncMotion();
});

syncMotion();
try {
  const response = await fetch(new URL('assets/earth.bin', import.meta.url));
  if (!response.ok) throw new Error(`Earth data returned ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength % 20) throw new Error('Invalid Earth data.');
  geometry = new Float32Array(bytes);
  count = geometry.length / 5;
  offsets = new Float32Array(count*2);
  velocities = new Float32Array(count*2);
  screenData = new Float32Array(count*STRIDE);
  setupRenderer();
  ready = true;
  resize();
  draw(1);
  canvas.dataset.ready = 'true';
  canvas.dataset.renderer = gl ? 'webgl' : 'canvas2d';
  syncMotion();
} catch (error) {
  console.error('MONT33 Earth:', error);
  canvas.dataset.ready = 'error';
  status.textContent = 'The interactive Earth could not load. Please refresh to try again.';
  motionButton.hidden = true;
}
