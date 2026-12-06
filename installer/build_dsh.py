"""Build the portable DeepSeek Harness bundle and its Windows setup wrapper."""

import argparse
import gzip
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile

from build import OUTPUT, ROOT, compile_exe, git_files, sha256


def add_file(archive, name, content):
    info = tarfile.TarInfo(f"package/{name}")
    info.size = len(content)
    info.mode = 0o644
    archive.addfile(info, io.BytesIO(content))


def build_bundle(output, manifest):
    core = json.loads((ROOT / "core/package.json").read_text(encoding="utf-8"))
    manifest.pop("devDependencies")
    manifest.pop("scripts")
    manifest["dependencies"] = {core["name"]: core["version"]}
    manifest["bundleDependencies"] = [core["name"]]
    manifest["dsh"] = {"bundle": {"patch": "./cordis.patch.yml"}}
    with output.open("wb") as stream, gzip.GzipFile(fileobj=stream, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            add_file(archive, "package.json", (json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
            add_file(archive, "cordis.patch.yml", b"- insert:\n    - id: shared-state\n      name: dsh-shared-state\n")
            add_file(archive, "LICENSE", (ROOT / "LICENSE").read_bytes())
            for path in git_files("dsh/lib"):
                add_file(archive, path.relative_to("dsh").as_posix(), (ROOT / path).read_bytes())
            for path in git_files("core"):
                add_file(archive, f"node_modules/{core['name']}/{path.name}", (ROOT / path).read_bytes())


def publish(artifact, destination):
    artifact.replace(destination)
    checksum = destination.with_suffix(destination.suffix + ".sha256")
    checksum.write_text(f"{sha256(destination)}  {destination.name}\n", encoding="utf-8")
    print(destination)


def main(windows):
    manifest = json.loads((ROOT / "dsh/package.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    OUTPUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-dsh-", dir=OUTPUT) as temporary:
        stage = Path(temporary)
        bundle = stage / f"dsh-shared-state-{version}.tgz"
        build_bundle(bundle, manifest)
        if windows:
            compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
            setup = stage / f"Project-State-Workbench-DSH-Setup-v{version}-windows-x64.exe"
            compile_exe(compiler, ROOT / "installer/SetupDsh.cs", setup,
                        ["System.Windows.Forms", "System.Web.Extensions"],
                        f"/resource:{bundle},{bundle.name}")
            publish(setup, OUTPUT / setup.name)
        publish(bundle, OUTPUT / bundle.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows", action="store_true", help="Also build the Windows x64 setup.")
    main(parser.parse_args().windows)
