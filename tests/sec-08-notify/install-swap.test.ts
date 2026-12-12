import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, "../../scripts/install-swap.sh");

let root: string;

function makeTree(base: string, version: string, exitCode = 0): string {
  const tree = path.join(base, "tree");
  fs.mkdirSync(path.join(tree, "dist", "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(tree, "dist", "bin", "linear.js"),
    `#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log(${JSON.stringify(version)}); process.exit(${exitCode}); }\nprocess.exit(1);\n`,
  );
  return tree;
}

function runSwap(params: { stage: string; src: string; target: string; binDir: string }) {
  const result = spawnSync(
    "bash",
    [
      SCRIPT,
      "--stage",
      params.stage,
      "--src",
      params.src,
      "--target",
      params.target,
      "--bin-dir",
      params.binDir,
    ],
    { encoding: "utf8" },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function installedVersion(binDir: string): string {
  return execFileSync(process.execPath, [path.join(binDir, "linear"), "--version"], { encoding: "utf8" }).trim();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "linear-install-swap-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("install.sh verify-then-swap ordering (F-2)", () => {
  it("repoints the symlink only after the staged build answers --version", () => {
    const stage = path.join(root, "stage");
    const binDir = path.join(root, "bin");
    const lib = path.join(root, "lib");
    fs.mkdirSync(stage, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(lib, { recursive: true });

    // A previously installed, working version at the same target (a real upgrade).
    const target = path.join(lib, "111111111111");
    const oldTree = makeTree(path.join(root, "old"), "0.0.1");
    fs.renameSync(oldTree, target);
    fs.symlinkSync(path.join(target, "dist", "bin", "linear.js"), path.join(binDir, "linear"));
    expect(installedVersion(binDir)).toBe("0.0.1");

    const newTree = makeTree(path.join(root, "new"), "0.1.0");

    const res = runSwap({ stage, src: newTree, target, binDir });

    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe("0.1.0");
    expect(fs.readlinkSync(path.join(binDir, "linear"))).toBe(path.join(target, "dist", "bin", "linear.js"));
    expect(installedVersion(binDir)).toBe("0.1.0");
    expect(fs.existsSync(path.join(stage, "previous", "dist", "bin", "linear.js"))).toBe(true);
  });

  it("keeps the old symlink and old install when the staged build cannot run", () => {
    const stage = path.join(root, "stage");
    const binDir = path.join(root, "bin");
    const lib = path.join(root, "lib");
    fs.mkdirSync(stage, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(lib, { recursive: true });

    const oldTarget = path.join(lib, "000000000000");
    const oldTree = makeTree(path.join(root, "old"), "0.0.1");
    fs.renameSync(oldTree, oldTarget);
    const oldLink = path.join(oldTarget, "dist", "bin", "linear.js");
    fs.symlinkSync(oldLink, path.join(binDir, "linear"));

    // The staged build exits non-zero on --version, like a broken build/half-pruned tree.
    const brokenTree = makeTree(path.join(root, "broken"), "0.1.0", 3);
    const target = path.join(lib, "111111111111");

    const res = runSwap({ stage, src: brokenTree, target, binDir });

    expect(res.status).toBe(7);
    expect(res.stderr).toContain("previous install left untouched");
    // Symlink still points at the previously installed version, which still runs.
    expect(fs.readlinkSync(path.join(binDir, "linear"))).toBe(oldLink);
    expect(installedVersion(binDir)).toBe("0.0.1");
    // The unverified tree is gone and nothing was left half-installed.
    expect(fs.existsSync(target)).toBe(false);
    const leftovers = fs.readdirSync(binDir).filter((name) => name.startsWith(".linear.new"));
    expect(leftovers).toEqual([]);
    expect(fs.existsSync(path.join(stage, "previous"))).toBe(false);
  });

  it("rejects a staged tree without dist/bin/linear.js before touching anything", () => {
    const stage = path.join(root, "stage");
    const binDir = path.join(root, "bin");
    fs.mkdirSync(stage, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    const emptyTree = path.join(root, "empty");
    fs.mkdirSync(emptyTree, { recursive: true });
    const target = path.join(root, "lib", "111111111111");

    const res = runSwap({ stage, src: emptyTree, target, binDir });

    expect(res.status).toBe(5);
    expect(fs.existsSync(path.join(binDir, "linear"))).toBe(false);
  });
});
