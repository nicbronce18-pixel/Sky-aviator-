import React from 'react';

interface AviatorPlaneIconProps {
  className?: string;
}

/**
 * High-precision infinite-resolution vector recreation of the classic red
 * Aviator propeller aircraft silhouette (crimson body, dark cutaway cockpit,
 * swept wings, nose X emblem, and tapered twin propeller blades).
 */
export const AviatorPlaneIcon: React.FC<AviatorPlaneIconProps> = ({
  className = 'w-28 h-16',
}) => (
  <svg
    viewBox="0 0 220 120"
    className={className}
    fill="none"
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="av-hd-hull" x1="20" y1="95" x2="185" y2="30" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#D60B22" />
        <stop offset="48%" stopColor="#FF1730" />
        <stop offset="100%" stopColor="#E10F26" />
      </linearGradient>
      <linearGradient id="av-hd-wing" x1="40" y1="70" x2="145" y2="48" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FF2A44" />
        <stop offset="100%" stopColor="#CC0A20" />
      </linearGradient>
      <filter id="av-hd-glow" x="-15%" y="-15%" width="130%" height="130%">
        <feDropShadow dx="0" dy="0" stdDeviation="3.2" floodColor="#FF1E38" floodOpacity="0.45" />
      </filter>
    </defs>

    <g filter="url(#av-hd-glow)" transform="rotate(-11 112 62)">
      {/* Rear horizontal stabilizer fin */}
      <path
        d="M36 68 L14 66 L18 74 L42 74 Z"
        fill="#D60B22"
        stroke="#FF3B52"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />

      {/* Main fuselage outer silhouette (nose cowling -> dorsal spine -> vertical tail -> belly) */}
      <path
        d="M168 42
           C175 42 179 47 179 55
           C179 65 174 71 164 72
           L56 76
           L30 78
           L26 70
           L35 55
           L28 45
           L36 42
           L52 46
           L66 56
           L110 53
           L120 40
           L140 39
           L146 44
           Z"
        fill="url(#av-hd-hull)"
        stroke="#FF3D55"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />

      {/* Deep obsidian dorsal/cockpit cutaway shading */}
      <path
        d="M123 43 L137 42 L142 46 L116 49 Z"
        fill="#0D0608"
      />
      <path
        d="M108 55 L146 50 L161 52 L160 66 L118 68 L104 60 Z"
        fill="#0D0608"
      />

      {/* Bold forward nose triangle accent */}
      <path
        d="M124 55 L146 52 L142 64 Z"
        fill="#FF1B34"
      />

      {/* Signature nose 'X' emblem in crisp vector strokes */}
      <path
        d="M150 53.5 L158.5 63.5 M158.5 53.5 L150 63.5"
        stroke="#FF233D"
        strokeWidth="2.7"
        strokeLinecap="round"
      />

      {/* Sharp lower cutaway groove under tail */}
      <path
        d="M42 69 L88 67 L78 72 L40 73 Z"
        fill="#0D0608"
      />

      {/* Upper wing peeking back */}
      <path
        d="M92 54 L76 34 L63 36 L72 56 Z"
        fill="#B5091E"
        stroke="#FF344C"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />

      {/* Signature bold swept main wing across center fuselage */}
      <path
        d="M132 58 L70 48 L56 54 L66 64 L96 67 L130 61 Z"
        fill="url(#av-hd-wing)"
        stroke="#0D0608"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M128 58 L72 50"
        stroke="#FF596E"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.85"
      />

      {/* Nose spinner cone */}
      <path
        d="M180 48 C189 49 194 52 194 56 C194 60 189 63 180 64 Z"
        fill="#FF203A"
        stroke="#FF596E"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />

      {/* Iconic tapered twin crimson propeller blades */}
      <path
        d="M185 49 L190 12 C192 8 197 10 198 16 L190 50 Z"
        fill="#F20F26"
        stroke="#FF4A60"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M186 63 L188 99 C188 103 182 103 180 96 L181 62 Z"
        fill="#E10F26"
        stroke="#FF4A60"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </g>
  </svg>
);
