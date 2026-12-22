import { useRef, type CSSProperties, type PointerEvent } from 'react';
import { Photo } from '@/components/Photo';
import { classes, heroFile } from '@/content/home';
import { cn } from '@/lib/cn';
import { CurvedPaper, type PaperState } from './CurvedPaper';

// The motor checklist, in the order it appears on the page.
const [form, police, licence, registration, quotes, assessor] = classes.groups[0].items;

interface Placed {
  label: string;
  state?: PaperState;
  detail?: string;
  bend: number;
  /** Degrees. */
  turn: number;
  /** How far it follows the pointer, in pixels. Nearer papers move more. */
  depth: number;
  className: string;
}

const behind: Placed[] = [
  {
    label: assessor,
    bend: -20,
    turn: 9,
    depth: 5,
    className: 'left-[13%] top-[-3%] w-[17%] blur-[3px] max-sm:hidden',
  },
  {
    label: quotes,
    bend: -22,
    turn: -10,
    depth: 6,
    className: 'right-[12%] top-[1%] w-[19%] blur-[2px] max-sm:hidden',
  },
];

const inFront: Placed[] = [
  {
    label: form,
    state: 'found',
    bend: 26,
    turn: -9,
    depth: 16,
    className: 'left-[-1%] top-[20%] w-[25%] max-sm:left-[-5%] max-sm:top-[4%] max-sm:w-[40%]',
  },
  {
    label: licence,
    state: 'found',
    bend: 22,
    turn: 6,
    depth: 24,
    className: 'left-[11%] top-[59%] w-[21%] max-sm:hidden',
  },
  {
    label: registration,
    state: 'found',
    detail: 'SMP 1234',
    bend: 24,
    turn: 8,
    depth: 14,
    className: 'right-[-1%] top-[25%] w-[23%] max-sm:right-[-5%] max-sm:top-[2%] max-sm:w-[38%]',
  },
  {
    label: police,
    state: 'missing',
    bend: 24,
    turn: -5,
    depth: 26,
    className: 'right-[9%] top-[58%] w-[25%] max-sm:right-[-3%] max-sm:top-[62%] max-sm:w-[46%]',
  },
];

function Papers({ papers, first }: { papers: Placed[]; first: number }) {
  return papers.map(({ className, turn, depth, label, ...paper }, index) => (
    <div
      key={label}
      className={cn('float', className)}
      style={{ '--turn': `${turn}deg`, '--depth': depth } as CSSProperties}
    >
      <div className="land" style={{ '--i': (first + index) * 0.45 } as CSSProperties}>
        <CurvedPaper label={label} {...paper} />
        {paper.state === 'missing' && (
          <div className="thump absolute inset-x-0 top-[48%] text-center">
            <span className="stamp rotate-[-4deg] bg-canvas text-[0.8125rem] sm:text-[1.125rem] lg:text-[1.375rem]">
              {heroFile.stamp}
            </span>
          </div>
        )}
      </div>
    </div>
  ));
}

/** The wrecked car with its paperwork adrift around it, and one document that never arrived. */
export function FloatingPapers() {
  const stage = useRef<HTMLDivElement>(null);

  const follow = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || !stage.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = stage.current.getBoundingClientRect();
    stage.current.style.setProperty(
      '--px',
      String(((event.clientX - box.left) / box.width) * 2 - 1),
    );
    stage.current.style.setProperty(
      '--py',
      String(((event.clientY - box.top) / box.height) * 2 - 1),
    );
  };

  return (
    <div
      ref={stage}
      role="img"
      aria-label={heroFile.label}
      onPointerMove={follow}
      className="relative mx-auto aspect-[1180/560] w-full max-w-[74rem] max-sm:aspect-[10/9]"
    >
      <Papers papers={behind} first={0} />
      <Photo
        id="elephant-car-cutout"
        alt=""
        sizes="(min-width: 1184px) 52rem, (min-width: 640px) 70vw, 100vw"
        priority
        className="absolute bottom-0 left-1/2 w-[70%] max-w-none -translate-x-1/2 max-sm:bottom-[12%] max-sm:w-[104%]"
      />
      <Papers papers={inFront} first={2} />
      <p
        aria-hidden="true"
        className="pen absolute bottom-[-6%] left-[36%] rotate-[-3deg] max-sm:bottom-[-5%] max-sm:left-[4%]"
      >
        {heroFile.note}
      </p>
      <span
        aria-hidden="true"
        className="absolute bottom-0 right-0 text-micro text-muted max-sm:bottom-[-1.5rem]"
      >
        {heroFile.tag}
      </span>
    </div>
  );
}
