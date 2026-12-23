export interface ChangedFile {
  readonly status: string;
  readonly path: string;
  // How many lines a text file changes, when the patch leaves it out.
  readonly lines?: { readonly added: number; readonly removed: number };
}

export interface Changes {
  // files and stat are cut short on a large change set, and fileCount counts
  // every changed file. The patch leaves out its largest files over a cap.
  readonly files: readonly ChangedFile[];
  readonly fileCount: number;
  readonly stat: string;
  readonly patch: string;
}

// What one checkout of the workspace changed. name is the checkout's folder
// in a workspace of several repositories, and empty otherwise.
export interface CheckoutChanges extends Changes {
  readonly name: string;
  // Whether the checkout has its own session branch and a remote to push it
  // to, which /pr needs.
  readonly pushable: boolean;
}

// Where a checkout's pull request stands, published under "pull-requests".
export type PullRequest = { readonly name: string } & (
  | { readonly status: "working" }
  | { readonly status: "open"; readonly url: string }
  | {
      readonly status: "compose";
      readonly url: string;
      readonly reason: string | null;
    }
  | { readonly status: "pushed"; readonly branch: string }
  | { readonly status: "failed"; readonly error: string }
);
