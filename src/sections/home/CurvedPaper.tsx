import { useId } from 'react';
import { lang } from '@/i18n/languages';

export type PaperState = 'plain' | 'found' | 'missing';

const left = 10;
const right = 230;

/** A point on a sheet that bends: the middle of each line sits `bend / 2` away from its ends. */
const at = (x: number, y: number, bend: number) => {
  const t = (x - left) / (right - left);
  return `${x.toFixed(1)} ${(y + bend * 2 * t * (1 - t)).toFixed(1)}`;
};

const rule = (from: number, to: number, y: number, bend: number) =>
  Array.from(
    { length: 9 },
    (_, i) => `${i ? 'L' : 'M'}${at(from + ((to - from) * i) / 8, y, bend)}`,
  ).join('');

/** Ethiopic letters are about twice as wide as the condensed Latin headline face. */
const letterWidth = lang === 'am' ? 0.78 : 0.44;

/**
 * A claim document, bent as if it were wrapped round something, with its name along the curve.
 * A missing one is only an outline. Decorative: the words beside it carry the meaning.
 */
export function CurvedPaper({
  label,
  bend = 18,
  state = 'plain',
  detail,
  wrong,
}: {
  label: string;
  bend?: number;
  state?: PaperState;
  /** One value printed on the document, such as a registration number. */
  detail?: string;
  /** Circles the value in pen. */
  wrong?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const missing = state === 'missing';
  const outline = `M${left} 24Q120 ${24 + bend} ${right} 24L${right} 148Q120 ${148 + bend} ${left} 148Z`;
  const size = Math.min(23, 172 / (label.length * letterWidth));

  return (
    <svg viewBox="0 0 240 176" aria-hidden="true" className="block w-full overflow-visible">
      <defs>
        <path id={`${id}-name`} d={rule(24, 226, 56, bend)} />
      </defs>
      <path
        d={outline}
        fill={missing ? 'rgb(var(--canvas))' : '#fff'}
        stroke={missing ? 'rgb(var(--pen))' : '#000'}
        strokeWidth={missing ? 2.5 : 1}
        strokeDasharray={missing ? '8 7' : undefined}
      />
      <text
        fontSize={size}
        fontWeight="800"
        fill={missing ? 'rgb(var(--pen))' : '#000'}
        className="font-display"
      >
        <textPath href={`#${id}-name`}>{label}</textPath>
      </text>
      {!missing && (
        <g fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round">
          <path d={rule(24, 96, 78, bend)} />
          <path d={rule(108, 206, 78, bend)} strokeWidth="1.2" />
          <path d={rule(24, 80, 95, bend)} />
          <path d={rule(108, detail ? 150 : 190, 95, bend)} strokeWidth="1.2" />
          <path d={rule(24, 90, 112, bend)} />
          {!detail && <path d={rule(108, 212, 112, bend)} strokeWidth="1.2" />}
          <path d={rule(24, 70, 129, bend)} />
          {!detail && <path d={rule(108, 170, 129, bend)} strokeWidth="1.2" />}
        </g>
      )}
      {detail && !missing && (
        <text
          x="110"
          y={124 + bend * 0.46}
          fontSize="24"
          fontWeight="800"
          fill="#000"
          className="font-display"
        >
          {detail}
        </text>
      )}
      {wrong && (
        <ellipse
          cx="149"
          cy={116 + bend * 0.46}
          rx="53"
          ry="18"
          fill="none"
          stroke="#000"
          strokeWidth="3.5"
          transform={`rotate(-4 149 ${116 + bend * 0.46})`}
        />
      )}
      {state === 'found' && (
        <g transform="translate(212 24)">
          <circle r="14" fill="#000" stroke="#fff" strokeWidth="2" />
          <path
            d="m-6 .5 4 4.5L6-4.5"
            fill="none"
            stroke="#fff"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      )}
    </svg>
  );
}
