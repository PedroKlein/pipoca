import {
  type ServerContext,
  BadRequest,
  Forbidden,
  NotFound,
  type SessionCaller,
  StringEnum,
  Type,
} from "@pipoca/plugins";
import type { artifacts } from "../plugin";
import {
  boardHeight,
  boardWidth,
  type Canvas,
  type CanvasBoard,
  canvasOf,
  type CanvasView,
  peopleColors,
  type Sticky,
} from "./canvas";
import type { Records, Row, StickyRow, VersionRow } from "./records";

interface CanvasRoutes {
  readonly canvasFor: (
    artifact: Row,
    found: VersionRow,
  ) => Promise<{
    canvas: Canvas | null;
    error: string | null;
  }>;
  readonly onFile: (
    artifact: Row,
    found: VersionRow,
    file: string | undefined,
    hint?: string,
  ) => Promise<void>;
  readonly stickiesOf: (artifact: Row, reader: string | null) => Sticky[];
}

type Context = ServerContext<typeof artifacts>;

// Canvases and the stickies people put on their boards.
export function canvasRoutes(
  { clock, routes, store }: Context,
  records: Records,
): CanvasRoutes {
  const {
    piWrites,
    sessionArtifact,
    filesOf,
    steers,
    theirs,
    versionOf,
    content,
    personName,
    commenter,
  } = records;

  const canvasFor = async (
    artifact: Row,
    found: VersionRow,
  ): Promise<{ canvas: Canvas | null; error: string | null }> => {
    const files = filesOf(artifact.id, found.number);
    const index = files.find(({ path }) => path === "canvas.json");

    if (index === undefined) {
      throw new NotFound(`version ${String(found.number)} isn't a canvas`);
    }

    const read = canvasOf(
      new TextDecoder().decode(
        await content({ number: found.number, hash: index.hash }),
      ),
      files.map(({ path }) => path),
    );

    return "error" in read
      ? { canvas: null, error: read.error }
      : { canvas: read.canvas, error: null };
  };

  // What a comment can be on: a board of a canvas, or any file of a
  // folder.
  const onFile = async (
    artifact: Row,
    found: VersionRow,
    file: string | undefined,
    hint = "",
  ): Promise<void> => {
    if (file === undefined) {
      return;
    }

    const files = filesOf(artifact.id, found.number);

    const allowed = files.some(({ path }) => path === "canvas.json")
      ? ((await canvasFor(artifact, found)).canvas?.boards ?? []).map(
          (each) => each.file,
        )
      : files.map(({ path }) => path);

    if (!allowed.includes(file)) {
      throw new BadRequest(
        `Version ${String(found.number)} has no ${file}${hint}.`,
      );
    }
  };

  const stickiesOf = (artifact: Row, reader: string | null): Sticky[] => {
    const steering = reader !== null && steers(artifact, reader);

    return store
      .all<StickyRow>(
        "select * from artifacts_stickies where artifact_id = ? order by created_at, id",
        artifact.id,
      )
      .map((each) => ({
        id: each.id,
        x: each.x,
        y: each.y,
        text: each.text,
        page: each.page,
        color: each.color,
        author: personName(each.author_user_id, reader),
        yours: each.author_user_id !== null && each.author_user_id === reader,
        deletable: steering || each.author_user_id === reader,
        createdAt: each.created_at,
      }));
  };

  // A canvas's boards, pages and Pi's notes from its canvas.json, the
  // stickies people put on it, and the boards that changed since another
  // version, the one before unless against says.
  routes.get(
    "artifacts/:id/canvas",
    {
      auth: "person",
      query: Type.Object({
        v: Type.Optional(Type.Integer({ minimum: 1 })),
        against: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
    },
    async ({ caller, params, query }): Promise<CanvasView> => {
      const artifact = theirs(params.id, caller);
      const found = versionOf(artifact, query.v);
      const read = await canvasFor(artifact, found);

      const against =
        query.against ?? (found.number > 1 ? found.number - 1 : undefined);

      const older =
        against === undefined ? undefined : versionOf(artifact, against);

      const was =
        older === undefined
          ? undefined
          : await canvasFor(artifact, older).catch(() => undefined);

      const before = new Map(
        (older === undefined ? [] : filesOf(artifact.id, older.number)).map(
          (each) => [each.path, each.hash],
        ),
      );

      const hashes = new Map(
        filesOf(artifact.id, found.number).map((each) => [
          each.path,
          each.hash,
        ]),
      );

      const boards = (read.canvas?.boards ?? []).map(({ file }) => file);

      // An older canvas.json that can't be read leaves its HTML files as
      // its boards.
      const wasBoards: readonly CanvasBoard[] =
        was?.canvas?.boards ??
        [...before.keys()]
          .filter((path) => /\.html?$/i.test(path))
          .map((file) => ({
            file,
            x: 0,
            y: 0,
            w: boardWidth,
            h: boardHeight,
            title: file,
            page: "",
          }));

      const boardsBefore = new Set(wasBoards.map(({ file }) => file));
      const drawn = new Set([...boards, ...boardsBefore, "canvas.json"]);

      return {
        ...read,
        stickies: stickiesOf(artifact, caller.person.id),
        changed: boards.filter(
          (file) =>
            boardsBefore.has(file) && before.get(file) !== hashes.get(file),
        ),
        added:
          older === undefined
            ? []
            : boards.filter((file) => !boardsBefore.has(file)),
        removed:
          older === undefined
            ? []
            : wasBoards.filter(({ file }) => !boards.includes(file)),
        shared:
          older === undefined
            ? []
            : [...new Set([...before.keys(), ...hashes.keys()])]
                .filter(
                  (path) =>
                    !drawn.has(path) && before.get(path) !== hashes.get(path),
                )
                .sort(),
        against: against ?? null,
      };
    },
  );

  const sticky = Type.Object({
    page: Type.String({ minLength: 1, maxLength: 200 }),
    x: Type.Number({ minimum: -1e7, maximum: 1e7 }),
    y: Type.Number({ minimum: -1e7, maximum: 1e7 }),
    text: Type.String({ minLength: 1, maxLength: 2000 }),
    color: Type.Optional(StringEnum(peopleColors)),
  });

  routes.post(
    "artifacts/:id/stickies",
    { auth: "person", body: sticky, changes: ["artifacts"] },
    async ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);
      const { canvas } = await canvasFor(artifact, versionOf(artifact));

      if (canvas?.pages.some(({ id }) => id === body.page) !== true) {
        throw new BadRequest(`This canvas has no page ${body.page}.`);
      }

      const id = Bun.randomUUIDv7();
      const now = clock.now();

      store.run(
        "insert into artifacts_stickies (id, artifact_id, author_user_id, page, x, y, text, color, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        artifact.id,
        caller.person.id,
        body.page,
        body.x,
        body.y,
        body.text,
        body.color ?? "yellow",
        now,
        now,
      );

      return { id };
    },
  );

  const stickyOn = (artifact: Row, id: string): StickyRow => {
    const found = store.get<StickyRow>(
      "select * from artifacts_stickies where id = ? and artifact_id = ?",
      id,
      artifact.id,
    );

    if (found === undefined) {
      throw new NotFound(`no sticky ${id}`);
    }

    return found;
  };

  const stickyChange = Type.Partial(Type.Omit(sticky, ["page"]));

  const changeSticky = (
    found: StickyRow,
    body: {
      readonly x?: number;
      readonly y?: number;
      readonly text?: string;
      readonly color?: StickyRow["color"];
    },
  ): void => {
    store.run(
      "update artifacts_stickies set x = ?, y = ?, text = ?, color = ?, updated_at = ? where id = ?",
      body.x ?? found.x,
      body.y ?? found.y,
      body.text ?? found.text,
      body.color ?? found.color,
      clock.now(),
      found.id,
    );
  };

  routes.put(
    "artifacts/:id/stickies/:sticky",
    { auth: "person", body: stickyChange, changes: ["artifacts"] },
    ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);
      const found = stickyOn(artifact, params.sticky);

      if (found.author_user_id !== caller.person.id) {
        throw new Forbidden("Only its author changes a sticky.");
      }

      changeSticky(found, body);

      return { id: found.id };
    },
  );

  routes.delete(
    "artifacts/:id/stickies/:sticky",
    { auth: "person", changes: ["artifacts"] },
    ({ caller, params }) => {
      const artifact = commenter(params.id, caller);
      const found = stickyOn(artifact, params.sticky);

      if (
        found.author_user_id !== caller.person.id &&
        !steers(artifact, caller.person.id)
      ) {
        throw new Forbidden(
          "Only its author and people who can act in its Session take a sticky off.",
        );
      }

      store.run("delete from artifacts_stickies where id = ?", found.id);

      return { deleted: found.id };
    },
  );

  const piSticky = (
    caller: SessionCaller,
    id: string,
    stickyId: string,
    removing: boolean,
  ): StickyRow => {
    const artifact = sessionArtifact(caller, id);

    piWrites(caller, artifact);

    const found = stickyOn(artifact, stickyId);
    const { startedBy } = caller.session;

    if (
      artifact.session_id !== caller.session.id &&
      found.author_user_id !== startedBy &&
      !(removing && startedBy !== null && steers(artifact, startedBy))
    ) {
      throw new Forbidden(
        "Only the artifact's own Session moves or removes someone else's sticky.",
      );
    }

    return found;
  };

  routes.put(
    "session/artifacts/:id/stickies/:sticky",
    {
      auth: "session",
      body: Type.Partial(Type.Pick(sticky, ["x", "y"])),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const found = piSticky(caller, params.id, params.sticky, false);

      changeSticky(found, {
        ...(body.x !== undefined && { x: body.x }),
        ...(body.y !== undefined && { y: body.y }),
      });

      return { id: found.id };
    },
  );

  routes.delete(
    "session/artifacts/:id/stickies/:sticky",
    { auth: "session", changes: ["artifacts"] },
    ({ caller, params }) => {
      const found = piSticky(caller, params.id, params.sticky, true);

      store.run("delete from artifacts_stickies where id = ?", found.id);

      return { deleted: found.id };
    },
  );

  return { canvasFor, onFile, stickiesOf };
}
