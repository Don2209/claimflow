import { useEffect, useRef } from 'react';

/**
 * A liquid that bursts out of a point, throws droplets, and floods the screen. Played
 * backwards it drains back into the point. A "goo" filter (blur, then a hard alpha cut) makes the
 * separate circles merge and pull apart like one liquid.
 */

export type SplashPhase = 'flood' | 'drain';

interface Blob {
  r: number;
  dx: number;
  dy: number;
  scale: number;
  delay: number;
  duration: number;
  easing: string;
}

const out = 'cubic-bezier(0.16, 1, 0.3, 1)';
const swell = 'cubic-bezier(0.7, 0, 0.2, 1)';

/** Fixed pseudo-random numbers, so every splash has the same pleasing shape. */
function wobble(seed: number) {
  const x = Math.sin(seed * 999) * 10000;
  return x - Math.floor(x);
}

function blobsFor(width: number, height: number, x: number, y: number): Blob[] {
  // Far enough to cover the furthest corner from the origin.
  const reach = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
  const blobs: Blob[] = [];

  // Lobes that surge out first, so the edge of the liquid is uneven.
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2 + wobble(i) * 0.6;
    const distance = 70 + wobble(i + 20) * 150;
    blobs.push({
      r: 26 + wobble(i + 40) * 22,
      dx: Math.cos(angle) * distance,
      dy: Math.sin(angle) * distance,
      scale: 1,
      delay: wobble(i + 60) * 120,
      duration: 650,
      easing: out,
    });
  }

  // Droplets thrown further, which shrink as they land.
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2 + wobble(i + 80) * 0.5;
    const distance = 180 + wobble(i + 100) * 320;
    blobs.push({
      r: 5 + wobble(i + 120) * 9,
      dx: Math.cos(angle) * distance,
      dy: Math.sin(angle) * distance + 40,
      scale: 0.4,
      delay: 60 + wobble(i + 140) * 140,
      duration: 800,
      easing: out,
    });
  }

  // Surges that run just ahead of the body, so its front stays wavy rather than a clean circle.
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * Math.PI * 2 + wobble(i + 160) * 0.7;
    const distance = reach * (0.36 + wobble(i + 180) * 0.16);
    blobs.push({
      r: 50 + wobble(i + 200) * 30,
      dx: Math.cos(angle) * distance,
      dy: Math.sin(angle) * distance,
      scale: 3.5 + wobble(i + 220) * 2,
      delay: 160 + wobble(i + 240) * 80,
      duration: 900,
      easing: swell,
    });
  }

  // The body of the liquid: swells from the button until the screen is covered.
  blobs.push({
    r: 40,
    dx: 0,
    dy: 0,
    scale: (reach / 40) * 1.15,
    delay: 300,
    duration: 950,
    easing: swell,
  });
  return blobs;
}

export function LiquidSplash({
  x,
  y,
  phase,
  onDone,
  color = '#fbfaf6',
}: {
  x: number;
  y: number;
  phase: SplashPhase;
  onDone: () => void;
  /** The liquid's colour. Match it to whatever the screen shows once covered. */
  color?: string;
}) {
  const group = useRef<SVGGElement>(null);
  const animations = useRef<Animation[]>([]);
  const done = useRef(onDone);
  done.current = onDone;

  // Flood once, when it first appears.
  useEffect(() => {
    const circles = [...(group.current?.querySelectorAll('circle') ?? [])];
    const blobs = blobsFor(window.innerWidth, window.innerHeight, x, y);
    animations.current = circles.map((circle, index) => {
      const blob = blobs[index];
      return circle.animate(
        [
          { transform: 'translate(0px, 0px) scale(0.05)' },
          { transform: `translate(${blob.dx}px, ${blob.dy}px) scale(${blob.scale})` },
        ],
        { duration: blob.duration, delay: blob.delay, easing: blob.easing, fill: 'both' },
      );
    });
    const body = animations.current[animations.current.length - 1];
    body.finished.then(() => done.current()).catch(() => {});
    return () => animations.current.forEach((animation) => animation.cancel());
    // The splash is drawn for one origin; a new origin means a new splash.
  }, [x, y]);

  // Drain: the same motion played backwards, quicker.
  useEffect(() => {
    if (phase !== 'drain') return;
    animations.current.forEach((animation) => {
      animation.playbackRate = -2.4;
      animation.play();
    });
    Promise.all(animations.current.map((animation) => animation.finished))
      .then(() => done.current())
      .catch(() => {});
  }, [phase]);

  const blobs = blobsFor(
    typeof window === 'undefined' ? 1440 : window.innerWidth,
    typeof window === 'undefined' ? 900 : window.innerHeight,
    x,
    y,
  );

  return (
    <svg aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 size-full">
      <defs>
        <filter id="liquid-goo" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%" filterUnits="userSpaceOnUse">
          <feGaussianBlur in="SourceGraphic" stdDeviation="10" result="blur" />
          <feColorMatrix
            in="blur"
            mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10"
          />
        </filter>
      </defs>
      <g ref={group} filter="url(#liquid-goo)" fill={color}>
        {blobs.map((blob, index) => (
          <circle
            // The list never changes while it is shown.
            key={index}
            cx={x}
            cy={y}
            r={blob.r}
            style={{
              transformBox: 'fill-box',
              transformOrigin: 'center',
              transform: 'scale(0.05)',
            }}
          />
        ))}
      </g>
    </svg>
  );
}
