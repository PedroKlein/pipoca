import { Dialog } from "@pipoca/ui";
import type { ReactElement } from "react";
import { useMe } from "../data/hooks";
import { PluginBoundary } from "../plugin-boundary";
import { FooterContext, StepFooter } from "./footer";
import { type WizardStep, useDone } from "./step";

// One setup step over the page it was asked from, outside the wizard
// (ADR 0089).
export function StepDialog({
  step: { id, phase, step },
  onClose,
}: {
  readonly step: WizardStep;
  readonly onClose: () => void;
}): ReactElement {
  const { team } = useMe();
  const done = useDone({ id, phase, step });

  return (
    <Dialog
      open
      onClose={onClose}
      title={step.heading}
      description={step.description}
      size="lg"
    >
      <div className="flex max-h-[min(70dvh,640px)] flex-col gap-6 overflow-y-auto px-5 pt-3 pb-5">
        <FooterContext
          value={{
            back: undefined,
            next: async () => {
              onClose();

              return Promise.resolve();
            },
            done,
            skippable: false,
            label: "Done",
          }}
        >
          <PluginBoundary name={id}>
            <step.Step solo={!team} />
          </PluginBoundary>
          {step.ownFooter !== true && <StepFooter />}
        </FooterContext>
      </div>
    </Dialog>
  );
}
