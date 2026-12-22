import { m, useScroll, useTransform } from 'framer-motion';
import { useRef, type ReactNode } from 'react';
import type { PhotoId } from '@/content/photos';
import { cn } from '@/lib/cn';
import { useReducedMotionPreference } from '@/lib/motion';
import { Photo } from './Photo';

/**
 * Scroll movement for the website. Everything here is still for anyone whose device asks for
 * reduced motion, and the prerendered HTML is the resting state, so nothing depends on it.
 */

const ease = [0.2, 0.7, 0.2, 1] as const;

/**
 * A photo that drifts inside its frame as the frame crosses the window.
 * `strength` is how far it travels, as a percentage of the frame's height, each way.
 */
export function ParallaxPhoto({
  id,
  sizes,
  alt = '',
  priority,
  strength = 12,
  className,
  imageClassName,
  children,
}: {
  id: PhotoId;
  sizes: string;
  alt?: string;
  priority?: boolean;
  strength?: number;
  className?: string;
  imageClassName?: string;
  children?: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPreference();
  const { scrollYProgress } = useScroll({ target: frame, offset: ['start end', 'end start'] });
  const y = useTransform(scrollYProgress, [0, 1], [`-${strength}%`, `${strength}%`]);

  return (
    <div ref={frame} className={cn('relative overflow-hidden', className)}>
      <m.div
        className="absolute inset-x-0"
        style={{
          top: `-${strength}%`,
          bottom: `-${strength}%`,
          y: reduced ? 0 : y,
        }}
      >
        <Photo
          id={id}
          alt={alt}
          sizes={sizes}
          priority={priority}
          className={cn('size-full object-cover', imageClassName)}
        />
      </m.div>
      {children}
    </div>
  );
}

/** Rises into place the first time it comes into view. `order` staggers a group. */
export function Reveal({
  children,
  order = 0,
  className,
  as = 'div',
}: {
  children: ReactNode;
  order?: number;
  className?: string;
  as?: 'div' | 'li' | 'span';
}) {
  const reduced = useReducedMotionPreference();
  const Tag = as === 'li' ? m.li : as === 'span' ? m.span : m.div;
  if (reduced) {
    const Plain = as;
    return <Plain className={className}>{children}</Plain>;
  }
  return (
    <Tag
      data-reveal=""
      className={className}
      initial={{ opacity: 0, y: 36 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.25 }}
      transition={{ duration: 0.9, ease, delay: order * 0.12 }}
    >
      {children}
    </Tag>
  );
}
