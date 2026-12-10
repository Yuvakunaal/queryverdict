// Motion (P-142): the app's thin layer over Animate UI. Every animation goes through here or through
// an Animate UI primitive under MotionRoot, so one rule holds everywhere: with reduced motion (the
// operating system's setting, or Settings → Animations → Off) the page is drawn still, with the same
// content in the same place. Numbers of a real report are never animated: a measured value is shown
// as itself, not counted up to.
import type { ReactNode } from 'react';
import { Effect } from '@animate-ui/react/primitives/effects/effect';
import { CountingNumber } from '@animate-ui/react/primitives/texts/counting-number';
import { ShimmeringText } from '@animate-ui/react/primitives/texts/shimmering';
import { AnimateUIProvider } from '@animate-ui/react/provider';
import { useShouldReduceMotion } from '@animate-ui/react/utils/motion';

export function MotionRoot({ still, children }: { readonly still: boolean; readonly children: ReactNode }) {
  return (
    <AnimateUIProvider reducedMotion={still ? 'always' : 'user'}>
      {children}
    </AnimateUIProvider>
  );
}

/**
 * A count that runs up to its value the first time it is seen. For the example's tallies only
 * (landing page, demo guide). A value that is not an exact JavaScript integer is shown as text.
 */
export function Tally({ value, prefix = '' }: { readonly value: number | string; readonly prefix?: string }) {
  const still = useShouldReduceMotion();
  const n = Number(value);
  const exact = Number.isSafeInteger(n) && String(n) === String(value);
  if (still || !exact) return <>{`${prefix}${exact ? n.toLocaleString('en-US') : value}`}</>;
  return (
    <>
      {prefix}
      <CountingNumber number={n} thousandSeparator="," inView />
    </>
  );
}

/** Content that rises into place when it is first scrolled to. */
export function Reveal({ children, className, delay = 0 }: { readonly children: ReactNode; readonly className?: string; readonly delay?: number }) {
  const still = useShouldReduceMotion();
  if (still) return <div className={className}>{children}</div>;
  return (
    <Effect className={className} data-reveal="" inView inViewMargin="0px 0px -10% 0px" fade slide={{ offset: 20 }} delay={delay}>
      {children}
    </Effect>
  );
}

/** Work in progress, as moving text. Visual only: the status region announces the same state. */
export function Busy({ text }: { readonly text: string }) {
  const still = useShouldReduceMotion();
  return (
    <p className="busy-text" aria-hidden="true">
      <span className="busy-dot" />
      {still ? text : <ShimmeringText text={text} color="var(--text-muted)" shimmeringColor="var(--text)" duration={1.2} />}
    </p>
  );
}
