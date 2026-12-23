import { Config, definePlugin } from "@pipoca/plugins";

export const kubernetes = definePlugin({
  id: "kubernetes",
  title: "Kubernetes",
  description:
    "Starts runner pods for an Environment when the server runs in a cluster.",
  // A pod patch can mount the namespace's Secrets (ADR 0038).
  adminTemplateKey: true,
  config: Config.object({
    maxPodsPerPerson: Config.number({
      title: "Most runner pods per person",
      description:
        "The most runner pods one person's Environments run at once, on top of each template's own limit.",
      default: 10,
      min: 1,
      max: 1000,
    }),
  }),
  // The Environments this server started pods for, kept once they are
  // deleted until nothing of theirs is left in the cluster. Another server
  // in the namespace knows its own.
  schema: `
create table kubernetes_environments (
  id text primary key
) strict;
`,
});
