import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ForwardedRef,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost';
type Size = 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap transition-[color,background-color,border-color,transform] active:translate-y-px disabled:cursor-not-allowed disabled:border disabled:border-dashed disabled:border-fg disabled:bg-canvas disabled:text-fg aria-disabled:cursor-not-allowed aria-disabled:border aria-disabled:border-dashed aria-disabled:border-fg aria-disabled:bg-canvas aria-disabled:text-fg';

const variants: Record<Variant, string> = {
  primary:
    'bg-primary text-on-primary border border-primary hover:bg-on-primary hover:text-primary',
  secondary:
    'border border-fg/30 bg-transparent text-fg hover:border-fg hover:bg-fg hover:text-canvas',
  ghost: 'text-fg hover:bg-fg hover:text-canvas',
};

const sizes: Record<Size, string> = {
  md: 'min-h-10 px-5 text-small',
  lg: 'min-h-[3.25rem] px-8 text-body',
};

interface StyleProps {
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
}

type ButtonProps = StyleProps &
  (
    | ({ href: string } & Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'className'>)
    | ({ href?: never } & Omit<ComponentPropsWithoutRef<'button'>, 'className'>)
  );

export const Button = forwardRef(function Button(
  { variant = 'primary', size = 'md', className, ...props }: ButtonProps,
  ref: ForwardedRef<HTMLButtonElement>,
) {
  const classes = cn(base, variants[variant], sizes[size], className);

  if (props.href !== undefined) {
    // eslint-disable-next-line jsx-a11y/anchor-has-content -- children arrive through props
    return <a {...props} className={classes} />;
  }
  const { type = 'button', ...rest } = props;
  return <button ref={ref} type={type} {...rest} className={classes} />;
});
