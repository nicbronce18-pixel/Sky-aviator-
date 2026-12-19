import { useEffect, useRef, useState } from 'react';

interface AnimatedInrBalanceProps {
  value: number;
  className?: string;
  showSymbol?: boolean;
  flashOnChange?: boolean;
}

export function formatInrValue(amount: number, showSymbol = true): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return showSymbol ? `₹${formatted}` : formatted;
}

export function AnimatedInrBalance({
  value,
  className = '',
  showSymbol = true,
  flashOnChange = false,
}: AnimatedInrBalanceProps) {
  const [displayValue, setDisplayValue] = useState(value);
  const [flashing, setFlashing] = useState(false);
  const prevValueRef = useRef(value);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const startVal = prevValueRef.current;
    const endVal = Number.isFinite(value) ? value : 0;
    if (Math.abs(endVal - startVal) < 0.005) {
      setDisplayValue(endVal);
      prevValueRef.current = endVal;
      return;
    }

    if (flashOnChange) {
      setFlashing(true);
      const t = window.setTimeout(() => setFlashing(false), 580);
      // Cleanup handled below
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      const duration = 520;
      const startTime = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setDisplayValue(startVal + (endVal - startVal) * eased);
        if (progress < 1) {
          rafRef.current = requestAnimationFrame(step);
        } else {
          setDisplayValue(endVal);
          prevValueRef.current = endVal;
          rafRef.current = null;
        }
      };
      rafRef.current = requestAnimationFrame(step);
      return () => {
        window.clearTimeout(t);
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      };
    }

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    const duration = 520;
    const startTime = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(startVal + (endVal - startVal) * eased);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        setDisplayValue(endVal);
        prevValueRef.current = endVal;
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [value, flashOnChange]);

  return (
    <span className={`${className} ${flashing ? 'av-balance-flash' : ''}`}>
      {formatInrValue(displayValue, showSymbol)}
    </span>
  );
}
