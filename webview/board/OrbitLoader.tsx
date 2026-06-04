/**
 * OrbitLoader — Canvas-style orbit animation shown while the board is loading.
 *
 * Mirrors the JourneyFlowEmptyState from the Canvas web app:
 *   - Blurred teal+gold CSS halo glow
 *   - 4 concentric dashed rings drawn on a <canvas> RAF loop
 *   - Sweeping arc, rotating dot rings, floating fade dots
 *   - 3 icon nodes (lightbulb, layers, hourglass) on the outer orbit
 *   - Center bot icon with pulse animation
 *   - 3 stage labels cycling every 4s with fade transition
 *   - 3 pip dots showing current stage
 */

import React, { useEffect, useRef } from 'react';

// ─── Stage cycling ───────────────────────────────────────────────────────────

const STAGES = ['Thinking & Analyzing', 'Building Your Idea', 'Working Out The Details'];
const STAGE_DUR = 240; // frames per stage (~4s at 60fps)

// ─── Animation tuning constants ──────────────────────────────────────────────

/** Duration of the label-fade-out CSS transition (ms) before the new text is swapped in. */
const LABEL_FADE_MS = 350;
/** Stagger interval between successive pulse-ring emissions at a stage transition (ms). */
const PULSE_STAGGER_MS = 90;
/** Number of pulse rings emitted per stage transition. */
const PULSE_BURST_COUNT = 5;
/** Starting radius of a pulse ring when it is first emitted (canvas px). */
const PULSE_RING_INIT_R = 32;
/** Alpha of the first (brightest) pulse ring in a burst. */
const PULSE_RING_ALPHA_LEAD = 0.45;
/** Alpha of the subsequent pulse rings in a burst. */
const PULSE_RING_ALPHA_TRAIL = 0.32;
/** Stroke width of the first (thicker) pulse ring in a burst. */
const PULSE_RING_THICK_LEAD = 1.8;
/** Per-frame outward expansion of a pulse ring (canvas px/frame). */
const PULSE_RING_EXPAND = 2.6;
/** Per-frame alpha decay multiplier for pulse rings (< 1 = fade out). */
const PULSE_RING_DECAY = 0.92;
/** Alpha below which a pulse ring is considered invisible and removed. */
const PULSE_RING_ALPHA_MIN = 0.01;
/** Per-frame alpha of the periodic background heartbeat rings. */
const HEARTBEAT_ALPHA = 0.18;
/** Frame interval at which background heartbeat rings are emitted. */
const HEARTBEAT_INTERVAL = 10;
/** Frame interval at which floating fade dots are spawned. */
const FLOAT_DOT_INTERVAL = 14;
/** Maximum alpha for floating fade dots at full opacity. */
const FLOAT_DOT_ALPHA_MAX = 0.22;
/** Minimum radius (canvas px) of the band in which floating dots spawn. */
const FLOAT_DOT_R_MIN = 68;
/** Width of the radial band (canvas px) in which floating dots spawn. */
const FLOAT_DOT_R_BAND = 97; // dots spawn between FLOAT_DOT_R_MIN and FLOAT_DOT_R_MIN + FLOAT_DOT_R_BAND
/** Minimum base size (canvas px) of a floating dot. */
const FLOAT_DOT_SIZE_MIN = 1.5;
/** Angular width (radians) of the trailing tail behind the sweeping arc tip. */
const ARC_TAIL_WIDTH = 0.18;
/** Segment fill ratio used when drawing dashed spoke segments (0–1). */
const SPOKE_SEGMENT_FILL = 0.55;
/** Number of segments per spoke for the dashed fade effect. */
const SPOKE_SEGMENTS = 12;
/** Number of traveling particles along each spoke. */
const SPOKE_PARTICLE_COUNT = 4;
/** Period (frames) over which spoke particles complete one full traversal. */
const SPOKE_PARTICLE_PERIOD = 40;
/** Rotation speed of the outer dot ring (radians/frame, clockwise). */
const DOT_RING_OUTER_SPEED = +0.004;
/** Rotation speed of the middle dot ring (radians/frame, counter-clockwise). */
const DOT_RING_MID_SPEED = -0.006;
/** Rotation speed of the inner dot ring (radians/frame, clockwise). */
const DOT_RING_INNER_SPEED = +0.009;
/** Inner tick-mark inset from the ring radius (canvas px). */
const TICK_INSET = 5;
/** Outer tick-mark protrusion beyond the ring radius (canvas px). */
const TICK_PROTRUDE = 3;

// ─── Icon SVGs (inline, 22×22) ───────────────────────────────────────────────

const LightbulbSVG = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21h6M12 3a6 6 0 0 1 4.24 10.24C15.4 14.1 15 15 15 16H9c0-1-.4-1.9-1.24-2.76A6 6 0 0 1 12 3z" />
    <line x1="9" y1="19" x2="15" y2="19" />
  </svg>
);

const LayersSVG = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </svg>
);

const HourglassSVG = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 22h14M5 2h14M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2" />
  </svg>
);

const BotSVG = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="11" width="18" height="10" rx="2" />
    <path d="M12 11V7" />
    <circle cx="12" cy="5" r="2" />
    <line x1="8" y1="16" x2="8" y2="16" strokeWidth="2.5" strokeLinecap="round" />
    <line x1="12" y1="16" x2="12" y2="16" strokeWidth="2.5" strokeLinecap="round" />
    <line x1="16" y1="16" x2="16" y2="16" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

// ─── Canvas drawing helpers ──────────────────────────────────────────────────

interface DrawState {
  frame: number;
  stageIdx: number;
  pulseRings: { r: number; alpha: number; thick: number }[];
  floatingDots: { angle: number; r: number; life: number; maxLife: number; size: number }[];
}

function getDrawColor(dark: boolean): [number, number, number] {
  return dark ? [167, 173, 180] : [116, 119, 122];
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  r: number,
  dashLen: number,
  gapLen: number,
  alpha: number,
  lineWidth: number,
  C: [number, number, number],
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([dashLen, gapLen]);
  ctx.beginPath();
  ctx.arc(CANVAS_CX, CANVAS_CY, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawRotatingDotRing(
  ctx: CanvasRenderingContext2D,
  r: number,
  count: number,
  speed: number,
  phase: number,
  dotR: number,
  alpha: number,
  frame: number,
  C: [number, number, number],
) {
  const angle0 = frame * speed + phase;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
  for (let i = 0; i < count; i++) {
    const a = angle0 + (i / count) * Math.PI * 2;
    const x = CANVAS_CX + r * Math.cos(a);
    const y = CANVAS_CY + r * Math.sin(a);
    ctx.beginPath();
    ctx.arc(x, y, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawTickMarks(
  ctx: CanvasRenderingContext2D,
  r: number,
  count: number,
  alpha: number,
  C: [number, number, number],
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const x1 = CANVAS_CX + (r - TICK_INSET) * Math.cos(a);
    const y1 = CANVAS_CY + (r - TICK_INSET) * Math.sin(a);
    const x2 = CANVAS_CX + (r + TICK_PROTRUDE) * Math.cos(a);
    const y2 = CANVAS_CY + (r + TICK_PROTRUDE) * Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.restore();
}

// ─── Canvas geometry ────────────────────────────────────────────────────────
/** Canvas element is 520×520; center is always half of that. */
const CANVAS_CX = 260;
const CANVAS_CY = 260;

// ─── Angles for the 3 icon nodes (equilateral triangle on orbit) ─────────────
const ORBIT_R = 185;
const ICON_ANGLES = [
  -Math.PI / 2,                  // top         (−90°)
  -Math.PI / 2 + (2 * Math.PI) / 3, // lower-left  (−90° + 120°)
  -Math.PI / 2 + (4 * Math.PI) / 3, // lower-right (−90° + 240°)
];

// ─── Animation hook ───────────────────────────────────────────────────────────

/**
 * Encapsulates all RAF/canvas drawing logic for the OrbitLoader animation.
 * Returns refs that must be attached to the corresponding DOM elements in JSX.
 */
function useOrbitAnimation() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const icon0Ref = useRef<HTMLDivElement>(null);
  const icon1Ref = useRef<HTMLDivElement>(null);
  const icon2Ref = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const pip0Ref = useRef<HTMLSpanElement>(null);
  const pip1Ref = useRef<HTMLSpanElement>(null);
  const pip2Ref = useRef<HTMLSpanElement>(null);
  const rafRef = useRef<number>(0);
  const stateRef = useRef<DrawState>({
    frame: 0,
    stageIdx: 0,
    pulseRings: [],
    floatingDots: [],
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    if (!ctx) return;
    // gctx is the same reference, typed as non-null for use in nested closures
    const gctx = ctx;

    const iconEls = [icon0Ref.current!, icon1Ref.current!, icon2Ref.current!];
    const pipEls = [pip0Ref.current!, pip1Ref.current!, pip2Ref.current!];
    const labelEl = labelRef.current!;

    // Place icon nodes on the orbit
    function placeIcons() {
      ICON_ANGLES.forEach((a, i) => {
        // Canvas is 520px but CSS box is 260px (= CANVAS_CX) → divide by 2
        const x = (CANVAS_CX + ORBIT_R * Math.cos(a)) / 2;
        const y = (CANVAS_CY + ORBIT_R * Math.sin(a)) / 2;
        iconEls[i].style.left = x + 'px';
        iconEls[i].style.top = y + 'px';
      });
    }
    placeIcons();

    // Initial active state
    function triggerStage(idx: number) {
      stateRef.current.stageIdx = idx;
      iconEls.forEach((el, i) => el.classList.toggle('jfl-icon-node--active', i === idx));
      pipEls.forEach((el, i) => el.classList.toggle('jfl-pip--on', i === idx));

      // Fade label out → swap text → fade in
      labelEl.classList.add('jfl-label--out');
      setTimeout(() => {
        labelEl.textContent = STAGES[idx];
        labelEl.classList.remove('jfl-label--out');
      }, LABEL_FADE_MS);

      // Emit staggered pulse rings
      for (let k = 0; k < PULSE_BURST_COUNT; k++) {
        setTimeout(() => {
          stateRef.current.pulseRings.push({
            r: PULSE_RING_INIT_R,
            alpha: k === 0 ? PULSE_RING_ALPHA_LEAD : PULSE_RING_ALPHA_TRAIL,
            thick: k === 0 ? PULSE_RING_THICK_LEAD : 1,
          });
        }, k * PULSE_STAGGER_MS);
      }
    }
    triggerStage(0);

    function isDark() {
      return (
        document.body.classList.contains('vscode-dark') ||
        document.body.classList.contains('vscode-high-contrast')
      );
    }

    function drawBg() {
      const s = stateRef.current;
      const C = getDrawColor(isDark());
      gctx.clearRect(0, 0, CANVAS_CX * 2, CANVAS_CY * 2);

      // 1. Static dashed rings
      drawRing(gctx, 185, 5, 9, 0.30, 1.2, C);
      drawRing(gctx, 120, 3, 7, 0.18, 0.8, C);
      drawRing(gctx,  68, 2, 5, 0.14, 0.7, C);
      drawRing(gctx, 203, 2, 14, 0.10, 0.7, C);

      // 2. Rotating dot rings
      drawRotatingDotRing(gctx, 185, 24, DOT_RING_OUTER_SPEED, 0, 2.2, 0.42, s.frame, C);
      drawRotatingDotRing(gctx, 120, 16, DOT_RING_MID_SPEED, Math.PI / 8, 1.6, 0.28, s.frame, C);
      drawRotatingDotRing(gctx,  76, 10, DOT_RING_INNER_SPEED, 0, 1.3, 0.20, s.frame, C);

      // 3. Tick marks on outer ring
      gctx.save();
      gctx.globalAlpha = 0.18;
      gctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
      gctx.lineWidth = 1;
      gctx.setLineDash([]);
      drawTickMarks(gctx, 185, 12, 0.18, C);
      gctx.restore();

      // 4. Sweeping arc (0→360° over STAGE_DUR frames)
      const arcAngle = ((s.frame % STAGE_DUR) / STAGE_DUR) * Math.PI * 2 - Math.PI / 2;
      const arcStart = arcAngle - ARC_TAIL_WIDTH;
      gctx.save();
      gctx.globalAlpha = 0.55;
      gctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
      gctx.lineWidth = 1.5;
      gctx.setLineDash([]);
      gctx.beginPath();
      gctx.arc(CANVAS_CX, CANVAS_CY, 185, arcStart, arcAngle);
      gctx.stroke();
      // Arc tip glow dot
      const tipX = CANVAS_CX + 185 * Math.cos(arcAngle);
      const tipY = CANVAS_CY + 185 * Math.sin(arcAngle);
      gctx.globalAlpha = 0.95;
      gctx.fillStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
      gctx.beginPath();
      gctx.arc(tipX, tipY, 5, 0, Math.PI * 2);
      gctx.fill();
      gctx.globalAlpha = 0.2;
      gctx.beginPath();
      gctx.arc(tipX, tipY, 9, 0, Math.PI * 2);
      gctx.fill();
      gctx.restore();

      // 5. Spokes to each icon node
      ICON_ANGLES.forEach((a, i) => {
        const active = i === s.stageIdx;
        const x2 = CANVAS_CX + ORBIT_R * Math.cos(a);
        const y2 = CANVAS_CY + ORBIT_R * Math.sin(a);
        gctx.save();
        gctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
        gctx.lineWidth = active ? 1.5 : 0.8;
        gctx.setLineDash([4, 4]);
        for (let seg = 0; seg < SPOKE_SEGMENTS; seg++) {
          const t0 = seg / SPOKE_SEGMENTS;
          const t1 = (seg + SPOKE_SEGMENT_FILL) / SPOKE_SEGMENTS;
          gctx.globalAlpha = (active ? 0.28 : 0.10) * (1 - t0 * 0.5);
          gctx.beginPath();
          gctx.moveTo(CANVAS_CX + (x2 - CANVAS_CX) * t0, CANVAS_CY + (y2 - CANVAS_CY) * t0);
          gctx.lineTo(CANVAS_CX + (x2 - CANVAS_CX) * t1, CANVAS_CY + (y2 - CANVAS_CY) * t1);
          gctx.stroke();
        }
        // Traveling particles along active spoke
        for (let p = 0; p < SPOKE_PARTICLE_COUNT; p++) {
          const t = ((s.frame / SPOKE_PARTICLE_PERIOD + p / SPOKE_PARTICLE_COUNT) % 1);
          const px = CANVAS_CX + (x2 - CANVAS_CX) * t;
          const py = CANVAS_CY + (y2 - CANVAS_CY) * t;
          const pr = active ? 2.2 : 1.2;
          const pa = active ? 0.5 : 0.2;
          gctx.globalAlpha = pa;
          gctx.fillStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
          gctx.setLineDash([]);
          gctx.beginPath();
          gctx.arc(px, py, pr, 0, Math.PI * 2);
          gctx.fill();
        }
        gctx.restore();
      });

      // 6. Expanding pulse rings
      s.pulseRings = s.pulseRings.filter(ring => ring.alpha > PULSE_RING_ALPHA_MIN);
      s.pulseRings.forEach(ring => {
        gctx.save();
        gctx.globalAlpha = ring.alpha;
        gctx.strokeStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
        gctx.lineWidth = ring.thick;
        gctx.setLineDash([]);
        gctx.beginPath();
        gctx.arc(CANVAS_CX, CANVAS_CY, ring.r, 0, Math.PI * 2);
        gctx.stroke();
        gctx.restore();
        ring.r += PULSE_RING_EXPAND;
        ring.alpha *= PULSE_RING_DECAY;
      });

      // 7. Floating fading dots
      if (s.frame % FLOAT_DOT_INTERVAL === 0) {
        const a = Math.random() * Math.PI * 2;
        const r = FLOAT_DOT_R_MIN + Math.random() * FLOAT_DOT_R_BAND;
        s.floatingDots.push({ angle: a, r, life: 0, maxLife: 60 + Math.random() * 60, size: FLOAT_DOT_SIZE_MIN + Math.random() });
      }
      s.floatingDots = s.floatingDots.filter(d => d.life < d.maxLife);
      s.floatingDots.forEach(d => {
        const progress = d.life / d.maxLife;
        const alpha = (1 - progress) * FLOAT_DOT_ALPHA_MAX;
        const x = CANVAS_CX + d.r * Math.cos(d.angle);
        const y = CANVAS_CY + d.r * Math.sin(d.angle);
        gctx.save();
        gctx.globalAlpha = alpha;
        gctx.fillStyle = `rgb(${C[0]},${C[1]},${C[2]})`;
        gctx.beginPath();
        gctx.arc(x, y, d.size, 0, Math.PI * 2);
        gctx.fill();
        gctx.restore();
        d.life++;
      });
    }

    function tick() {
      const s = stateRef.current;
      s.frame++;

      if (s.frame % STAGE_DUR === 0) {
        triggerStage((s.stageIdx + 1) % 3);
      }
      if (s.frame % HEARTBEAT_INTERVAL === 0) {
        s.pulseRings.push({ r: PULSE_RING_INIT_R, alpha: HEARTBEAT_ALPHA, thick: 1 });
      }
      if (s.frame % FLOAT_DOT_INTERVAL === 0) {
        // handled inside drawBg
      }

      drawBg();
      rafRef.current = requestAnimationFrame(tick);
    }

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return { canvasRef, icon0Ref, icon1Ref, icon2Ref, labelRef, pip0Ref, pip1Ref, pip2Ref };
}

// ─── Component ───────────────────────────────────────────────────────────────

export function OrbitLoader() {
  const { canvasRef, icon0Ref, icon1Ref, icon2Ref, labelRef, pip0Ref, pip1Ref, pip2Ref } =
    useOrbitAnimation();

  return (
    <div className="jfl-scene">
      {/* Blurred teal+gold halo glow */}
      <div className="jfl-halo" />

      {/* Orbit canvas + icon nodes container */}
      <div className="jfl-orbit-wrap">
        <canvas ref={canvasRef} className="jfl-canvas" width={520} height={520} />

        {/* 3 orbit icon nodes */}
        <div ref={icon0Ref} className="jfl-icon-node" id="jfl-icon-0"><LightbulbSVG /></div>
        <div ref={icon1Ref} className="jfl-icon-node" id="jfl-icon-1"><LayersSVG /></div>
        <div ref={icon2Ref} className="jfl-icon-node" id="jfl-icon-2"><HourglassSVG /></div>

        {/* Center bot node */}
        <div className="jfl-center-node"><BotSVG /></div>
      </div>

      {/* Stage label + pip dots */}
      <div className="jfl-label-area">
        <span ref={labelRef} className="jfl-label">{STAGES[0]}</span>
        <div className="jfl-pips">
          <span ref={pip0Ref} className="jfl-pip jfl-pip--on" />
          <span ref={pip1Ref} className="jfl-pip" />
          <span ref={pip2Ref} className="jfl-pip" />
        </div>
      </div>
    </div>
  );
}
