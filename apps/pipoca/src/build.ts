import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import tailwind from "bun-plugin-tailwind";

const { values } = parseArgs({
  options: {
    target: { type: "string" },
    outfile: { type: "string", default: "dist/pipoca" },
  },
});

const pi = dirname(
  dirname(
    fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
  ),
);

const { version: piVersion } = JSON.parse(
  await readFile(join(pi, "package.json"), "utf8"),
) as { version: string };

// Where a compiled Pi looks for each folder of its files, as its own
// copy-binary-assets script lays them out.
const piFolders = {
  ".": ["README.md", "CHANGELOG.md", "docs/**/*.md", "examples/**/*"],
  "dist/modes/interactive": ["theme/*.json", "assets/*.png"],
  "dist/core": ["export-html/template.*", "export-html/vendor/*.js"],
};

async function piFiles(): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};

  for (const [from, patterns] of Object.entries(piFolders)) {
    const folder = join(pi, from);

    for (const pattern of patterns) {
      const paths = await Array.fromAsync(new Bun.Glob(pattern).scan(folder));

      if (paths.length === 0) {
        throw new Error(`Pi's ${pattern} moved out of ${folder}`);
      }

      for (const path of paths) {
        files[path] = await Bun.file(join(folder, path)).bytes();
      }
    }
  }

  return files;
}

const work = await mkdtemp(join(tmpdir(), "pipoca-build-"));
const piArchive = join(work, "pi.tar.gz");
await Bun.Archive.write(piArchive, await piFiles(), { compress: "gzip" });

const piArchivePlugin: Bun.BunPlugin = {
  name: "pi-archive",
  setup: (build) => {
    build.onLoad({ filter: /src[\\/]pi-archive\.ts$/ }, () => ({
      contents: `
import archive from ${JSON.stringify(piArchive)} with { type: "file" };
export const piArchive = archive;
export const piVersion = ${JSON.stringify(piVersion)};
`,
      loader: "ts",
    }));
  },
};

// A compiled Pi reads its version from a package.json beside the binary and
// its other files from there too, and a single-file deploy has neither.
const piConfigPlugin: Bun.BunPlugin = {
  name: "pi-config",
  setup: (build) => {
    build.onLoad(
      { filter: /pi-coding-agent[\\/]dist[\\/]config\.js$/ },
      async ({ path }) => {
        const fallback = 'pkg.version || "0.0.0"';
        const beside = "return dirname(process.execPath);";
        const source = await readFile(path, "utf8");

        if (!source.includes(fallback) || !source.includes(beside)) {
          throw new Error(`Pi's version or folder moved in ${path}`);
        }

        return {
          contents: source
            .replace(fallback, JSON.stringify(piVersion))
            .replace(
              beside,
              `return join(homedir(), ".pipoca", "pi", ${JSON.stringify(piVersion)});`,
            ),
          loader: "js",
        };
      },
    );
  },
};

// Photon reads its wasm beside its own source, which a deployed binary lacks.
const photonWasmPlugin: Bun.BunPlugin = {
  name: "photon-wasm",
  setup: (build) => {
    build.onLoad(
      { filter: /photon-node[\\/]photon_rs\.js$/ },
      async ({ path }) => {
        const beside = "require('path').join(__dirname, 'photon_rs_bg.wasm')";
        const source = await readFile(path, "utf8");

        if (!source.includes(beside)) {
          throw new Error(`Photon's wasm read moved in ${path}`);
        }

        return {
          contents: source.replace(beside, "require('./photon_rs_bg.wasm')"),
          loader: "js",
        };
      },
    );
  },
};

// The CLI's `bun build --compile` can't take plugins, and the web bundle needs Tailwind.
const result = await Bun.build({
  entrypoints: ["src/main.ts", "src/extensions/codemode/worker.ts"],
  root: ".",
  compile: {
    outfile: values.outfile,
    ...(values.target !== undefined && {
      target: values.target as Bun.Build.CompileTarget,
    }),
  },
  plugins: [tailwind, piArchivePlugin, piConfigPlugin, photonWasmPlugin],
  // The web app loads big plugin dependencies, such as Mermaid, only when used.
  splitting: true,
  minify: true,
});

await rm(work, { recursive: true, force: true });

if (!result.success) {
  for (const log of result.logs) {
    process.stderr.write(`${log.message}\n`);
  }

  process.exit(1);
}
