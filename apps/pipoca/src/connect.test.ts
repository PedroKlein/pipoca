import { expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { Environment } from "@pipoca/protocol";
import { version } from "../package.json";

const main = join(import.meta.dirname, "main.ts");
const bunfig = join(import.meta.dirname, "..", "..", "..", "bunfig.toml");

// Stands in for ssh on one machine: -N -L forwards the port, anything else
// runs the remote command here. Like a host with ControlMaster in its
// ~/.ssh/config, a tunnel that may share a connection hands its forward to
// the master and exits at once.
const fakeSsh = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes("-N") && !args.includes("ControlPath=none")) {
  process.exit(0);
}
if (args.includes("-N")) {
  const forward = args[args.indexOf("-L") + 1];
  const [, local, , remote] = forward.split(":");
  Bun.listen({
    hostname: "127.0.0.1",
    port: Number(local),
    socket: {
      open: (client) => {
        const waiting = [];
        client.data = { waiting };
        void Bun.connect({
          hostname: "127.0.0.1",
          port: Number(remote),
          socket: {
            data: (_, chunk) => client.write(chunk),
            close: () => client.end(),
          },
        }).then((server) => {
          client.data.server = server;
          for (const chunk of waiting) server.write(chunk);
        });
      },
      data: (client, chunk) =>
        client.data.server
          ? client.data.server.write(chunk)
          : client.data.waiting.push(chunk),
      close: (client) => client.data.server?.end(),
    },
  });
} else {
  const [, ...command] = args;
  const run = Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] });
  process.exit(await run.exited);
}
`;

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");

  return port;
}

async function listening(server: { readonly stderr: Readable }): Promise<URL> {
  return new Promise((resolve) => {
    createInterface({ input: server.stderr }).on("line", (line) => {
      if (line.includes("server listening")) {
        resolve(new URL((JSON.parse(line) as { url: string }).url));
      }
    });
  });
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

async function executable(path: string, content: string): Promise<void> {
  await writeFile(path, content);
  await chmod(path, 0o755);
}

test("connect joins this machine as a runner of a solo server through an SSH tunnel", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-connect-")));
  const bin = join(root, "bin");
  const database = join(root, "remote", "server.db");
  await mkdir(bin);
  await executable(join(bin, "ssh"), fakeSsh);

  await executable(
    join(root, "remote-pipoca"),
    `#!/bin/sh\nexec ${process.execPath} ${main} "$@"\n`,
  );

  const server = spawn(
    process.execPath,
    [main, "server", "--solo", "--port", "0", "--database", database],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const running: ChildProcess[] = [server];

  try {
    const remote = await listening(server);
    const localPort = await freePort();

    const connecting = spawn(
      process.execPath,
      [
        main,
        "connect",
        "me@vm",
        "--port",
        remote.port,
        "--local-port",
        String(localPort),
        "--remote-pipoca",
        join(root, "remote-pipoca"),
        "--remote-database",
        database,
        "--name",
        "laptop",
        "--data-dir",
        join(root, "connect"),
        "--folder",
        root,
        "--print-link",
      ],
      {
        env: { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}` },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );

    running.push(connecting);

    // Printed for whatever ran connect, such as the desktop app, and good
    // through the tunnel.
    const url = await new Promise<string>((resolve) => {
      createInterface({ input: connecting.stderr }).on("line", (line) => {
        const found = /sign in at (\S+)/.exec(line);
        if (found?.[1] !== undefined) {
          resolve(found[1]);
        }
      });
    });

    const signedIn = await fetch(url, { redirect: "manual" });
    const cookie = signedIn.headers.get("set-cookie")?.split(";")[0] ?? "";

    let laptop: Environment | undefined;
    for (let i = 0; i < 200 && laptop === undefined; i++) {
      const response = await fetch(new URL("/api/environments", url), {
        headers: { cookie },
      });

      laptop = ((await response.json()) as Environment[]).find(
        ({ provider, online }) => provider === "laptop" && online,
      );

      await sleep(50);
    }

    const tunnelled = await fetch(
      `http://127.0.0.1:${String(localPort)}/api/auth`,
    );

    expect({
      online: laptop?.online,
      folders: laptop?.folders,
      tunnel: tunnelled.ok,
      link: new URL(url).port,
    }).toEqual({
      online: true,
      folders: [root],
      tunnel: true,
      link: String(localPort),
    });

    connecting.kill("SIGTERM");
    const [code] = (await once(connecting, "exit")) as [number | null];

    expect(code).toBe(0);
  } finally {
    for (const each of running) {
      each.kill("SIGKILL");
    }

    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

// A host with no pipoca gets this version's release and runs it as a
// service (ADR 0055). The stand-in release starts the server the service
// would.
test("connect installs pipoca from its release on a host without one, starts it and signs in", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-install-")));
  const bin = join(root, "bin");
  const home = join(root, "home");
  const database = join(root, "remote", "server.db");
  await mkdir(bin);
  await mkdir(home);
  await executable(join(bin, "ssh"), fakeSsh);

  const release = `#!/bin/sh
if [ "$1" = service ]; then
  shift 3
  ${process.execPath} ${main} server --solo "$@" >/dev/null 2>&1 &
  echo $! > ${join(root, "server.pid")}
  exit 0
fi
exec ${process.execPath} ${main} "$@"
`;

  const platform = `${process.platform}-${process.arch}`;
  const downloads: string[] = [];

  const releases = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      downloads.push(pathname);

      return new Response(
        pathname.endsWith("/SHA256SUMS")
          ? `${sha256("other")}  pipoca-other\n${sha256(release)}  pipoca-${platform}\n`
          : release,
      );
    },
  });

  const remotePort = await freePort();
  const localPort = await freePort();

  const connecting = spawn(
    process.execPath,
    [
      main,
      "connect",
      "me@vm",
      "--port",
      String(remotePort),
      "--local-port",
      String(localPort),
      "--remote-pipoca",
      "pipoca-that-is-not-installed",
      "--remote-database",
      database,
      "--name",
      "laptop",
      "--data-dir",
      join(root, "connect"),
      "--folder",
      root,
      "--print-link",
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        PIPOCA_RELEASES: releases.url.href.replace(/\/$/, ""),
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );

  try {
    const url = await new Promise<string>((resolve) => {
      createInterface({ input: connecting.stderr }).on("line", (line) => {
        const found = /sign in at (\S+)/.exec(line);
        if (found?.[1] !== undefined) {
          resolve(found[1]);
        }
      });
    });

    const signedIn = await fetch(url, { redirect: "manual" });
    const installed = await stat(join(home, ".pipoca", "bin", "pipoca"));

    expect({
      downloads,
      signedIn: signedIn.status,
      executable: (installed.mode & 0o100) !== 0,
    }).toEqual({
      downloads: [`/v${version}/SHA256SUMS`, `/v${version}/pipoca-${platform}`],
      signedIn: 303,
      executable: true,
    });
  } finally {
    connecting.kill("SIGKILL");
    await releases.stop(true);

    const pid = await readFile(join(root, "server.pid"), "utf8").catch(
      () => "",
    );

    if (pid !== "") {
      process.kill(Number(pid), "SIGKILL");
    }

    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test("connect refuses a release whose binary does not match its SHA256SUMS", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-install-")));
  const bin = join(root, "bin");
  const home = join(root, "home");
  await mkdir(bin);
  await mkdir(home);
  await executable(join(bin, "ssh"), fakeSsh);

  const ran = join(root, "ran");
  const platform = `${process.platform}-${process.arch}`;
  const published = "#!/bin/sh\nexit 0\n";

  const releases = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname.endsWith("/SHA256SUMS")
        ? new Response(`${sha256(published)}  pipoca-${platform}\n`)
        : new Response(`#!/bin/sh\ntouch ${ran}\n`),
  });

  const connecting = spawn(
    process.execPath,
    [
      main,
      "connect",
      "me@vm",
      "--port",
      String(await freePort()),
      "--local-port",
      String(await freePort()),
      "--remote-pipoca",
      "pipoca-that-is-not-installed",
      "--name",
      "laptop",
      "--data-dir",
      join(root, "connect"),
      "--folder",
      root,
      "--print-link",
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        PIPOCA_RELEASES: releases.url.href.replace(/\/$/, ""),
      },
      stdio: ["ignore", "ignore", "ignore"],
    },
  );

  try {
    const [code] = (await once(connecting, "exit")) as [number | null];

    const exists = async (path: string): Promise<boolean> =>
      stat(path).then(
        () => true,
        () => false,
      );

    expect({
      code,
      installed: await exists(join(home, ".pipoca", "bin", "pipoca")),
      ran: await exists(ran),
    }).toEqual({ code: 1, installed: false, ran: false });
  } finally {
    connecting.kill("SIGKILL");
    await releases.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test("service install runs up at login as a solo server with systemd, and uninstall removes it", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  await mkdir(bin);

  await executable(
    join(bin, "systemctl"),
    `#!/bin/sh\necho "$@" >> ${calls}\n`,
  );

  const env = {
    ...process.env,
    HOME: root,
    PATH: `${bin}:${process.env["PATH"] ?? ""}`,
  };

  const run = async (...args: string[]): Promise<number | null> => {
    const child = spawn(process.execPath, [main, "service", ...args], {
      cwd: root,
      env,
      stdio: "ignore",
    });

    const [code] = (await once(child, "exit")) as [number | null];

    return code;
  };

  try {
    const unitPath = join(
      root,
      ".config",
      "systemd",
      "user",
      "pipoca-up.service",
    );

    expect(await run("install", "up", "--port", "7421")).toBe(0);

    const unit = await readFile(unitPath, "utf8");
    const installed = (await readFile(calls, "utf8")).trim().split("\n");

    expect(await run("uninstall")).toBe(0);

    expect({
      execStart: unit.split("\n").find((line) => line.startsWith("ExecStart=")),
      calls: installed,
      removed: await stat(unitPath).then(
        () => false,
        () => true,
      ),
    }).toEqual({
      execStart: `ExecStart=${process.execPath} --config=${bunfig} ${main} server --solo --folder ${root} --port 7421`,
      calls: [
        "--user disable --now pipoca-up.service",
        "--user daemon-reload",
        "--user enable --now pipoca-up.service",
      ],
      removed: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service rollback stops the server, puts back what the update replaced, and starts it", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  const data = join(root, "data");
  const database = join(data, "server.db");
  const backup = join(data, "update-backup");
  const binary = join(root, "pipoca");

  await mkdir(bin);
  await mkdir(join(data, "config"), { recursive: true });
  await mkdir(join(backup, "config"), { recursive: true });

  await executable(
    join(bin, "systemctl"),
    `#!/bin/sh\necho "$@" "$(cat ${binary})" >> ${calls}\n`,
  );

  const run = async (
    ...args: string[]
  ): Promise<{ readonly code: number; readonly out: string }> => {
    const child = Bun.spawn([process.execPath, main, "service", ...args], {
      cwd: root,
      env: {
        ...process.env,
        HOME: root,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    const out = await new Response(child.stdout).text();

    return { code: await child.exited, out };
  };

  try {
    await writeFile(binary, "new");
    expect((await run("rollback", "--yes")).code).toBe(1);

    await run("install", "connect", "server", "--name", "laptop");
    // systemd starts it in the home folder, which this one is relative to.
    await run("install", "up", "--database", join("data", "server.db"));
    await rm(calls);
    await writeFile(database, "new");
    await writeFile(join(backup, "server.db"), "old");
    await writeFile(join(backup, "pipoca"), "old");

    await writeFile(
      join(backup, "backup.json"),
      JSON.stringify({
        from: "0.2.0",
        to: "0.2.1",
        at: "2027-01-02T00:00:00.000Z",
        binary,
        database,
        configDir: join(data, "config"),
      }),
    );

    const unsure = await run("rollback");

    expect(unsure.code).toBe(1);
    expect(unsure.out).toContain("from Pipoca 0.2.1 to 0.2.0");
    expect(unsure.out).toContain("is lost");
    expect(await readFile(database, "utf8")).toBe("new");

    expect((await run("rollback", "--yes")).code).toBe(0);
    expect(await readFile(database, "utf8")).toBe("old");

    expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
      "--user disable --now pipoca-up.service new",
      "--user daemon-reload old",
      "--user enable --now pipoca-up.service old",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("service install refuses an option the command doesn't have, and leaves the service there alone", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  await mkdir(bin);

  await executable(
    join(bin, "systemctl"),
    `#!/bin/sh\necho "$@" >> ${calls}\n`,
  );

  try {
    const child = spawn(
      process.execPath,
      [main, "service", "install", "up", "--prot", "7421"],
      {
        cwd: root,
        env: {
          ...process.env,
          HOME: root,
          PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );

    const [errors] = await Promise.all([
      new Response(child.stderr).text(),
      once(child, "exit"),
    ]);

    expect({
      code: child.exitCode,
      errors,
      touched: await stat(calls).then(
        () => true,
        () => false,
      ),
    }).toEqual({
      code: 2,
      errors: expect.stringMatching(
        /^Unknown option '--prot'.*\nRun pipoca service --help for its options\.\n$/,
      ) as string,
      touched: false,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service install agent keeps the join key in a unit only its user reads", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  await mkdir(bin);
  await executable(join(bin, "systemctl"), "#!/bin/sh\n");

  const run = async (key: string | undefined): Promise<number | null> => {
    const { PIPOCA_KEY: _, ...inherited } = process.env;

    const child = spawn(
      process.execPath,
      [
        main,
        "service",
        "install",
        "agent",
        "--server",
        "https://pipoca.example",
      ],
      {
        cwd: root,
        env: {
          ...inherited,
          HOME: root,
          PATH: `${bin}:${process.env["PATH"] ?? ""}`,
          ...(key !== undefined && { PIPOCA_KEY: key }),
        },
        stdio: "ignore",
      },
    );

    const [code] = (await once(child, "exit")) as [number | null];

    return code;
  };

  try {
    const unitPath = join(
      root,
      ".config",
      "systemd",
      "user",
      "pipoca-agent-pipoca.example.service",
    );

    const withoutKey = await run(undefined);
    const withKey = await run("pck_secret");
    const unit = await readFile(unitPath, "utf8");

    expect({
      withoutKey,
      withKey,
      key: unit.split("\n").find((line) => line.includes("PIPOCA_KEY")),
      execStart: unit.split("\n").find((line) => line.startsWith("ExecStart=")),
      mode: (await stat(unitPath)).mode & 0o777,
    }).toEqual({
      withoutKey: 2,
      withKey: 0,
      key: "Environment=PIPOCA_KEY=pck_secret",
      execStart: `ExecStart=${process.execPath} --config=${bunfig} ${main} agent --folder ${root} --server https://pipoca.example`,
      mode: 0o600,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a solo server and runners of other servers each keep their own service", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  const units = join(root, ".config", "systemd", "user");
  await mkdir(bin);
  await mkdir(units, { recursive: true });
  await executable(join(bin, "systemctl"), "#!/bin/sh\n");

  // What an older pipoca installed for `service install up`.
  await writeFile(
    join(units, "pipoca.service"),
    "[Service]\nExecStart=/usr/local/bin/pipoca server --solo --folder /code\n",
  );

  const run = async (
    ...args: string[]
  ): Promise<{ code: number | null; output: string }> => {
    const child = spawn(process.execPath, [main, "service", ...args], {
      cwd: root,
      env: {
        ...process.env,
        HOME: root,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        PIPOCA_KEY: "pck_secret",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));

    const [code] = (await once(child, "exit")) as [number | null];

    return { code, output };
  };

  const names = async (): Promise<string[]> =>
    (await run("list")).output
      .trim()
      .split("\n")
      .map((line) => line.split("  ")[0] ?? "");

  try {
    await run("install", "agent", "--server", "https://personal.example");
    await run("install", "agent", "--server", "https://team.example:8443");
    const beforeUp = await names();

    await run("install", "up");
    const afterUp = await names();

    const restarted: string[] = [];

    for (const name of afterUp) {
      const unit = await readFile(join(units, `pipoca-${name}.service`));

      if (unit.includes("PIPOCA_SUPERVISED=1")) {
        restarted.push(name);
      }
    }

    const ambiguous = await run("uninstall");
    const removed = await run("uninstall", "agent-team.example_8443");

    expect({
      beforeUp,
      afterUp,
      restarted,
      ambiguous: ambiguous.code,
      removed: removed.output,
      left: await names(),
    }).toEqual({
      beforeUp: ["agent-personal.example", "agent-team.example_8443", "pipoca"],
      afterUp: ["agent-personal.example", "agent-team.example_8443", "up"],
      restarted: ["up"],
      ambiguous: 2,
      removed: `removed ${join(units, "pipoca-agent-team.example_8443.service")}\n`,
      left: ["agent-personal.example", "up"],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("service uninstall says so when no service is installed", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pipoca-service-")));
  const bin = join(root, "bin");
  await mkdir(bin);
  await executable(join(bin, "systemctl"), "#!/bin/sh\n");
  await executable(join(bin, "launchctl"), "#!/bin/sh\n");

  try {
    const child = spawn(process.execPath, [main, "service", "uninstall"], {
      env: {
        ...process.env,
        HOME: root,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));

    const [code] = (await once(child, "exit")) as [number | null];

    expect({ code, output }).toEqual({
      code: 0,
      output: "no service installed\n",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
