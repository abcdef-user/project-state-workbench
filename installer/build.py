"""Build the offline Windows x64 installer from the locked server dependencies."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "dist"


def git_files(*paths):
    result = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=ROOT)
    return [Path(name) for name in result.decode("utf-8").split("\0") if name]


def copy(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)


def compile_exe(compiler, source, output, references, *options):
    subprocess.run(
        [compiler, "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
         "/codepage:65001", f"/out:{output}",
         *(f"/reference:{name}.dll" for name in references), *options, source],
        check=True,
    )


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def build(args):
    expected = next(
        line.split()[0] for line in args.node_checksums.read_text(encoding="utf-8").splitlines()
        if line.split()[-1:] == ["win-x64/node.exe"]
    )
    if sha256(args.node) != expected:
        raise SystemExit("node.exe does not match the official Windows x64 checksum.")
    version, platform, arch = json.loads(subprocess.check_output(
        [args.node, "-p", "JSON.stringify([process.versions.node,process.platform,process.arch])"],
        text=True, encoding="utf-8",
    ))
    if (platform, arch) != ("win32", "x64") or tuple(map(int, version.split("."))) < (24, 2, 0):
        raise SystemExit("Node.js 24.2.0 or later for Windows x64 is required.")
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    npm = shutil.which("npm.cmd")
    if not npm:
        raise SystemExit("npm.cmd is required to build the installer.")
    app_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    OUTPUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-installer-", dir=OUTPUT) as temporary:
        stage = Path(temporary)
        dependencies = stage / "dependencies"
        for name in ("package.json", "package-lock.json", "core/package.json", "server/package.json",
                     "dsh/package.json", "workbench/package.json"):
            copy(ROOT / name, dependencies / name)
        npm_args = [npm, "ci", "--workspace=server", "--omit=dev", "--ignore-scripts",
                    "--no-audit", "--no-fund"]
        if args.offline:
            npm_args.append("--offline")
        subprocess.run(npm_args, cwd=dependencies, check=True)

        payload = stage / "payload"
        for name in git_files("core", "server/src", "server/package.json", "workbench/app", "workbench/package.json",
                              "scripts/stop-workbench.mjs", "LICENSE", "THIRD_PARTY_NOTICES.md"):
            if name.suffix != ".cs":
                copy(ROOT / name, payload / name)
        for workspace in ("", "server"):
            source = dependencies / workspace / "node_modules"
            if source.exists():
                # npm creates workspace junctions. Application files are copied separately.
                for directory, subdirectories, files in source.walk():
                    subdirectories[:] = [
                        name for name in subdirectories
                        if name != ".bin" and not (directory / name).is_junction()
                        and not (directory / name).is_symlink()
                    ]
                    for name in files:
                        file = directory / name
                        if name != ".package-lock.json" and file.is_file() and not file.is_symlink():
                            copy(file, payload / workspace / "node_modules" / file.relative_to(source))
        copy(args.node, payload / "workbench/runtime/node.exe")
        copy(args.node_license, payload / "workbench/runtime/LICENSE")
        copy(args.node_checksums, payload / "workbench/runtime/SHASUMS256.txt")
        compile_exe(compiler, ROOT / "workbench/app/Launcher.cs",
                    payload / "workbench/ProjectWorkbench.exe",
                    ["System.Windows.Forms", "System.Drawing", "System.Web.Extensions"])

        archive = stage / "payload.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
            for file in sorted(payload.rglob("*")):
                if file.is_file():
                    bundle.write(file, file.relative_to(payload).as_posix())
        output = OUTPUT / f"Project-State-Workbench-Setup-v{app_version}-windows-x64.exe"
        temporary_exe = stage / output.name
        compile_exe(compiler, ROOT / "installer/Setup.cs", temporary_exe,
                    ["System.Windows.Forms", "System.Web.Extensions", "System.IO.Compression",
                     "System.IO.Compression.FileSystem", "Microsoft.CSharp"],
                    f"/resource:{archive},payload.zip")
        temporary_exe.replace(output)
        checksum = output.with_suffix(".exe.sha256")
        checksum.write_text(f"{sha256(output)}  {output.name}\n", encoding="utf-8")
        print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node", type=lambda value: Path(value).resolve(), required=True)
    parser.add_argument("--node-license", type=Path, required=True)
    parser.add_argument("--node-checksums", type=Path, required=True)
    parser.add_argument("--offline", action="store_true", help="Use locally cached npm tarballs.")
    build(parser.parse_args())
