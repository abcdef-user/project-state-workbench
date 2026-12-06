"""Exercise the DSH installers through the real Desktop-bundled CLI."""

import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile

from verify import run


def verify(setup, bundle, desktop, temp_root):
    with tempfile.TemporaryDirectory(prefix="DSH 安装-", dir=temp_root) as temp:
        root = Path(temp)
        home = root / "home"
        env = {**os.environ, "DSH_HOME": str(home), "USERPROFILE": str(root),
               "HOME": str(root), "LOCALAPPDATA": str(root / "local"), "APPDATA": str(root / "roaming"),
               "ELECTRON_RUN_AS_NODE": "1", "npm_config_offline": "true"}
        env.pop("DSH_DESKTOP_PROFILE_LOCKED", None)
        desktop_profile = home / "profiles" / "desktop"
        desktop_profile.mkdir(parents=True)
        manifest_path = desktop_profile / "package.json"
        manifest = {"name": "dsh-installer-fixture", "version": "0.0.0", "private": True,
                    "description": "preserve this setting",
                    "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]}}}
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        patch = desktop_profile / "cordis.patch.yml"
        legacy = "- insert:\n    - id: shared-state\n      name: 'dsh-shared-state'\n"
        patch.write_text(legacy, encoding="utf-8")
        command = [setup, "--quiet", "--desktop-app", desktop]
        assert run(command, env, root) == "legacy"
        assert json.loads(manifest_path.read_text(encoding="utf-8")) == manifest
        assert patch.read_text(encoding="utf-8") == legacy
        patch.write_text("# independent settings\n[]\n", encoding="utf-8")

        for _ in range(2):
            assert run(command, env, root) == "installed"
        installed = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert installed["description"] == manifest["description"]
        assert installed["dsh"]["profile"]["bundles"].count("dsh-shared-state") == 1
        assert patch.read_text(encoding="utf-8") == "# independent settings\n[]\n"
        print("PASS: bundled DSH CLI installed the Desktop plugin and preserved existing YAML")

        cli = desktop.parent / "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"
        dsh = [desktop, "--expose-internals", cli]
        local_bundle = root / bundle.name
        shutil.copyfile(bundle, local_bundle)
        web_profile = home / "profiles" / "web"
        web_profile.mkdir()
        (web_profile / "package.json").write_text(json.dumps(manifest), encoding="utf-8")
        run([*dsh, "plugin", "--profile", "web", "add", local_bundle], env, root)
        composed = run([*dsh, "--profile", "web", "--dump-config"], env, root)
        assert composed.count("id: shared-state") == 1, "DSH did not compose one shared-state entry."
        print("PASS: DSH accepted the portable bundle in the Web profile")

        entry = desktop_profile / "node_modules/dsh-shared-state/lib/index.js"
        check = Path(__file__).with_suffix(".mjs").resolve()
        print(run([shutil.which("node.exe"), check, entry, root], env, root))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("setup", type=Path)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--desktop-app", type=Path, required=True)
    parser.add_argument("--temp-root", type=Path)
    options = parser.parse_args()
    verify(options.setup.resolve(), options.bundle.resolve(), options.desktop_app.resolve(), options.temp_root)
