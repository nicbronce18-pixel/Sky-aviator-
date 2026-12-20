import React, { useEffect, useRef } from 'react';
import { STACK_AVATARS } from '../lib/avatars';
import { gameBooster } from '../lib/gameBooster';
import { formatCurrency, multiplierAtElapsedMs } from '../shared/aviatorMath';
import type { PublicRoundState } from '../shared/types';

interface AviatorCanvasProps {
  round: PublicRoundState;
  lastWinBanner: { multiplier: number; payout: number; timestamp: number } | null;
  totalBetsCount?: number;
}

export const AviatorCanvas: React.FC<AviatorCanvasProps> = ({
  round,
  lastWinBanner,
  totalBetsCount = 205,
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
  const flightClockStartRef = useRef<number | null>(null);
  const crashClockStartRef = useRef<number | null>(null);
  const prevPhaseRef = useRef<PublicRoundState['phase']>(round.phase);
  const prevFrameTimeRef = useRef<number>(performance.now());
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

    if (round.phase === 'flying') {
      crashClockStartRef.current = null;
      const estimatedStart = now - round.elapsedMs;
      if (prevPhase !== 'flying' || flightClockStartRef.current === null) {
        flightClockStartRef.current = estimatedStart;
      } else {
        // Gently phase-lock clock to server using adaptive network jitter damping
        const { hardSnapThresholdMs, clockDriftFactor } = boosterRef.current.allocation;
        const drift = estimatedStart - flightClockStartRef.current;
        if (Math.abs(drift) > hardSnapThresholdMs) {
          flightClockStartRef.current = estimatedStart;
        } else {
          flightClockStartRef.current += drift * clockDriftFactor;
        }
      }
    } else if (round.phase === 'crashed') {
      flightClockStartRef.current = null;
      if (prevPhase !== 'crashed' || crashClockStartRef.current === null) {
        crashClockStartRef.current = now;
      }
    } else {
      flightClockStartRef.current = null;
      crashClockStartRef.current = null;
    }
    prevPhaseRef.current = round.phase;
  }, [round]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = container.clientWidth || 720;
    let height = container.clientHeight || 340;
    let dpr = Math.max(1, Math.min(2, boosterRef.current.allocation.targetDpr || window.devicePixelRatio || 1));

    const applySize = () => {
      width = container.clientWidth || 720;
      height = container.clientHeight || 340;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    applySize();
    const ro = new ResizeObserver(() => applySize());
    ro.observe(container);

    const unsubscribeBooster = gameBooster.subscribe((snap) => {
      const prevDpr = dpr;
      boosterRef.current = snap;
      const nextDpr = Math.max(1, Math.min(2, snap.allocation.targetDpr || 1));
      if (Math.abs(nextDpr - prevDpr) >= 0.05) {
        dpr = nextDpr;
        applySize();
      }
      if (liveCountPillRef.current) {
        liveCountPillRef.current.style.backdropFilter = snap.allocation.effects.enableBlur
          ? 'blur(4px)'
          : 'none';
      }
    });

    let rafId = 0;
    let lastDrawTimestamp = 0;

    // Authentic Spribe Aviator propeller plane silhouette:
    // crimson-red hull & outlines, dark shaded cutouts, cockpit, swept wings,
    // tail fin, horizontal landing skid, front 'X' cowling emblem, and spinning red propeller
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
      // Scale cleanly so plane matches classic Aviator proportions (~92px wide)
      const scale = Math.min(1.12, Math.max(0.86, width / 680));
      ctx.scale(scale, scale);

      // Subtle red aura behind aircraft during flight (disabled under thermal/eco throttling)
      if (flying && boosterRef.current.allocation.effects.enableGlow) {
        const glow = ctx.createRadialGradient(0, -10, 4, 0, -10, 56);
        glow.addColorStop(0, 'rgba(229, 25, 55, 0.32)');
        glow.addColorStop(0.6, 'rgba(229, 25, 55, 0.10)');
        glow.addColorStop(1, 'rgba(229, 25, 55, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, -10, 56, 0, Math.PI * 2);
        ctx.fill();
      }

      // Position aircraft so its bottom skid rests cleanly at (0, 0) on the trajectory tip
      ctx.translate(-4, -12);

      // 1. Far/upper wing peeking behind fuselage
      ctx.fillStyle = '#B80C27';
      ctx.strokeStyle = '#FF2748';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(6, -5);
      ctx.lineTo(-10, -21);
      ctx.lineTo(-18, -20);
      ctx.lineTo(-5, -4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 2. Main fuselage silhouette (nose cowling -> cockpit -> tail fin -> belly)
      const hullGrad = ctx.createLinearGradient(-38, -22, 34, 8);
      hullGrad.addColorStop(0, '#D91432');
      hullGrad.addColorStop(0.55, '#F01D3D');
      hullGrad.addColorStop(1, '#C40E29');

      ctx.fillStyle = hullGrad;
      ctx.strokeStyle = '#FF3352';
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      // Nose front cowling
      ctx.moveTo(32, -4);
      ctx.quadraticCurveTo(33, -10, 27, -11);
      // Top hood & windshield notch
      ctx.lineTo(13, -12);
      ctx.lineTo(6, -18);
      ctx.lineTo(0, -18);
      ctx.lineTo(-4, -9);
      // Dorsal spine back to swept vertical tail fin
      ctx.lineTo(-27, -9);
      ctx.lineTo(-34, -22);
      ctx.lineTo(-40, -22);
      ctx.lineTo(-35, -3);
      // Lower tail & curved belly forward to cowling chin
      ctx.quadraticCurveTo(-24, 5, -4, 6);
      ctx.lineTo(25, 4);
      ctx.quadraticCurveTo(32, 3, 32, -4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 3. Dark cutaway cockpit / dorsal fuselage shading (signature Spribe 2.5D contrast)
      ctx.fillStyle = '#14060A';
      ctx.beginPath();
      ctx.moveTo(10, -10);
      ctx.lineTo(5, -16);
      ctx.lineTo(1, -16);
      ctx.lineTo(-4, -7);
      ctx.lineTo(-22, -7);
      ctx.lineTo(-16, -2);
      ctx.lineTo(6, -3);
      ctx.closePath();
      ctx.fill();

      // Tail fin dark accent triangle
      ctx.fillStyle = '#1D050B';
      ctx.beginPath();
      ctx.moveTo(-30, -9);
      ctx.lineTo(-34, -18);
      ctx.lineTo(-37, -18);
      ctx.lineTo(-33, -8);
      ctx.closePath();
      ctx.fill();

      // 4. Lower near-side swept wing protruding smoothly across belly
      ctx.fillStyle = '#E51937';
      ctx.strokeStyle = '#FF3857';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(9, 1);
      ctx.lineTo(-14, 7);
      ctx.lineTo(-24, 5);
      ctx.lineTo(-5, -2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 5. Rear horizontal stabilizer fin
      ctx.fillStyle = '#C9102C';
      ctx.strokeStyle = '#FF3352';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-29, -3);
      ctx.lineTo(-42, -5);
      ctx.lineTo(-40, -1);
      ctx.lineTo(-28, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 6. Signature Aviator nose cowling panel + dark bold 'X' emblem
      ctx.fillStyle = '#E51937';
      ctx.strokeStyle = '#FF3D5B';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(14, -9, 13, 10, 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#120408';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(17.5, -7);
      ctx.lineTo(23.5, -1);
      ctx.moveTo(23.5, -7);
      ctx.lineTo(17.5, -1);
      ctx.stroke();

      // 7. Signature red landing skid / belly rail with twin struts (sits cleanly on curve)
      ctx.strokeStyle = '#E51937';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // Struts
      ctx.moveTo(-10, 5);
      ctx.lineTo(-12, 12);
      ctx.moveTo(12, 4);
      ctx.lineTo(14, 12);
      // Horizontal landing skid bar
      ctx.moveTo(-20, 12);
      ctx.lineTo(22, 12);
      ctx.quadraticCurveTo(27, 12, 29, 9);
      ctx.stroke();

      // 8. Nose spinner cone & spinning crimson propeller blades + motion blur arc
      ctx.fillStyle = '#FF2A4B';
      ctx.beginPath();
      ctx.ellipse(34, -3.5, 3.2, 2.6, 0, 0, Math.PI * 2);
      ctx.fill();

      // Motion-blur disc arc
      ctx.strokeStyle = 'rgba(229, 25, 55, 0.35)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(36.5, -3.5, 2.4, 16, 0.08, 0, Math.PI * 2);
      ctx.stroke();

      // Spinning red propeller blades
      const bladeSpan = 9 + Math.abs(Math.sin(timeSec * 44)) * 8;
      ctx.strokeStyle = '#FF294A';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(36.5, -3.5 - bladeSpan);
      ctx.quadraticCurveTo(39, -3.5, 36.5, -3.5 + bladeSpan);
      ctx.stroke();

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

      let displayMult = r.multiplier;
      let displayElapsed = r.elapsedMs;
      if (r.phase === 'flying') {
        if (flightClockStartRef.current === null) {
          flightClockStartRef.current = now - r.elapsedMs;
        }
        displayElapsed = Math.max(0, now - flightClockStartRef.current);
        displayMult = multiplierAtElapsedMs(displayElapsed);
      }

      const padLeft = 26;
      const padBottom = 26;
      const padTop = 22;
      const padRight = 20;
      const originX = padLeft;
      const originY = height - padBottom;
      const plotW = Math.max(100, width - padLeft - padRight);
      const plotH = Math.max(90, height - padTop - padBottom);

      // Classic Aviator rotating sunburst rays radiating from bottom-left origin
      ctx.save();
      ctx.beginPath();
      ctx.rect(originX, 0, width - originX, originY);
      ctx.clip();

      const rayCount = boosterRef.current.allocation.sunburstRayCount;
      const maxRayLen = Math.hypot(width, height) * 1.3;
      const spinAngle = r.phase === 'flying' ? timeSec * 0.11 : timeSec * 0.025;
      for (let i = 0; i < rayCount; i++) {
        if (i % 2 === 0) continue;
        const a1 = (i / rayCount) * Math.PI * 2 + spinAngle;
        const a2 = ((i + 0.55) / rayCount) * Math.PI * 2 + spinAngle;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.032)';
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.lineTo(originX + Math.cos(a1) * maxRayLen, originY + Math.sin(a1) * maxRayLen);
        ctx.lineTo(originX + Math.cos(a2) * maxRayLen, originY + Math.sin(a2) * maxRayLen);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Glowing dotted Y-axis (left) & X-axis (bottom) matching Aviator reference
      const yDotCount = 12;
      const yScroll = r.phase === 'flying' ? (displayElapsed * 0.035) % (plotH / yDotCount) : 0;
      for (let i = 0; i <= yDotCount; i++) {
        const dy = originY - (plotH / yDotCount) * i + yScroll;
        if (dy < padTop || dy > originY) continue;
        ctx.fillStyle = '#38BDF8';
        ctx.beginPath();
        ctx.arc(originX - 11, dy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      const xDotCount = 16;
      const xScroll = r.phase === 'flying' ? (displayElapsed * 0.04) % (plotW / xDotCount) : 0;
      for (let i = 0; i <= xDotCount; i++) {
        const dx = originX + (plotW / xDotCount) * i - xScroll;
        if (dx < originX || dx > width - padRight) continue;
        ctx.fillStyle = 'rgba(226, 232, 240, 0.75)';
        ctx.beginPath();
        ctx.arc(dx, originY + 12, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }

      // Thin axis lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(originX, padTop);
      ctx.lineTo(originX, originY);
      ctx.lineTo(width - padRight, originY);
      ctx.stroke();

      if (r.phase === 'betting') {
        const idleX = originX + 52;
        const idleY = originY - 6 + Math.sin(timeSec * 3.2) * 1.5;
        smoothPosRef.current = { x: idleX, y: idleY, angle: -0.06, initialized: true };
        drawAviatorPlane(idleX, idleY, -0.06, false, timeSec);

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
        const remainingMs = Math.max(0, (r.bettingEndsAt ?? Date.now()) - Date.now());
        if (progressWrapRef.current) {
          progressWrapRef.current.style.display = 'block';
        }
        if (progressBarRef.current) {
          const pct = Math.max(0, Math.min(100, (remainingMs / 5500) * 100));
          progressBarRef.current.style.transform = `scaleX(${pct / 100})`;
          progressBarRef.current.style.opacity = '1';
        }
      } else if (r.phase === 'flying') {
        const normT = 1 - Math.exp(-displayElapsed / 7800);
        const startX = originX + 52;
        const startY = originY - 6;
        const maxFlightX = originX + plotW * 0.85;
        const maxFlightY = originY - plotH * 0.82;

        // Smooth asymptotic climb + natural cruise hover at altitude
        const hoverBlend = Math.min(1, Math.pow(normT / 0.35, 2));
        const hoverWaveY = Math.sin(displayElapsed * 0.0021) * 10 * hoverBlend;
        const hoverWaveX = Math.cos(displayElapsed * 0.0014) * 5 * hoverBlend;

        const targetX = startX + (maxFlightX - startX) * normT + hoverWaveX;
        const targetY =
          startY - (startY - maxFlightY) * Math.pow(normT, 0.86) + hoverWaveY;

        const damp = 1 - Math.exp(-dtSec * 14);
        if (!smoothPosRef.current.initialized) {
          smoothPosRef.current = { x: targetX, y: targetY, angle: -0.22, initialized: true };
        } else {
          smoothPosRef.current.x += (targetX - smoothPosRef.current.x) * damp;
          smoothPosRef.current.y += (targetY - smoothPosRef.current.y) * damp;
        }

        const endX = smoothPosRef.current.x;
        const endY = smoothPosRef.current.y;
        const ctrlX = originX + (endX - originX) * 0.56;
        const ctrlY = originY - (originY - endY) * 0.14;

        // Solid crimson gradient fill beneath trajectory
        const areaGrad = ctx.createLinearGradient(0, endY, 0, originY);
        areaGrad.addColorStop(0, 'rgba(229, 25, 55, 0.44)');
        areaGrad.addColorStop(1, 'rgba(168, 14, 38, 0.16)');
        ctx.fillStyle = areaGrad;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.lineTo(endX, originY);
        ctx.closePath();
        ctx.fill();

        // Vivid red trajectory stroke
        ctx.strokeStyle = '#E51937';
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.stroke();

        const tx = endX - ctrlX;
        const ty = endY - ctrlY;
        const targetAngle = Math.max(-0.22, Math.min(-0.06, Math.atan2(ty, tx) * 0.55));
        smoothPosRef.current.angle += (targetAngle - smoothPosRef.current.angle) * damp;
        drawAviatorPlane(endX, endY, smoothPosRef.current.angle, true, timeSec);

        if (propellerWrapRef.current) {
          propellerWrapRef.current.style.display = 'none';
        }
        if (multiplierTextRef.current) {
          multiplierTextRef.current.style.display = 'block';
          multiplierTextRef.current.textContent = `${displayMult.toFixed(2)}x`;
          multiplierTextRef.current.className =
            'font-display font-extrabold tracking-tight tabular-nums text-5xl sm:text-6xl text-white select-none drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]';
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
        // Crashed — nose-dive smoothly downward from exact last airborne position
        if (crashClockStartRef.current === null) {
          crashClockStartRef.current = now;
        }
        const crashElapsed = Math.max(0, now - crashClockStartRef.current);
        const departProgress = Math.min(1, crashElapsed / 1350);
        const dropEase = Math.pow(departProgress, 1.55);

        let baseX = smoothPosRef.current.x;
        let baseY = smoothPosRef.current.y;
        const startAngle = smoothPosRef.current.initialized ? smoothPosRef.current.angle : -0.14;
        if (!smoothPosRef.current.initialized || baseX <= originX) {
          const normT = 1 - Math.exp(-r.elapsedMs / 7800);
          baseX = originX + 52 + (plotW * 0.85 - 52) * normT;
          baseY = originY - 6 - (plotH * 0.82 - 6) * Math.pow(normT, 0.86);
        }

        const fallX = baseX + departProgress * 110;
        const fallY = baseY + dropEase * (height - baseY + 75);
        const diveAngle = startAngle + (0.85 - startAngle) * Math.min(1, departProgress * 1.6);

        if (fallX < width + 60 && fallY < height + 60) {
          drawAviatorPlane(fallX, fallY, diveAngle, true, timeSec);
        }

        if (propellerWrapRef.current) {
          propellerWrapRef.current.style.display = 'none';
        }
        if (multiplierTextRef.current) {
          multiplierTextRef.current.style.display = 'block';
          multiplierTextRef.current.textContent = `${(r.crashMultiplier ?? r.multiplier).toFixed(2)}x`;
          multiplierTextRef.current.className =
            'font-display font-extrabold tracking-tight tabular-nums text-5xl sm:text-6xl text-[#E51937] select-none';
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
    <div className="bg-[#0B0C0F] border border-[#23252C] rounded-2xl overflow-hidden">
      {/* Classic Amber Header Strip */}
      <div className="bg-[#D48806] text-white text-[11px] font-extrabold tracking-widest text-center py-1 uppercase shadow-sm">
        LIVE GAME · {round.roundId}
      </div>

      <div
        ref={containerRef}
        data-testid="aviator-flight-stage"
        data-phase={round.phase}
        className="relative w-full h-[250px] sm:h-[310px] lg:h-[340px] bg-[#07080A] overflow-hidden select-none"
      >
        <canvas ref={canvasRef} className="block w-full h-full" />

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
            className={`font-display font-extrabold tracking-tight tabular-nums text-5xl sm:text-6xl text-white ${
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
            className="pointer-events-none absolute top-3 right-3 bg-[#22B122] text-white px-3.5 py-2 rounded-xl shadow-lg flex items-center gap-3 border border-emerald-300/30"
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
