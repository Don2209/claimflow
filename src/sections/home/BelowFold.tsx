import { demoSection } from '@/content/home';
import { lang } from '@/i18n/languages';
import { DemoSection } from '../shared/DemoSection';
import { Booking } from './Booking';
import { ClassesOfLoss } from './ClassesOfLoss';
import { Questions } from './Questions';
import { HowItWorks } from './HowItWorks';
import { HumanInLoop } from './HumanInLoop';
import { Industries } from './Industries';
import { PilotBand } from './PilotBand';
import { WhoFor } from './WhoFor';

/** Everything after the problem section. Loaded as a separate chunk to keep first load light. */
export default function BelowFold() {
  return (
    <>
      <HowItWorks />
      {/* The demo, the industries and the FAQ are English only. Translated pages keep the insurance sections. */}
      {lang === 'en' ? (
        <>
          <DemoSection {...demoSection} tone="sun" />
          <Industries />
        </>
      ) : (
        <>
          <ClassesOfLoss />
          <WhoFor />
        </>
      )}
      <HumanInLoop />
      <PilotBand />
      {lang === 'en' ? <Questions /> : <div className="pb-section" />}
      <Booking />
    </>
  );
}
