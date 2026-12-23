import { sseResponse } from "@pipoca/protocol";

// Tells open pages that something of a kind changed, never what, so each
// fetches it as usual (ADR 0038).
export interface Changes {
  readonly publish: (topic: string) => void;
  // connected is told how to end the stream, and answers what to call when
  // it closes before.
  readonly stream: (connected: (end: () => void) => () => void) => Response;
}

export function changeFeed(): Changes {
  const listeners = new Set<(topic: string) => void>();

  return {
    publish: (topic) => {
      for (const listener of listeners) {
        listener(topic);
      }
    },
    stream: (connected) =>
      sseResponse((send, end) => {
        const closed = connected(end);

        const listener = (topic: string): void => {
          send({ topic });
        };

        listeners.add(listener);

        return () => {
          listeners.delete(listener);
          closed();
        };
      }),
  };
}
