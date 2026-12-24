import type { Scoped } from "@pipoca/plugins/web";

// Whether a page or setup step shows here, by what its own definition says.
export const showsFor =
  (team: boolean) =>
  ({ only }: Scoped): boolean =>
    only === undefined || only === (team ? "team" : "solo");
