import type { SignInStatus } from "@pipoca/protocol";
import {
  Button,
  cn,
  ErrorText,
  Field,
  raisedCardClass,
  TextInput,
} from "@pipoca/ui";
import type { ReactElement, SubmitEvent } from "react";
import { inDesktopApp } from "../desktop-app";
import { request } from "../data/client";
import { useAction } from "../data/hooks";
import { keepOpenedLink } from "./opened-link";
import { Welcome, SetupAccount } from "./setup-account";

// The first user comes from the one-time link in the server's log (ADR 0034).
export function SignInPage({
  status: { setup, logins, passwordLogin, solo },
  setupToken: linkToken,
}: {
  readonly status: SignInStatus;
  readonly setupToken: string | undefined;
}): ReactElement {
  const setupToken = setup ? linkToken : undefined;

  const signIn = useAction(async (form: FormData) => {
    const text = (name: string): string => {
      const value = form.get(name);

      return typeof value === "string" ? value : "";
    };

    const credentials = { name: text("name"), password: text("password") };

    await (setupToken === undefined
      ? request("auth.session.create", { body: credentials })
      : request("auth.setup", {
          body: {
            ...credentials,
            displayName: text("displayName"),
            token: setupToken,
          },
        }));

    if (linkToken === undefined) {
      location.reload();
    } else {
      location.replace("/");
    }
  });

  const error = signIn.error;

  if (solo) {
    return (
      <Welcome
        title="Sign in from your machine"
        description="Run pipoca link --open where the server runs. It opens Pipoca here, signed in."
      />
    );
  }

  if (setup && setupToken === undefined) {
    return (
      <Welcome
        title="No users yet"
        description="Open the setup link from the server's log to create the first user."
      />
    );
  }

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void signIn.run(new FormData(event.currentTarget));
  };

  if (setupToken !== undefined) {
    return <SetupAccount onSubmit={submit} error={error} />;
  }

  return (
    <Welcome title="Sign in">
      {/* Some identity providers refuse to sign in inside an app's window. */}
      {inDesktopApp && (
        <div className="mb-4 flex flex-col gap-2">
          <Button
            variant="primary"
            onClick={() => {
              location.assign(
                `pipoca://sign-in?server=${encodeURIComponent(location.origin)}`,
              );
            }}
          >
            Sign in with your browser
          </Button>
        </div>
      )}
      {!inDesktopApp && logins.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {logins.map(({ label, path }) => (
            <Button
              key={path}
              variant="primary"
              onClick={() => {
                if (linkToken === undefined) {
                  keepOpenedLink();
                }

                location.assign(path);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {passwordLogin && (
        <form
          onSubmit={submit}
          className={cn(raisedCardClass, "flex flex-col gap-4 p-6")}
        >
          <Field label="Username">
            <TextInput name="name" required autoComplete="username" />
          </Field>
          <Field label="Password">
            <TextInput
              name="password"
              type="password"
              required
              autoComplete="current-password"
            />
          </Field>
          <ErrorText size="caption">{error}</ErrorText>
          <Button variant="primary" type="submit" className="h-10 w-full">
            Sign in
          </Button>
        </form>
      )}
    </Welcome>
  );
}
