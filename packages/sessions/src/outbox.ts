import type {
  Actor,
  Clock,
  Command,
  ImageAttachment,
  Log,
  ToolResult,
} from "@pipoca/protocol";

export type Outgoing =
  | {
      readonly kind: "context";
      readonly text: string;
      // Pi reads it without the chat showing it, such as the team's talk.
      readonly hidden?: boolean;
    }
  | {
      readonly kind: "message";
      readonly text: string;
      readonly images?: readonly ImageAttachment[];
      readonly delivery?: Extract<Command, { type: "message" }>["delivery"];
      // It was already told to the team and remembered when it was sent, so
      // it goes to the host as it is.
      readonly told?: boolean;
    }
  | {
      readonly kind: "notice";
      readonly text: string;
      readonly notice: {
        readonly kind: string;
        readonly data?: unknown;
        readonly about?: string;
      };
      readonly turn: boolean;
    }
  | {
      readonly kind: "tool_result";
      readonly generation: number;
      readonly call: string;
      readonly result: ToolResult;
    };

// plugin is null for what the kernel sends.
export type Unsent = Outgoing & {
  readonly sessionId: string;
  readonly plugin: string | null;
  readonly actor: Actor;
  readonly dedupe: string | null;
  readonly createdAt: number;
};

// One message for its Session's host, kept until the host acknowledges its
// seq, which grows in send order.
export type Queued = Unsent & {
  readonly seq: number;
  // A host's stream took it before, so it goes again as it is.
  readonly sent: boolean;
};

export interface OutboxStore {
  // False when a message with the same dedupe key waits, or a host took one
  // after keysSince.
  readonly add: (message: Unsent, keysSince: number) => boolean;
  readonly after: (sessionId: string, seq: number) => Queued | undefined;
  readonly sent: (seq: number, at: number) => void;
  readonly remove: (seq: number) => void;
  // The Session took it without its host, at `at`.
  readonly kept: (seq: number, at: number) => void;
  // The host took everything up to seq, at `at`.
  readonly acked: (sessionId: string, seq: number, at: number) => void;
  readonly removeAll: (sessionId: string) => readonly Queued[];
  // What waits for the Session's host, in send order.
  readonly unsent: (sessionId: string) => readonly Queued[];
  // Removes the first message a person sent with this text that no host
  // took yet.
  readonly takeBack: (sessionId: string, text: string) => Queued | undefined;
  readonly sessions: () => readonly string[];
}

export type Delivery =
  "sent" | "kept" | "waits" | "not_found" | "archived" | "stale_generation";

// How long the dedupe key of a message a host took still holds.
const keepKeysMs = 24 * 60 * 60 * 1000;

export class Outbox {
  readonly #store: OutboxStore;
  readonly #deliver: (message: Queued) => Delivery;
  readonly #clock: Clock;
  readonly #log: Log;
  readonly #flushing = new Set<string>();
  // The last seq written to each Session's current stream.
  readonly #written = new Map<string, number>();

  constructor(
    store: OutboxStore,
    deliver: (message: Queued) => Delivery,
    clock: Clock,
    log: Log,
  ) {
    this.#store = store;
    this.#deliver = deliver;
    this.#clock = clock;
    this.#log = log;
  }

  enqueue(
    sessionId: string,
    message: Outgoing & {
      readonly plugin?: string;
      readonly actor: Actor;
      readonly dedupe?: string;
    },
  ): void {
    const { plugin, dedupe, ...outgoing } = message;
    const now = this.#clock.now();

    const added = this.#store.add(
      {
        ...outgoing,
        sessionId,
        plugin: plugin ?? null,
        dedupe: dedupe ?? null,
        createdAt: now,
      },
      now - keepKeysMs,
    );

    if (added) {
      this.flush(sessionId);
    }
  }

  // In send order, until the first one the Session can't take yet.
  flush(sessionId: string): void {
    if (this.#flushing.has(sessionId)) {
      return;
    }

    this.#flushing.add(sessionId);

    const next = (): Queued | undefined =>
      this.#store.after(sessionId, this.#written.get(sessionId) ?? 0);

    try {
      for (let message = next(); message !== undefined; message = next()) {
        const delivery = this.#deliver(message);

        if (delivery === "waits") {
          return;
        }

        if (delivery === "sent") {
          this.#written.set(sessionId, message.seq);

          if (!message.sent) {
            this.#store.sent(message.seq, this.#clock.now());
          }

          continue;
        }

        if (delivery === "kept") {
          this.#store.kept(message.seq, this.#clock.now());

          continue;
        }

        this.#store.remove(message.seq);
        this.#dropped(message, delivery);
      }
    } finally {
      this.#flushing.delete(sessionId);
    }
  }

  // A new stream gets again what its host hasn't acknowledged.
  attached(sessionId: string, acked: number | undefined): void {
    if (acked !== undefined) {
      this.ack(sessionId, acked);
    }

    this.#written.delete(sessionId);
    this.flush(sessionId);
  }

  ack(sessionId: string, seq: number): void {
    this.#store.acked(sessionId, seq, this.#clock.now());
  }

  flushAll(): void {
    for (const sessionId of this.#store.sessions()) {
      this.flush(sessionId);
    }
  }

  // What no host took yet goes to another Session, after what waits there.
  // An answer to a tool call is only for the Session that made it.
  handOver(from: string, to: string): void {
    for (const { seq, sent: _, ...message } of this.#store.unsent(from)) {
      if (message.kind === "tool_result") {
        continue;
      }

      this.#store.remove(seq);

      this.#store.add(
        { ...message, sessionId: to },
        this.#clock.now() - keepKeysMs,
      );
    }

    this.flush(to);
  }

  drop(
    sessionId: string,
    reason: Exclude<Delivery, "sent" | "kept" | "waits">,
  ): void {
    this.#written.delete(sessionId);

    for (const message of this.#store.removeAll(sessionId)) {
      this.#dropped(message, reason);
    }
  }

  // One a host took before is no loss.
  #dropped(message: Queued, reason: string): void {
    if (message.sent) {
      return;
    }

    this.#log("message to a Session dropped", {
      sessionId: message.sessionId,
      plugin: message.plugin,
      kind: message.kind,
      ...(message.kind === "tool_result" && {
        generation: message.generation,
        callId: message.call,
      }),
      reason,
    });
  }
}
