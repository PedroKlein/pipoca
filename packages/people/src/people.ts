import type {
  Account,
  AccountChange,
  Invite,
  ModelChoices,
  Person,
  SetupState,
} from "@pipoca/protocol";
import { type Clock, systemClock } from "@pipoca/protocol";
import { secretToken, tokenHash } from "./tokens";

const recentModels = 5;

export interface User {
  readonly id: string;
  readonly name: string;
  // Installs, updates and turns on plugins, and changes their settings.
  readonly admin: boolean;
  // An admin turned their access off: they can't sign in, and their own work
  // stands still, but it and their name stay.
  readonly accessOff?: true;
  // Where they're told of what asks for them, if they gave one.
  readonly email?: string;
  // How people @-mention them instead of their sign-in name, if they chose one.
  readonly username?: string;
  // The name people see, such as "Pedro Klein", when it isn't the username.
  readonly displayName?: string;
}

export interface StoredUser extends User {
  // Empty for a user who signs in only through a plugin, such as OIDC.
  readonly passwordHash: string;
  readonly createdAt: string;
}

// A token an MCP client such as Claude Code uses to act as its user
// (ADR 0035). Only its hash is kept.
export interface AccessToken {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly createdAt: string;
}

export interface PeopleStore {
  readonly userCount: () => number;
  readonly userByName: (name: string) => StoredUser | undefined;
  readonly userById: (id: string) => User | undefined;
  readonly users: () => readonly User[];
  readonly account: (id: string) => Account | undefined;
  readonly setDisplayName: (id: string, name: string | null) => void;
  readonly setEmail: (id: string, email: string | null) => void;
  readonly setUsername: (id: string, username: string | null) => void;
  readonly setDefaultEnvironment: (
    id: string,
    environment: string | null,
  ) => void;
  readonly insertUser: (user: StoredUser) => void;
  readonly setAdmin: (id: string, admin: boolean) => void;
  readonly setAccess: (id: string, on: boolean) => void;
  readonly people: () => readonly Person[];
  readonly setLastActive: (id: string, at: string) => void;
  readonly insertBrowserSession: (
    tokenHash: string,
    userId: string,
    expiresAt: string,
  ) => void;
  // Expired browser sessions are left out.
  readonly browserSessionUser: (
    tokenHash: string,
    now: string,
  ) => User | undefined;
  readonly deleteBrowserSession: (tokenHash: string) => void;
  // Every browser session and access token of the user.
  readonly deleteSignIns: (userId: string) => void;
  readonly insertInvite: (invite: Invite, tokenHash: string) => void;
  // Unexpired invites that can still be used.
  readonly invites: (now: string) => readonly Invite[];
  readonly inviteByToken: (
    tokenHash: string,
    now: string,
  ) => Invite | undefined;
  readonly inviteByEmail: (email: string, now: string) => Invite | undefined;
  // Whether there was an invite with the id.
  readonly deleteInvite: (id: string) => boolean;
  // False when an email's invite was already used, so only one join wins.
  readonly useInvite: (id: string) => boolean;
  readonly insertAccessToken: (token: AccessToken, tokenHash: string) => void;
  readonly accessTokens: (userId: string) => readonly AccessToken[];
  readonly accessTokenUser: (tokenHash: string) => User | undefined;
  // Whether the user had a token with the id.
  readonly deleteAccessToken: (id: string, userId: string) => boolean;
  // The plugin pages a user pinned in the sidebar, null until they pin or
  // unpin one (ADR 0040).
  readonly pinnedPages: (userId: string) => readonly string[] | null;
  readonly setPinnedPages: (
    userId: string,
    pages: readonly string[] | null,
  ) => void;
  readonly modelChoices: (userId: string) => ModelChoices;
  readonly setModelChoices: (userId: string, choices: ModelChoices) => void;
  readonly setup: (userId: string) => PersonalSetup;
  readonly setSetup: (userId: string, state: PersonalSetup) => void;
  readonly serverSetupFinished: () => boolean;
  readonly finishServerSetup: (userId: string) => void;
}

type PersonalSetup = Omit<SetupState, "serverPending">;

// Something a person holds open, such as an event stream or a terminal.
interface Connection {
  readonly allowed: () => boolean;
  readonly end: () => void;
}

export class InvalidCredentials extends Error {}

export const maxNameLength = 64;

// How stale a person's last use of the web app may get before it is
// written again.
const lastActiveStepMs = 60_000;

// Someone who used the web app this recently is here now.
const hereMs = 5 * 60_000;

// The people of a server: their roles, invites, access tokens and what each
// keeps for themselves.
export class People {
  readonly #store: PeopleStore;
  readonly #clock: Clock;
  readonly #lastActive = new Map<string, number>();
  readonly #seen = new Map<string, number>();
  readonly #connections = new Map<string, Set<Connection>>();
  // The one user of a solo install (ADR 0053).
  readonly #soloUser: User | undefined;

  constructor(
    store: PeopleStore,
    options: { readonly clock?: Clock; readonly solo?: string } = {},
  ) {
    this.#store = store;
    this.#clock = options.clock ?? systemClock;

    if (options.solo !== undefined) {
      this.#soloUser =
        store.users()[0] ?? this.createUser(options.solo, true) ?? undefined;
    }
  }

  get soloUser(): User | undefined {
    return this.#soloUser;
  }

  get count(): number {
    return this.#store.userCount();
  }

  userById(id: string): User | undefined {
    return this.#store.userById(id);
  }

  users(): readonly User[] {
    return this.#store.users();
  }

  account(id: string): Account | undefined {
    return this.#store.account(id);
  }

  // The caller checks that a default Environment is the person's own.
  changeAccount(id: string, change: AccountChange): Account | undefined {
    const email =
      change.email === undefined ? undefined : this.#ownEmail(id, change.email);

    const username =
      change.username === undefined
        ? undefined
        : this.#ownUsername(id, change.username);

    if (change.displayName !== undefined) {
      this.#store.setDisplayName(
        id,
        checkedDisplayName(change.displayName) ?? null,
      );
    }

    if (email !== undefined) {
      this.#store.setEmail(id, email);
    }

    if (username !== undefined) {
      this.#store.setUsername(id, username);
    }

    if (change.defaultEnvironment !== undefined) {
      this.#store.setDefaultEnvironment(id, change.defaultEnvironment);
    }

    return this.#store.account(id);
  }

  people(): readonly Person[] {
    return this.#store.people();
  }

  // Mail and chat apps reach a person by it, so no two people share one.
  #ownEmail(id: string, email: string): string | null {
    const checked = checkedEmail(email);

    if (
      checked !== undefined &&
      this.#store
        .users()
        .some(
          (each) =>
            each.id !== id &&
            each.email?.toLowerCase() === checked.toLowerCase(),
        )
    ) {
      throw new InvalidCredentials(`${checked} is someone else's email`);
    }

    return checked ?? null;
  }

  // An @ names one person, so a username is no one else's username or
  // sign-in name, and never Pi's.
  #ownUsername(id: string, username: string): string | null {
    const checked = checkedUsername(username);

    if (checked === undefined) {
      return null;
    }

    if (reservedUsernames.has(checked)) {
      throw new InvalidCredentials(`@${checked} is taken`);
    }

    if (
      this.#store
        .users()
        .some(
          (each) =>
            each.id !== id &&
            (each.username === checked || each.name.toLowerCase() === checked),
        )
    ) {
      throw new InvalidCredentials(`@${checked} is someone else's`);
    }

    return checked;
  }

  active(userId: string): void {
    const now = this.#clock.now();

    this.#seen.set(userId, now);
    if (now - (this.#lastActive.get(userId) ?? 0) < lastActiveStepMs) {
      return;
    }

    this.#lastActive.set(userId, now);
    this.#store.setLastActive(userId, new Date(now).toISOString());
  }

  // Who used the web app in the last few minutes.
  here(): ReadonlySet<string> {
    const now = this.#clock.now();

    return new Set(
      [...this.#seen].flatMap(([id, at]) => (now - at < hereMs ? [id] : [])),
    );
  }

  // A user without a password, or undefined when the name is taken.
  createUser(name: string, admin: boolean): User | undefined {
    if (this.#soloUser !== undefined) {
      throw new InvalidCredentials("a solo install has only its own user");
    }

    const trimmed = checkedName(name);

    if (
      this.#store.userByName(trimmed) !== undefined ||
      this.#store
        .users()
        .some(({ username }) => username === trimmed.toLowerCase())
    ) {
      return undefined;
    }

    const user = { id: Bun.randomUUIDv7(), name: trimmed, admin };

    this.#store.insertUser({
      ...user,
      passwordHash: "",
      createdAt: this.#iso(),
    });

    return user;
  }

  // The server always keeps an admin.
  changeRole(id: string, admin: boolean): Person | "not_found" | "last_admin" {
    if (!this.#store.people().some((person) => person.id === id)) {
      return "not_found";
    }

    if (!admin && !this.#hasOtherAdmin(id)) {
      return "last_admin";
    }

    this.#store.setAdmin(id, admin);

    return (
      this.#store.people().find((person) => person.id === id) ?? "not_found"
    );
  }

  hasAccess(id: string): boolean {
    const user = this.#store.userById(id);

    return user !== undefined && user.accessOff !== true;
  }

  // Turning it off ends what they are signed in with, for good, and closes
  // the pages they have open.
  changeAccess(id: string, on: boolean): Person | "not_found" {
    this.#store.setAccess(id, on);

    if (!on) {
      this.endSignIns(id);
    }

    return (
      this.#store.people().find((person) => person.id === id) ?? "not_found"
    );
  }

  // For a sign-in plugin whose provider no longer lets the person in. The
  // last admin stays, so a mistake in the provider's rules can be undone.
  refuse(id: string): void {
    if (this.#hasOtherAdmin(id)) {
      this.#store.setAdmin(id, false);
      this.endSignIns(id);
    }
  }

  #hasOtherAdmin(id: string): boolean {
    return this.#store
      .people()
      .some(
        (person) =>
          person.admin && person.accessOff !== true && person.id !== id,
      );
  }

  // Ends every browser session and access token of theirs, and closes what
  // they have open.
  endSignIns(id: string): void {
    this.#store.deleteSignIns(id);
    this.#seen.delete(id);

    this.#connections.get(id)?.forEach(({ end }) => {
      end();
    });
  }

  // Closes what people have open and may no longer reach, once who may
  // changed.
  endDisallowed(): void {
    for (const open of this.#connections.values()) {
      for (const { allowed, end } of open) {
        if (!allowed()) {
          end();
        }
      }
    }
  }

  // Calls end once the person's sign-ins end or they are no longer allowed
  // while a connection of theirs is open. The returned function is for when
  // it closes before.
  connected(
    id: string,
    end: () => void,
    allowed: () => boolean = () => true,
  ): () => void {
    const connection = { allowed, end };
    const open = this.#connections.get(id) ?? new Set();
    this.#connections.set(id, open);
    open.add(connection);

    return () => {
      open.delete(connection);

      if (open.size === 0 && this.#connections.get(id) === open) {
        this.#connections.delete(id);
      }
    };
  }

  // One invite for each email, or a link anyone may join with when there
  // are none. Each token is only in the answer, and only its hash is kept.
  invite(
    createdBy: string,
    emails: readonly string[],
    admin: boolean,
    days: number,
  ): readonly (Invite & { readonly token: string })[] {
    const now = this.#clock.now();

    const unique = [
      ...new Set(emails.map((email) => email.trim().toLowerCase())),
    ];

    return (unique.length === 0 ? [null] : unique).map((email) => {
      const token = secretToken("", 24);

      const invite: Invite = {
        id: Bun.randomUUIDv7(),
        email,
        admin,
        createdBy,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + days * 86_400_000).toISOString(),
        uses: 0,
      };

      this.#store.insertInvite(invite, tokenHash(token));

      return { ...invite, token };
    });
  }

  invites(): readonly Invite[] {
    return this.#store.invites(this.#iso());
  }

  revokeInvite(id: string): boolean {
    return this.#store.deleteInvite(id);
  }

  // The invite that lets someone in: the one whose link they followed, or
  // else one for their email.
  inviteFor(
    token: string | undefined,
    email: string | undefined,
  ): Invite | undefined {
    const now = this.#iso();

    return (
      (token === undefined
        ? undefined
        : this.#store.inviteByToken(tokenHash(token), now)) ??
      (email === undefined
        ? undefined
        : this.#store.inviteByEmail(email.toLowerCase(), now))
    );
  }

  acceptInvite(id: string): boolean {
    return this.#store.useInvite(id);
  }

  // The secret is shown once, when the token is made.
  newAccessToken(
    userId: string,
    name: string,
  ): { readonly token: AccessToken; readonly secret: string } {
    const secret = secretToken("pcm_");

    const token: AccessToken = {
      id: Bun.randomUUIDv7(),
      userId,
      name: checkedName(name),
      createdAt: this.#iso(),
    };

    this.#store.insertAccessToken(token, tokenHash(secret));

    return { token, secret };
  }

  accessTokens(userId: string): readonly AccessToken[] {
    return this.#store.accessTokens(userId);
  }

  revokeAccessToken(userId: string, id: string): boolean {
    return this.#store.deleteAccessToken(id, userId);
  }

  // The user whose access token the request carries.
  userOfAccessToken(request: Request): User | undefined {
    const token = /^bearer\s+(pcm_\S+)$/i.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];

    return token === undefined
      ? undefined
      : this.#store.accessTokenUser(tokenHash(token));
  }

  pinnedPages(userId: string): readonly string[] | null {
    return this.#store.pinnedPages(userId);
  }

  pinPages(userId: string, pages: readonly string[] | null): void {
    this.#store.setPinnedPages(userId, pages);
  }

  modelChoices(userId: string): ModelChoices {
    return this.#store.modelChoices(userId);
  }

  // Only the last few picks count as recent.
  chooseModels(userId: string, choices: ModelChoices): void {
    const unique = (models: readonly string[]): readonly string[] => [
      ...new Set(models),
    ];

    this.#store.setModelChoices(userId, {
      favorites: unique(choices.favorites),
      recent: unique(choices.recent).slice(0, recentModels),
      hidden: unique(choices.hidden),
    });
  }

  // An admin's setup starts with the server's until an admin finishes it
  // (ADR 0072).
  setup(userId: string): SetupState {
    return {
      ...this.#store.setup(userId),
      serverPending:
        this.#soloUser === undefined &&
        this.#store.userById(userId)?.admin === true &&
        !this.#store.serverSetupFinished(),
    };
  }

  get serverSetupFinished(): boolean {
    return this.#store.serverSetupFinished();
  }

  finishServerSetup(userId: string): void {
    this.#store.finishServerSetup(userId);
  }

  finishSetup(userId: string): void {
    this.#store.setSetup(userId, {
      ...this.#store.setup(userId),
      finished: true,
    });
  }

  dismissSetupStep(userId: string, step: string): void {
    const state = this.#store.setup(userId);

    if (!state.dismissed.includes(step)) {
      this.#store.setSetup(userId, {
        ...state,
        dismissed: [...state.dismissed, step],
      });
    }
  }

  #iso(): string {
    return new Date(this.#clock.now()).toISOString();
  }
}

// Undefined for a name that is only spaces.
export function checkedDisplayName(name: string): string | undefined {
  const trimmed = name.trim();

  if (trimmed.length > maxNameLength) {
    throw new InvalidCredentials(
      `display name must be at most ${String(maxNameLength)} characters`,
    );
  }

  return trimmed === "" ? undefined : trimmed;
}

const reservedUsernames = new Set(["pipoca", "pi", "team", "everyone"]);

function checkedUsername(username: string): string | undefined {
  const trimmed = username.trim().toLowerCase();

  if (trimmed !== "" && !/^[a-z0-9][a-z0-9._-]{0,30}[a-z0-9]$/.test(trimmed)) {
    throw new InvalidCredentials(
      "A username has 2 to 32 letters, digits, dots, dashes or underscores, and starts and ends with a letter or digit",
    );
  }

  return trimmed === "" ? undefined : trimmed;
}

function checkedEmail(email: string): string | undefined {
  const trimmed = email.trim();

  if (trimmed !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new InvalidCredentials(`${trimmed} isn't an email address`);
  }

  return trimmed === "" ? undefined : trimmed;
}

export function checkedName(name: string): string {
  const trimmed = name.trim();

  if (trimmed === "" || trimmed.length > maxNameLength) {
    throw new InvalidCredentials(
      `name must be 1 to ${String(maxNameLength)} characters`,
    );
  }

  return trimmed;
}
