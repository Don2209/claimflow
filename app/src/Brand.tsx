import { LogoMark } from '@/components/Logo';

export type Brand = { name: string; logo: string; color: string } | null | undefined;

/** The top of a page clients see: the organisation's own logo and name when it has set them, otherwise ClaimsFlow. */
export function BrandHeader({ brand }: { brand: Brand }) {
  return (
    <header className="mb-5">
      {brand?.color && <div className="mb-4 h-1.5 rounded-full" style={{ background: brand.color }} aria-hidden="true" />}
      {brand?.logo || brand?.name ? (
        <p className="inline-flex items-center gap-3 text-[1.3rem] font-bold text-fg">
          {brand.logo && <img src={brand.logo} alt="" className="h-10 max-w-[10rem] object-contain" />}
          {brand.name}
        </p>
      ) : (
        <p className="inline-flex items-center gap-2 font-display text-[1.6rem] font-extrabold text-fg"><LogoMark /> ClaimsFlow</p>
      )}
    </header>
  );
}
