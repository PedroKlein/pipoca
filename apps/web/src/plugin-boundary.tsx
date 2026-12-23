import { PluginScope } from "@pipoca/plugins/web/host";
import { Button, ErrorText, Notice } from "@pipoca/ui";
import { Component, type ReactNode } from "react";
import { errorText } from "@pipoca/protocol";
import { pluginTitle } from "./plugins";

interface Props {
  readonly name: string;
  // Within a line, such as a link or a count, where a panel has no room.
  readonly inline?: boolean;
  readonly children: ReactNode;
}

type State =
  | { readonly failed: false }
  | { readonly failed: true; readonly error: unknown };

// A plugin that throws while rendering shows its error in place instead of
// unmounting the whole app. React only offers this as a class component.
export class PluginBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, error };
  }

  override render(): ReactNode {
    if (!this.state.failed) {
      return (
        <PluginScope plugin={this.props.name}>
          {this.props.children}
        </PluginScope>
      );
    }

    const reason = errorText(this.state.error);
    const title = `${pluginTitle(this.props.name)} couldn't load`;

    const retry = (
      <Button
        size={this.props.inline === true ? "xs" : "md"}
        onClick={() => {
          this.setState({ failed: false });
        }}
      >
        Try again
      </Button>
    );

    return this.props.inline === true ? (
      <ErrorText inline className="inline-flex flex-wrap items-center gap-2">
        {title}: {reason}
        {retry}
      </ErrorText>
    ) : (
      <Notice tone="failed" title={title} action={retry} className="m-2">
        {reason}
      </Notice>
    );
  }
}
