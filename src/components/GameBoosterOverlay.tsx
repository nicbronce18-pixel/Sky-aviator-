import React, { useEffect, useState } from 'react';
import { BatteryLow, Cpu, MemoryStick, Thermometer, Wifi, Zap } from 'lucide-react';
import { gameBooster, type GameBoosterSnapshot } from '../lib/gameBooster';
import type { RoundPhase } from '../shared/types';

interface GameBoosterOverlayProps {
  phase: RoundPhase;
}

/**
 * Compact pre-round Game Booster overlay that briefly pulses during the
 * pre-round countdown (`phase === 'betting'`) to confirm active CPU/GPU,
 * RAM hygiene, and live ping optimization, then automatically collapses
 * and hides once the round starts (`phase === 'flying'`).
 */
export const GameBoosterOverlay: React.FC<GameBoosterOverlayProps> = ({ phase }) => {
  const [snap, setSnap] = useState<GameBoosterSnapshot>(() => gameBooster.getSnapshot());
  const [pulseActive, setPulseActive] = useState<boolean>(false);

  useEffect(() => {
    return gameBooster.subscribe(setSnap);
  }, []);

  useEffect(() => {
    if (phase === 'betting') {
      setPulseActive(true);
      const timer = window.setTimeout(() => setPulseActive(false), 1800);
      return () => window.clearTimeout(timer);
    }
    setPulseActive(false);
    return undefined;
  }, [phase, snap.lastBoostAt]);

  const isVisible = phase === 'betting';
  const { allocation, ping, memory, battery, ws, platformBridge } = snap;

  const pingColorClass =
    ws.health === 'reconnecting' || ping.health === 'high_jitter'
      ? 'text-[#FF5C74]'
      : ws.health === 'buffered' || ping.health === 'moderate'
        ? 'text-amber-300'
        : 'text-emerald-400';

  const profileLabel =
    allocation.profile === 'turbo'
      ? 'TURBO'
      : allocation.profile === 'eco'
        ? 'ECO'
        : 'BAL';

  const bridgeLabel =
    platformBridge === 'android_game_mode'
      ? 'Android GM'
      : platformBridge === 'ios_game_mode'
        ? 'iOS GM'
        : 'Web Boost';

  const ramLabel =
    memory.status === 'pressure'
      ? memory.usedHeapMb !== null
        ? `${Math.round(memory.usedHeapMb)}MB!`
        : 'RAM High'
      : memory.status === 'reclaimed'
        ? 'RAM Ready'
        : memory.usedHeapMb !== null
          ? `${Math.round(memory.usedHeapMb)}MB`
          : 'RAM OK';

  const lowBattery = Boolean(battery && !battery.charging && battery.level <= 0.2);

  return (
    <div
      data-testid="game-booster-overlay"
      data-visible={isVisible ? 'true' : 'false'}
      data-bridge={platformBridge}
      aria-hidden={!isVisible}
      className={`pointer-events-none absolute top-2.5 left-2.5 z-10 max-w-[calc(100%-1.25rem)] transition-all duration-300 ease-out ${
        isVisible
          ? 'opacity-100 translate-y-0 scale-100'
          : 'opacity-0 -translate-y-2 scale-95'
      }`}
    >
      <div
        className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-1 rounded-xl border text-[10px] sm:text-[11px] font-mono-tabular leading-none ${
          allocation.effects.enableBlur ? 'backdrop-blur-md' : ''
        } ${
          pulseActive
            ? 'bg-[#0C1210]/90 border-emerald-400/50 shadow-[0_0_16px_rgba(16,185,129,0.22)]'
            : 'bg-black/75 border-white/12 shadow-sm'
        }`}
      >
        {/* Active Boost Title */}
        <span className="inline-flex items-center gap-1 font-display font-bold tracking-wide text-emerald-300 uppercase">
          <Zap
            className={`w-3 h-3 text-emerald-400 ${pulseActive ? 'animate-pulse' : ''}`}
            aria-hidden="true"
          />
          <span>{bridgeLabel}</span>
        </span>

        <span className="h-3 w-px bg-white/15 hidden sm:inline-block" aria-hidden="true" />

        {/* CPU / GPU Target FPS */}
        <span className="inline-flex items-center gap-1 text-zinc-200 font-semibold">
          <Cpu className="w-3 h-3 text-sky-400" aria-hidden="true" />
          <span>
            {profileLabel} {allocation.targetFps}
          </span>
        </span>

        {/* RAM Status */}
        <span className="inline-flex items-center gap-1 text-zinc-200 font-semibold">
          <MemoryStick
            className={`w-3 h-3 ${
              memory.status === 'pressure' ? 'text-amber-400' : 'text-emerald-400'
            }`}
            aria-hidden="true"
          />
          <span>{ramLabel}</span>
        </span>

        {/* Live Ping / WS Priority */}
        <span className={`inline-flex items-center gap-1 font-bold ${pingColorClass}`}>
          <Wifi className="w-3 h-3" aria-hidden="true" />
          <span>
            {ws.health === 'reconnecting' ? 'SYNC' : `${Math.round(ping.ewmaRttMs)}ms`}
          </span>
        </span>

        {/* Thermal / Low Battery Indicator (only when active) */}
        {(allocation.thermalState !== 'cool' || lowBattery) && (
          <span className="inline-flex items-center gap-0.5 text-amber-300 font-semibold">
            {lowBattery ? (
              <BatteryLow className="w-3 h-3" aria-hidden="true" />
            ) : (
              <Thermometer className="w-3 h-3" aria-hidden="true" />
            )}
            <span className="uppercase">{allocation.thermalState === 'throttled' ? 'THRM' : 'WARM'}</span>
          </span>
        )}
      </div>
    </div>
  );
};
