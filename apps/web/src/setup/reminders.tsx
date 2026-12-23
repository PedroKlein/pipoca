import { Button, Icon, Row, Rows } from "@pipoca/ui";
import type { ReactElement, ReactNode } from "react";
import { request } from "../data/client";
import { seed, useMe, useQuery } from "../data/hooks";
import { href, navigate } from "../router";
import { type WizardStep, useDone } from "./step";
import { holds, usePiSetup } from "./pi-setup";
import { StepDialog } from "./step-dialog";
import { personSteps } from "./steps";

// The steps someone skipped, or never did before the setup existed, stay on
// home until they're done or dismissed (ADR 0063). A solo install has no
// wizard, so each opens over home instead (ADR 0089).
export function SetupReminders({
  opened,
}: {
  readonly opened: string | undefined;
}): ReactElement {
  const { solo } = useMe();

  const steps = personSteps(solo).toSorted((a, b) => rank(a) - rank(b));

  // A plugin's flow may come back to its server step, which on a solo
  // install its personal one covers.
  const open = solo
    ? steps.find(({ id }) => id === opened?.replace(/^server:/, ""))
    : undefined;

  const { dismissed = [], serverPending = false } =
    useQuery("me.setup").data ?? {};

  return (
    <section
      aria-label="Finish setting up"
      className="flex flex-col gap-1.5 not-has-[li]:hidden"
    >
      <h2 className="text-label font-medium text-fg-dim">Finish setting up</h2>
      <Rows>
        {serverPending && !solo && (
          <Row
            title="Set up the server"
            description="Sign-in, code hosts, shared models and where Sessions run"
          >
            <SetUpLink step="server:who">Set up</SetUpLink>
          </Row>
        )}
        {steps
          .filter((step) => blocks(step) || !dismissed.includes(step.id))
          .map((step) => (
            <Reminder
              key={step.id}
              step={step}
              onDismiss={() => {
                void request("me.setup.update", {
                  body: { dismiss: step.id },
                }).then((saved) => {
                  seed("me.setup", saved);
                });
              }}
            />
          ))}
      </Rows>
      {open && (
        <StepDialog
          key={open.id}
          step={open}
          onClose={() => {
            navigate(href("home"));
          }}
        />
      )}
    </section>
  );
}

// Pi can't answer without a model, so that step can't be put away.
const blocks = ({ step }: WizardStep): boolean => step.connectsModel === true;

// What Pi can't do without, then what every Session gets, then the rest.
function rank(step: WizardStep): number {
  if (blocks(step)) {
    return 0;
  }

  return step.id === "profile" ? 1 : 2;
}

function SetUpLink({
  step,
  children,
}: {
  readonly step: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <a
      href={href("getStarted", { step })}
      className="inline-flex h-control items-center rounded-md border border-line bg-elevated px-3 text-label font-medium text-fg shadow-xs hover:border-line-strong"
    >
      {children}
    </a>
  );
}

function Reminder({
  step,
  onDismiss,
}: {
  readonly step: WizardStep;
  readonly onDismiss: () => void;
}): ReactElement | null {
  const done = useDone(step);
  const { found } = usePiSetup();
  const brings = step.id === "profile" ? found : null;

  if (done !== false) {
    return null;
  }

  return (
    <Row
      title={brings ? "Bring your Pi setup" : step.step.heading}
      description={
        brings
          ? `Found in ~/.pi/agent: ${holds(brings)}. Logins stay behind.`
          : step.step.summary
      }
    >
      <span className="flex items-center gap-1.5">
        <SetUpLink step={step.id}>
          {brings ? "Review" : (step.step.action ?? "Set up")}
        </SetUpLink>
        {step.step.optional === true && !blocks(step) && (
          <Button
            variant="ghost"
            iconOnly
            aria-label={`Dismiss ${step.step.heading}`}
            onClick={onDismiss}
          >
            <Icon name="x" />
          </Button>
        )}
      </span>
    </Row>
  );
}
