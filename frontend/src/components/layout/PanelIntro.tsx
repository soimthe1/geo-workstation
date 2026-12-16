import { HelpTip } from '@/components/layout/HelpTip';

interface PanelIntroProps {
  title: string;
  /** One sentence answering "what is this panel for?". */
  summary: string;
  /** How to actually use it. */
  steps?: string[];
}

/**
 * The heading of a right-panel tab, with its explanation behind a question mark.
 *
 * The summary and the steps used to be printed permanently under every title. That filled a 360px
 * panel with prose and pushed the controls below the fold — and an explanation you have read
 * twenty times is noise, however good it was the first time. None of the words were cut; they
 * moved into a popover, so the panel is dense for someone who knows it and complete for someone
 * who does not.
 *
 * The title stays visible: it is how a panel is identified at a glance, and how the browser
 * suites find one.
 */
export function PanelIntro({ title, summary, steps }: PanelIntroProps) {
  return (
    <div className="flex items-center gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border)' }}>
      <strong className="min-w-0 flex-1 truncate text-xs">{title}</strong>
      <HelpTip label={`What ${title} is for`} title={title}>
        <p>{summary}</p>
        {steps?.length ? (
          <ol className="list-decimal space-y-1 ps-4">
            {steps.map(step => <li key={step}>{step}</li>)}
          </ol>
        ) : null}
      </HelpTip>
    </div>
  );
}
