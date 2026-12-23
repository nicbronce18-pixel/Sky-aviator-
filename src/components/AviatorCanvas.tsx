import React, { useEffect, useRef } from 'react';
import { STACK_AVATARS } from '../lib/avatars';
import { gameBooster } from '../lib/gameBooster';
import {
  BETTING_DURATION_MS,
  GROWTH_RATE_PER_MS,
  elapsedMsForMultiplier,
  formatCurrency,
  multiplierAtElapsedMs,
} from '../shared/aviatorMath';
import type { PublicRoundState } from '../shared/types';

interface AviatorCanvasProps {
  round: PublicRoundState;
  lastWinBanner: { multiplier: number; payout: number; timestamp: number } | null;
  totalBetsCount?: number;
  clockOffsetMsRef?: React.MutableRefObject<number>;
}

export const AviatorCanvas: React.FC<AviatorCanvasProps> = ({
  round,
  lastWinBanner,
  totalBetsCount = 205,
  clockOffsetMsRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const multiplierTextRef = useRef<HTMLDivElement | null>(null);
  const phaseSubtextRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const propellerWrapRef = useRef<HTMLDivElement | null>(null);
  const progressWrapRef = useRef<HTMLDivElement | null>(null);
  const liveCountPillRef = useRef<HTMLDivElement | null>(null);

  const roundRef = useRef<PublicRoundState>(round);
  const boosterRef = useRef(gameBooster.getSnapshot());
  const crashClockStartRef = useRef<number | null>(null);
  const prevPhaseRef = useRef<PublicRoundState['phase']>(round.phase);
  const prevFrameTimeRef = useRef<number>(performance.now());
  const localClockOffsetRef = useRef<number>(0);
  const smoothPosRef = useRef<{ x: number; y: number; angle: number; initialized: boolean }>({
    x: 0,
    y: 0,
    angle: -0.08,
    initialized: false,
  });

  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    roundRef.current = round;
    const now = performance.now();

    if (!clockOffsetMsRef && typeof round.serverTime === 'number') {
      localClockOffsetRef.current = round.serverTime - Date.now();
    }

    if (round.phase === 'flying') {
      crashClockStartRef.current = null;
    } else if (round.phase === 'crashed') {
      if (prevPhase !== 'crashed' || crashClockStartRef.current === null) {
        crashClockStartRef.current = now;
      }
    } else {
      crashClockStartRef.current = null;
    }
    prevPhaseRef.current = round.phase;
  }, [round, clockOffsetMsRef]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = container.clientWidth || 720;
    let height = container.clientHeight || 340;
    const computeTargetDpr = (boostDpr?: number) => {
      const device = window.devicePixelRatio || 1;
      const base = Math.max(device, boostDpr ?? 1);
      // Supersample at >= 2x (up to 3x) when not in eco throttle so diagonal vectors look 8K crisp
      const throttled = boosterRef.current.allocation.thermalState === 'throttled';
      return throttled ? Math.max(1, Math.min(2, boostDpr ?? 1)) : Math.max(2, Math.min(3, base));
    };

    let dpr = computeTargetDpr(boosterRef.current.allocation.targetDpr);

    const applySize = () => {
      width = container.clientWidth || 720;
      height = container.clientHeight || 340;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    };

    applySize();
    const ro = new ResizeObserver(() => applySize());
    ro.observe(container);

    const unsubscribeBooster = gameBooster.subscribe((snap) => {
      const prevDpr = dpr;
      boosterRef.current = snap;
      const nextDpr = computeTargetDpr(snap.allocation.targetDpr);
      if (Math.abs(nextDpr - prevDpr) >= 0.05) {
        dpr = nextDpr;
        applySize();
      }
      if (liveCountPillRef.current) {
        liveCountPillRef.current.style.backdropFilter = snap.allocation.effects.enableBlur
          ? 'blur(8px)'
          : 'none';
      }
    });

    let rafId = 0;
    let lastDrawTimestamp = 0;

    // Ultra-HD vector recreation matching attached reference plane (IMG-20261221-WA0004):
    // sleek red belly runner (no spindly landing skid), angled T-tail, rear wing tab,
    // swept sharp delta wing, domed cockpit cutout, wedge + razor 'X' inside dark cowl,
    // pointed hollow spinner cone, and tall tilted twin propeller blades
    const drawAviatorPlane = (
      x: number,
      y: number,
      angleRad: number,
      flying: boolean,
      timeSec: number
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angleRad);
      // Commanding razor-sharp scale across mobile & desktop without clipping right edge
      const scale = Math.min(1.26, Math.max(0.88, width / 435));
      ctx.scale(scale, scale);

      // Subtle atmospheric crimson bloom halo while airborne
      if (flying && boosterRef.current.allocation.effects.enableGlow) {
        const glow = ctx.createRadialGradient(34, -18, 6, 34, -18, 62);
        glow.addColorStop(0, 'rgba(255, 18, 30, 0.34)');
        glow.addColorStop(0.5, 'rgba(229, 15, 30, 0.11)');
        glow.addColorStop(1, 'rgba(229, 15, 30, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(34, -18, 62, 0, Math.PI * 2);
        ctx.fill();
      }

      // Anchor tail end of bottom belly runner right at (0, 0) so the curve meets the rear tail
      // cleanly and the full sleek fuselage + nose + spinning propeller glide ahead of the red fill
      ctx.translate(34, -12.5);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      const brightRed = ctx.createLinearGradient(-44, -22, 38, 12);
      brightRed.addColorStop(0, '#DF0A14');
      brightRed.addColorStop(0.45, '#FF121C');
      brightRed.addColorStop(1, '#F50F1A');

      // 1. Dark recessed inner body silhouette backing (creates crisp stencil cutouts)
      ctx.fillStyle = '#0B0406';
      ctx.beginPath();
      ctx.moveTo(-42, 7);
      ctx.lineTo(31, 4);
      ctx.quadraticCurveTo(37, 2, 36.5, -5);
      ctx.quadraticCurveTo(36, -12, 29, -13);
      ctx.lineTo(15, -13);
      ctx.lineTo(11, -20);
      ctx.lineTo(-2, -19);
      ctx.lineTo(-6, -12);
      ctx.lineTo(-29, -9);
      ctx.lineTo(-39, -19);
      ctx.lineTo(-47, -15);
      ctx.lineTo(-42, -5);
      ctx.closePath();
      ctx.fill();

      // 2. Main red outer fuselage + rounded nose cowl + continuous bottom belly bar
      ctx.fillStyle = brightRed;
      ctx.strokeStyle = '#FF3842';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      // Start at bottom rear runner tip
      ctx.moveTo(-36, 11.5);
      ctx.lineTo(-33, 13);
      ctx.quadraticCurveTo(0, 10.5, 29, 7.5);
      // Rounded bold nose front cowl
      ctx.quadraticCurveTo(36.5, 6.2, 36.2, -1.5);
      ctx.quadraticCurveTo(35.8, -10.5, 29.5, -11.5);
      // Upper spine toward nose deck
      ctx.lineTo(15, -11.5);
      // Swept domed cockpit canopy outer rim
      ctx.quadraticCurveTo(13, -19, 6.5, -19);
      ctx.quadraticCurveTo(-1, -18.5, -3.5, -12.5);
      ctx.lineTo(13.5, -11);
      // Rear cowl curve back to center spine
      ctx.lineTo(-4, -9.5);
      // Upper tail fin angled forward cap
      ctx.lineTo(-29, -6.5);
      ctx.lineTo(-36.5, -18.5);
      ctx.quadraticCurveTo(-41, -21, -46.5, -16);
      ctx.lineTo(-43, -12);
      ctx.lineTo(-38, -2);
      ctx.lineTo(-39, 8.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 3. Obsidian cutaway windows & recesses matching attached artwork exactly
      ctx.fillStyle = '#090305';

      // Cockpit canopy inner dark crescent cutout
      ctx.beginPath();
      ctx.moveTo(0.2, -13);
      ctx.quadraticCurveTo(2, -16.6, 6.8, -16.6);
      ctx.quadraticCurveTo(9.8, -16.4, 11, -13.2);
      ctx.lineTo(1.5, -12.5);
      ctx.closePath();
      ctx.fill();

      // Nose dark side recess housing the red wedge and sharp 'X'
      ctx.beginPath();
      ctx.moveTo(2.5, -7.5);
      ctx.lineTo(29.8, -9.2);
      ctx.quadraticCurveTo(31.8, -8.5, 31.6, -2.5);
      ctx.quadraticCurveTo(31.2, 2.2, 27.5, 2.8);
      ctx.lineTo(3, 3.2);
      ctx.closePath();
      ctx.fill();

      // Horizontal dark fuselage groove separating lower red belly runner bar
      ctx.beginPath();
      ctx.moveTo(-34, 6.2);
      ctx.lineTo(28.5, 3.2);
      ctx.lineTo(28, 5.2);
      ctx.lineTo(-33.5, 9.2);
      ctx.closePath();
      ctx.fill();

      // Inner dark cutout inside rear vertical tail fin
      ctx.beginPath();
      ctx.moveTo(-39.5, -15.5);
      ctx.lineTo(-35.2, -15.2);
      ctx.lineTo(-31.5, -7.5);
      ctx.lineTo(-35.2, -4.5);
      ctx.closePath();
      ctx.fill();

      // 4. Crisp red triangular forward wedge + ultra-sharp diagonal 'X' inside nose recess
      ctx.fillStyle = '#FF121C';
      ctx.beginPath();
      ctx.moveTo(4.5, -4.8);
      ctx.lineTo(21.2, -7.8);
      ctx.lineTo(20.6, 1.2);
      ctx.lineTo(4.8, -1.6);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#FF1E28';
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.moveTo(22.8, -7.2);
      ctx.lineTo(28.8, 0.2);
      ctx.moveTo(29.0, -7.6);
      ctx.lineTo(22.5, 0.6);
      ctx.stroke();

      // 5. Rear far wing / horizontal stabilizer stub sticking out behind mid-wing
      ctx.fillStyle = '#EE0D17';
      ctx.strokeStyle = '#090305';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-19.5, -3.5);
      ctx.lineTo(-31.5, -2);
      ctx.lineTo(-31, 1.5);
      ctx.lineTo(-21, 1.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 6. Signature broad swept main wing cutting cleanly across the fuselage
      const wingGrad = ctx.createLinearGradient(-28, -9, 14, 7);
      wingGrad.addColorStop(0, '#FF2630');
      wingGrad.addColorStop(0.55, '#FF121C');
      wingGrad.addColorStop(1, '#D80A14');
      ctx.fillStyle = wingGrad;
      ctx.strokeStyle = '#090305';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(-23, -10.5);
      ctx.lineTo(-14.5, -9.2);
      ctx.lineTo(13.5, -1.2);
      ctx.lineTo(12.2, 2.2);
      ctx.lineTo(-6.5, 5.2);
      ctx.lineTo(-21.5, 4.8);
      ctx.lineTo(-26.5, -1.5);
      ctx.lineTo(-21, -4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Razor specular top rim highlight along wing leading edge
      ctx.strokeStyle = 'rgba(255, 118, 128, 0.9)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-21.5, -9.6);
      ctx.lineTo(11.8, -1.0);
      ctx.stroke();

      // 7. Subtle cockpit red inner specular dash
      ctx.fillStyle = '#FF3842';
      ctx.beginPath();
      ctx.moveTo(2.5, -14.8);
      ctx.lineTo(7.5, -14.8);
      ctx.lineTo(7.2, -13.6);
      ctx.lineTo(2.2, -13.6);
      ctx.closePath();
      ctx.fill();

      // 8. Pointed bullet spinner cone with crisp hollow dark line cutout
      ctx.fillStyle = '#FF1722';
      ctx.strokeStyle = '#090305';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(35.8, -6.8);
      ctx.quadraticCurveTo(44.2, -4.6, 44.5, -2.5);
      ctx.quadraticCurveTo(44.2, -0.4, 35.8, 1.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#090305';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(37.2, -3.9);
      ctx.lineTo(41.8, -2.5);
      ctx.lineTo(37.2, -1.2);
      ctx.stroke();

      // 9. Ultra-HD spinning twin vertical propeller blades (matches dramatic tilted angle)
      const spinPhase = flying ? timeSec * 42 : timeSec * 14;
      const bladeSpan = 16 + Math.abs(Math.sin(spinPhase)) * 10.5;
      const bladeTilt = Math.sin(spinPhase * 0.5) * 0.08 - 0.11;

      ctx.save();
      ctx.translate(38.2, -2.5);
      ctx.rotate(bladeTilt);

      // Motion-blur sweep arc while flying
      if (flying) {
        ctx.strokeStyle = 'rgba(255, 22, 34, 0.36)';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.ellipse(0, 0, 3.0, 23.5, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Crisp upper blade
      ctx.fillStyle = '#FF1722';
      ctx.strokeStyle = '#FF6E76';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-1.2, -2.2);
      ctx.quadraticCurveTo(-3.4, -bladeSpan * 0.58, -0.6, -bladeSpan);
      ctx.quadraticCurveTo(2.4, -bladeSpan * 0.62, 1.6, -2.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Crisp lower blade
      ctx.beginPath();
      ctx.moveTo(-1.2, 2.2);
      ctx.quadraticCurveTo(-3.2, bladeSpan * 0.58, -0.5, bladeSpan);
      ctx.quadraticCurveTo(2.4, bladeSpan * 0.62, 1.6, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.restore();
      ctx.restore();
    };

    const renderFrame = (now: number) => {
      if (boosterRef.current.pausedForBackground) {
        prevFrameTimeRef.current = now;
        rafId = requestAnimationFrame(renderFrame);
        return;
      }
      const frameIntervalMs = boosterRef.current.allocation.frameIntervalMs;
      if (frameIntervalMs > 0 && lastDrawTimestamp > 0 && now - lastDrawTimestamp < frameIntervalMs) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }
      lastDrawTimestamp = now;

      const r = roundRef.current;
      const rawDtMs = now - prevFrameTimeRef.current;
      const dtSec = Math.min(0.05, Math.max(0.001, rawDtMs / 1000));
      prevFrameTimeRef.current = now;
      if (rawDtMs > 0 && rawDtMs < 250) {
        gameBooster.recordFrameTime(rawDtMs);
      }
      const timeSec = now / 1000;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep pitch-black flight background
      ctx.fillStyle = '#07080A';
      ctx.fillRect(0, 0, width, height);

      // Signature purple/violet radial ambient glow (skipped under thermal throttling to cut GPU fill-rate)
      if (boosterRef.current.allocation.effects.enableGlow) {
        const violetGlow = ctx.createRadialGradient(
          width * 0.5,
          height * 0.48,
          12,
          width * 0.5,
          height * 0.48,
          Math.max(width, height) * 0.52
        );
        violetGlow.addColorStop(0, 'rgba(139, 92, 246, 0.26)');
        violetGlow.addColorStop(0.45, 'rgba(109, 40, 217, 0.13)');
        violetGlow.addColorStop(1, 'rgba(7, 8, 10, 0)');
        ctx.fillStyle = violetGlow;
        ctx.fillRect(0, 0, width, height);
      }

      const clockOffset = clockOffsetMsRef ? clockOffsetMsRef.current : localClockOffsetRef.current;
      const syncedNowMs = Date.now() + clockOffset;

      let displayMult = r.multiplier;
      let displayElapsed = r.elapsedMs;
      if (r.phase === 'flying') {
        const roundStartTime = r.roundStartTime ?? r.phaseStartedAt;
        displayElapsed = Math.max(0, syncedNowMs - roundStartTime);
        displayMult = multiplierAtElapsedMs(displayElapsed);
      } else if (r.phase === 'crashed') {
        const crashMult = r.crashMultiplier ?? r.multiplier;
        displayMult = crashMult;
        displayElapsed = Math.max(0, elapsedMsForMultiplier(crashMult));
      }

      const padLeft = 26;
      const padBottom = 26;
      const padTop = 22;
      const padRight = 20;
      const originX = padLeft;
      const originY = height - padBottom;
      const plotW = Math.max(100, width - padLeft - padRight);
      const plotH = Math.max(90, height - padTop - padBottom);

      // Crisp Ultra-HD alternating sunburst rays radiating from bottom-left origin
      // matching the attached artwork's dense dark/charcoal beam pattern
      ctx.save();
      ctx.beginPath();
      ctx.rect(originX, 0, width - originX, originY);
      ctx.clip();

      const rayCount =
        boosterRef.current.allocation.thermalState === 'throttled'
          ? 28
          : Math.max(48, boosterRef.current.allocation.sunburstRayCount * 2);
      const maxRayLen = Math.hypot(width, height) * 1.35;
      const spinAngle = r.phase === 'flying' ? timeSec * 0.085 : timeSec * 0.02;
      const rayGrad = ctx.createRadialGradient(
        originX,
        originY,
        0,
        originX,
        originY,
        maxRayLen * 0.88
      );
      rayGrad.addColorStop(0, 'rgba(255, 255, 255, 0.075)');
      rayGrad.addColorStop(0.55, 'rgba(255, 255, 255, 0.055)');
      rayGrad.addColorStop(1, 'rgba(255, 255, 255, 0.02)');
      ctx.fillStyle = rayGrad;
      for (let i = 0; i < rayCount; i++) {
        if (i % 2 === 0) continue;
        const a1 = (i / rayCount) * Math.PI * 2 + spinAngle;
        const a2 = ((i + 0.92) / rayCount) * Math.PI * 2 + spinAngle;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.lineTo(originX + Math.cos(a1) * maxRayLen, originY + Math.sin(a1) * maxRayLen);
        ctx.lineTo(originX + Math.cos(a2) * maxRayLen, originY + Math.sin(a2) * maxRayLen);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Glowing crisp dotted Y-axis (left) & X-axis (bottom)
      const yDotCount = 10;
      const yScroll = r.phase === 'flying' ? (displayElapsed * 0.035) % (plotH / yDotCount) : 0;
      for (let i = 0; i <= yDotCount; i++) {
        const dy = originY - (plotH / yDotCount) * i + yScroll;
        if (dy < padTop || dy > originY) continue;
        ctx.fillStyle = '#29B6F6';
        ctx.beginPath();
        ctx.arc(originX - 11, dy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      const xDotCount = 7;
      const xScroll = r.phase === 'flying' ? (displayElapsed * 0.04) % (plotW / xDotCount) : 0;
      for (let i = 0; i <= xDotCount; i++) {
        const dx = originX + (plotW / xDotCount) * i - xScroll;
        if (dx < originX || dx > width - padRight) continue;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.beginPath();
        ctx.arc(dx, originY + 12, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Pixel-snapped crisp hairline axis lines
      const crispX = Math.floor(originX) + 0.5;
      const crispY = Math.floor(originY) + 0.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crispX, padTop);
      ctx.lineTo(crispX, crispY);
      ctx.lineTo(width - padRight, crispY);
      ctx.stroke();

      if (r.phase === 'betting') {
        const idleX = originX + 16;
        const idleY = originY - 6;
        smoothPosRef.current = { x: idleX, y: idleY, angle: -0.04, initialized: true };
        drawAviatorPlane(idleX, idleY, -0.04, false, timeSec);

        if (propellerWrapRef.current) {
          propellerWrapRef.current.style.display = 'flex';
        }
        if (multiplierTextRef.current) {
          multiplierTextRef.current.style.display = 'none';
          multiplierTextRef.current.textContent = '1.00x';
        }
        if (phaseSubtextRef.current) {
          phaseSubtextRef.current.textContent = 'WAITING FOR NEXT ROUND';
          phaseSubtextRef.current.className =
            'font-display text-[15px] sm:text-lg md:text-[22px] font-semibold tracking-[0.08em] sm:tracking-[0.11em] md:tracking-[0.13em] text-white uppercase leading-none whitespace-nowrap select-none';
        }
        const remainingMs = Math.max(0, (r.bettingEndsAt ?? syncedNowMs) - syncedNowMs);
        if (progressWrapRef.current) {
          progressWrapRef.current.style.display = 'block';
        }
        if (progressBarRef.current) {
          const pct = Math.max(0, Math.min(100, (remainingMs / BETTING_DURATION_MS) * 100));
          progressBarRef.current.style.transform = `scaleX(${pct / 100})`;
          progressBarRef.current.style.opacity = '1';
        }
      } else if (r.phase === 'flying') {
        // Dynamic auto-scaling X (time) & Y (multiplier) axes driven strictly by server-synced elapsedMs.
        // Reserves exact nose+propeller clearance on the right so the full Ultra-HD plane never clips.
        const planeScale = Math.min(1.26, Math.max(0.88, width / 435));
        const planeFrontPad = 82 * planeScale + 12;
        const planeTopPad = 48 * planeScale + 10;
        const maxAxisTimeMs = Math.max(8500, displayElapsed * 1.15);
        const rawMult = Math.pow(Math.E, GROWTH_RATE_PER_MS * displayElapsed);
        const maxAxisMult = Math.max(2.0, 1 + (rawMult - 1) * 1.18);
        const usableW = Math.max(100, plotW - planeFrontPad);
        const usableH = Math.max(70, plotH - planeTopPad);

        const mapCurvePoint = (tMs: number) => {
          const nx = Math.max(0, Math.min(1, tMs / maxAxisTimeMs));
          const tipNx = Math.max(0.001, Math.min(1, displayElapsed / maxAxisTimeMs));
          const tipExpNy = Math.max(0, Math.min(1, (rawMult - 1) / (maxAxisMult - 1)));
          const ny = Math.max(0, Math.min(1, tipExpNy * Math.pow(nx / tipNx, 1.92)));
          return {
            x: originX + nx * usableW,
            y: originY - ny * usableH,
          };
        };

        const sampleCount = 44;
        const clampCurvePoint = (tMs: number) => {
          const basePt = mapCurvePoint(tMs);
          return {
            x: basePt.x,
            y: Math.max(padTop + planeTopPad * 0.65, Math.min(originY - 4, basePt.y)),
          };
        };

        const curveEnd = clampCurvePoint(displayElapsed);
        const prevPt = clampCurvePoint(Math.max(0, displayElapsed - Math.max(60, displayElapsed * 0.05)));

        // Solid translucent crimson gradient fill beneath the sweeping arc (ends cleanly behind tail)
        const areaGrad = ctx.createLinearGradient(0, curveEnd.y, 0, originY);
        areaGrad.addColorStop(0, 'rgba(255, 22, 48, 0.56)');
        areaGrad.addColorStop(0.58, 'rgba(205, 10, 38, 0.28)');
        areaGrad.addColorStop(1, 'rgba(110, 6, 20, 0.10)');
        ctx.fillStyle = areaGrad;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        for (let i = 1; i <= sampleCount; i++) {
          const pt = clampCurvePoint((displayElapsed * i) / sampleCount);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.lineTo(curveEnd.x, originY);
        ctx.closePath();
        ctx.fill();

        // Multi-pass Ultra-HD trajectory bloom + razor-sharp crimson core stroke
        if (boosterRef.current.allocation.effects.enableGlow) {
          ctx.strokeStyle = 'rgba(255, 24, 54, 0.30)';
          ctx.lineWidth = 9;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(originX, originY);
          for (let i = 1; i <= sampleCount; i++) {
            const pt = clampCurvePoint((displayElapsed * i) / sampleCount);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.stroke();
        }
        ctx.strokeStyle = '#FF1736';
        ctx.lineWidth = 3.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        for (let i = 1; i <= sampleCount; i++) {
          const pt = clampCurvePoint((displayElapsed * i) / sampleCount);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();

        // Lock plane tail cleanly to curve endpoint with steady climb angle (no up-down bobbing)
        const dx = curveEnd.x - prevPt.x;
        const dy = curveEnd.y - prevPt.y;
        const rawSlopeAngle = dx > 0.01 ? Math.atan2(dy, dx) : -0.14;
        const targetAngle = Math.max(-0.34, Math.min(-0.04, rawSlopeAngle * 0.42));
        const damp = 1 - Math.exp(-dtSec * 14);
        smoothPosRef.current = {
          x: curveEnd.x,
          y: curveEnd.y,
          angle: smoothPosRef.current.initialized
            ? smoothPosRef.current.angle + (targetAngle - smoothPosRef.current.angle) * damp
            : targetAngle,
          initialized: true,
        };
        drawAviatorPlane(curveEnd.x, curveEnd.y, smoothPosRef.current.angle, true, timeSec);

        if (propellerWrapRef.current) {
          propellerWrapRef.current.style.display = 'none';
        }
        if (multiplierTextRef.current) {
          multiplierTextRef.current.style.display = 'block';
          multiplierTextRef.current.textContent = `${displayMult.toFixed(2)}x`;
          multiplierTextRef.current.className =
            'font-display font-bold tracking-[-0.025em] tabular-nums text-[64px] sm:text-[76px] leading-none text-white select-none drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]';
        }
        if (phaseSubtextRef.current) {
          phaseSubtextRef.current.textContent = '';
        }
        if (progressWrapRef.current) {
          progressWrapRef.current.style.display = 'none';
        }
        if (progressBarRef.current) {
          progressBarRef.current.style.opacity = '0';
        }
      } else {
        // Crashed — compute exact crashPoint coordinates and animate plane fly-away from there
        if (crashClockStartRef.current === null) {
          crashClockStartRef.current = now;
        }
        const crashMult = r.crashMultiplier ?? r.multiplier;
        const crashElapsedTarget = Math.max(0, elapsedMsForMultiplier(crashMult));
        const planeScale = Math.min(1.26, Math.max(0.88, width / 435));
        const planeFrontPad = 82 * planeScale + 12;
        const planeTopPad = 48 * planeScale + 10;
        const maxAxisTimeMs = Math.max(8500, crashElapsedTarget * 1.15);
        const maxAxisMult = Math.max(2.0, 1 + (crashMult - 1) * 1.18);
        const usableW = Math.max(100, plotW - planeFrontPad);
        const usableH = Math.max(70, plotH - planeTopPad);
        const nx = Math.max(0, Math.min(1, crashElapsedTarget / maxAxisTimeMs));
        const ny = Math.max(0, Math.min(1, (crashMult - 1) / (maxAxisMult - 1)));
        const baseX = crashElapsedTarget <= 0 ? originX + 16 : originX + nx * usableW;
        const baseY = crashElapsedTarget <= 0 ? originY - 6 : originY - ny * usableH;

        const crashElapsed = Math.max(0, now - crashClockStartRef.current);
        const departProgress = Math.min(1, crashElapsed / 1350);
        const departEase = Math.pow(departProgress, 1.35);

        const startAngle = smoothPosRef.current.initialized ? smoothPosRef.current.angle : -0.18;
        const flyX = baseX + departEase * (width - baseX + 120);
        const flyY = baseY - departEase * (baseY + 80);
        const flyAngle = startAngle + (-0.38 - startAngle) * Math.min(1, departProgress * 1.4);

        if (flyX < width + 80 && flyY > -80) {
          drawAviatorPlane(flyX, flyY, flyAngle, true, timeSec);
        }

        if (propellerWrapRef.current) {
          propellerWrapRef.current.style.display = 'none';
        }
        if (multiplierTextRef.current) {
          multiplierTextRef.current.style.display = 'block';
          multiplierTextRef.current.textContent = `${crashMult.toFixed(2)}x`;
          multiplierTextRef.current.className =
            'font-display font-bold tracking-[-0.025em] tabular-nums text-[64px] sm:text-[76px] leading-none text-[#E51937] select-none';
        }
        if (phaseSubtextRef.current) {
          phaseSubtextRef.current.textContent = 'FLEW AWAY!';
          phaseSubtextRef.current.className =
            'text-sm font-extrabold tracking-widest text-[#E51937] uppercase mb-1';
        }
        if (progressWrapRef.current) {
          progressWrapRef.current.style.display = 'none';
        }
        if (progressBarRef.current) {
          progressBarRef.current.style.opacity = '0';
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      cancelAnimationFrame(rafId);
      unsubscribeBooster();
      ro.disconnect();
    };
  }, []);

  const showBanner = lastWinBanner && Date.now() - lastWinBanner.timestamp < 4500;

  return (
    <div className="bg-[#07080A] border border-[#26282E] rounded-2xl overflow-hidden">
      <div
        data-testid="fun-mode-banner"
        className="w-full bg-[#D89116] text-white font-display text-[11px] sm:text-xs font-extrabold tracking-[0.06em] uppercase text-center py-1 select-none"
      >
        FUN MODE
      </div>
      <div
        ref={containerRef}
        data-testid="aviator-flight-stage"
        data-phase={round.phase}
        className="relative w-full h-[250px] sm:h-[310px] lg:h-[340px] bg-[#07080A] overflow-hidden select-none [contain:layout_paint]"
      >
        <canvas ref={canvasRef} className="block w-full h-full transform-gpu" />

        {/* Center Readout: Waiting Propeller Spinner / Flying Multiplier / Flew Away */}
        <div
          className={`pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 sm:px-10 text-center ${
            round.phase === 'betting' ? 'pb-8 sm:pb-8' : ''
          }`}
        >
          {/* Spinning Red Propeller Emblem matching classic Aviator reference */}
          <div
            ref={propellerWrapRef}
            className={`mb-2 sm:mb-3 items-center justify-center ${
              round.phase === 'betting' ? 'flex' : 'hidden'
            }`}
          >
            <svg
              viewBox="0 0 120 120"
              className="w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 text-[#E51937] animate-[spin_1.6s_linear_infinite]"
              fill="none"
              aria-hidden="true"
            >
              {/* Left concentric swirl arcs */}
              <path
                d="M 32 30 A 38 38 0 0 0 32 90"
                stroke="currentColor"
                strokeWidth="3.4"
                strokeLinecap="round"
              />
              <path
                d="M 39 38 A 28 28 0 0 0 39 82"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                opacity="0.92"
              />
              <path
                d="M 46 46 A 18 18 0 0 0 46 74"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                opacity="0.82"
              />
              {/* Right concentric swirl arcs */}
              <path
                d="M 88 30 A 38 38 0 0 1 88 90"
                stroke="currentColor"
                strokeWidth="3.4"
                strokeLinecap="round"
              />
              <path
                d="M 81 38 A 28 28 0 0 1 81 82"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                opacity="0.92"
              />
              <path
                d="M 74 46 A 18 18 0 0 1 74 74"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                opacity="0.82"
              />
              {/* Accent dots at arc ends */}
              <circle cx="26" cy="96" r="2.2" fill="currentColor" />
              <circle cx="94" cy="24" r="2.2" fill="currentColor" />
              {/* Twin bold Aviator propeller blades */}
              <g transform="rotate(-14 60 60)">
                <path
                  d="M 55 52 L 46 12 Q 55 6 65 12 L 64 52 Z"
                  stroke="currentColor"
                  strokeWidth="3.6"
                  strokeLinejoin="round"
                  fill="rgba(229,25,55,0.16)"
                />
                <path
                  d="M 65 68 L 74 108 Q 65 114 55 108 L 56 68 Z"
                  stroke="currentColor"
                  strokeWidth="3.6"
                  strokeLinejoin="round"
                  fill="rgba(229,25,55,0.16)"
                />
                <circle
                  cx="60"
                  cy="60"
                  r="7"
                  fill="#07080A"
                  stroke="currentColor"
                  strokeWidth="3.6"
                />
              </g>
            </svg>
          </div>

          <div
            ref={phaseSubtextRef}
            className="font-display text-[15px] sm:text-lg md:text-[22px] font-semibold tracking-[0.08em] sm:tracking-[0.11em] md:tracking-[0.13em] text-white uppercase leading-none whitespace-nowrap select-none"
          >
            {round.phase === 'betting' ? 'WAITING FOR NEXT ROUND' : ''}
          </div>
          <div
            ref={multiplierTextRef}
            data-testid="live-multiplier"
            className={`font-display font-bold tracking-[-0.025em] tabular-nums text-[64px] sm:text-[76px] leading-none text-white ${
              round.phase === 'betting' ? 'hidden' : 'block'
            }`}
          >
            {round.multiplier.toFixed(2)}x
          </div>
          <div
            ref={progressWrapRef}
            className={`mt-2.5 sm:mt-3 w-48 sm:w-60 md:w-72 h-1.5 md:h-2 bg-[#3A3D45] rounded-full overflow-hidden ${
              round.phase === 'betting' ? 'block' : 'hidden'
            }`}
          >
            <div
              ref={progressBarRef}
              className="h-full w-full bg-[#E51937] origin-left rounded-full"
              style={{ transform: 'scaleX(1)', opacity: round.phase === 'betting' ? 1 : 0 }}
            />
          </div>
        </div>

        {/* Bottom-Right Overlapping Live Players Pill matching reference */}
        <div
          ref={liveCountPillRef}
          data-testid="canvas-live-count"
          className="pointer-events-none absolute bottom-3 right-3 bg-black/65 border border-white/10 rounded-full px-2 py-0.5 flex items-center gap-1.5"
        >
          <div className="flex items-center -space-x-1.5">
            {STACK_AVATARS.map((src, idx) => (
              <img
                key={idx}
                src={src}
                alt={`Active player ${idx + 1}`}
                className="w-4 h-4 rounded-full object-cover object-center scale-110 border border-[#07080A] bg-zinc-800"
              />
            ))}
          </div>
          <span className="font-mono-tabular text-[11px] font-bold text-zinc-100">
            {totalBetsCount}
          </span>
        </div>

        {/* Cashout Win Toast */}
        {showBanner && lastWinBanner && (
          <div
            data-testid="cashout-banner"
            className="pointer-events-none absolute top-3 right-3 bg-[#28A745] text-white px-3.5 py-2 rounded-xl flex items-center gap-3 border border-white/25 av-pop-in will-change-transform"
          >
            <div className="text-left">
              <div className="text-[10px] font-bold uppercase tracking-wider opacity-90">
                You Cashed Out! ({lastWinBanner.multiplier.toFixed(2)}x)
              </div>
              <div className="font-mono-tabular text-sm font-extrabold">
                +{formatCurrency(lastWinBanner.payout)}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
