"""Verify setup against a temporary Windows profile and a real Codex executable."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
from queue import Queue
import shutil
import subprocess
import tempfile
from threading import Thread
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler


@contextmanager
def rpc_process(command, env, cwd):
    with subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", env=env, cwd=cwd,
    ) as process:
        lines = Queue()

        def read_stdout():
            for line in process.stdout:
                lines.put(line)
            lines.put(None)

        Thread(target=read_stdout, daemon=True).start()
        request_id = 0

        def send(method, params=None, notification=False):
            nonlocal request_id
            message = {"jsonrpc": "2.0", "method": method}
            if params is not None:
                message["params"] = params
            if not notification:
                request_id += 1
                message["id"] = request_id
            process.stdin.write(json.dumps(message) + "\n")
            process.stdin.flush()
            if notification:
                return
            while True:
                line = lines.get(timeout=40)
                if line is None:
                    raise RuntimeError(f"Process ended during {method}.")
                response = json.loads(line)
                if response.get("id") == request_id:
                    if "error" in response:
                        raise RuntimeError(response["error"])
                    return response["result"]

        try:
            yield send
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                process.kill()


def run(command, env, cwd):
    with tempfile.TemporaryFile(dir=cwd) as output, tempfile.TemporaryFile(dir=cwd) as error:
        result = subprocess.run(command, env=env, cwd=cwd, stdout=output, stderr=error, timeout=75)
        output.seek(0)
        error.seek(0)
        stdout = output.read().decode("utf-8").strip()
        assert result.returncode == 0, error.read().decode("utf-8") or stdout
        return stdout


def verify(startup, codex, temp_root):
    with tempfile.TemporaryDirectory(prefix="安装 验证-", dir=temp_root) as temp:
        profile = Path(temp)
        env = dict(os.environ)
        for name, value in {
            "CODEX_HOME": profile / "codex",
            "HOME": profile,
            "USERPROFILE": profile,
            "LOCALAPPDATA": profile / "local",
            "APPDATA": profile / "roaming",
            "TEMP": profile / "tmp",
            "TMP": profile / "tmp",
        }.items():
            value.mkdir(exist_ok=True)
            env[name] = str(value)
        env["PATH"] = os.pathsep.join([str(codex.parent), str(Path(env["WINDIR"]) / "System32")])
        env.pop("PROJECT_STATE_STRUCTURED_CONTENT", None)
        config = profile / "codex" / "config.toml"
        config.write_text('approval_policy = "on-request"\n[otel]\nenvironment = "installer-test"\n',
                          encoding="utf-8")

        launcher = Path(run([startup, "--quiet"], env, profile))
        assert launcher.is_file()
        assert list((profile / "roaming").rglob("*.lnk"))
        assert Path(run([startup, "--quiet"], env, profile)) == launcher
        config_text = config.read_text(encoding="utf-8")
        assert 'environment = "installer-test"' in config_text
        assert 'approval_policy = "on-request"' in config_text
        assert '[plugins."project-shared-state@project-state-workbench"]' in config_text
        print("PASS: setup and repeat installation preserved existing Codex settings")

        with rpc_process([codex, "app-server", "--listen", "stdio://"], env, profile) as codex_rpc:
            codex_rpc("initialize", {"clientInfo": {"name": "installer-test", "version": "1"}})
            codex_rpc("initialized", notification=True)
            statuses = codex_rpc("mcpServerStatus/list", {})["data"]
            server = next(item for item in statuses if item["name"] == "project_state_workbench")
            assert server["pluginId"] == "project-shared-state@project-state-workbench"
            assert "project_open_session" in server["tools"], server
            assert "project_apply_batch" in server["tools"], server
        print("PASS: the Codex backend discovered and initialized the installed plugin")

        manifest = next((profile / "codex" / "plugins" / "cache").rglob(".mcp.json"))
        options = json.loads(manifest.read_text(encoding="utf-8"))["mcpServers"]["project_state_workbench"]
        node = options["command"]
        workspace = profile / "示例 项目"
        workspace.mkdir()
        with rpc_process([node, *options["args"]], {**env, **options["env"]}, options["cwd"]) as mcp:
            mcp("initialize", {
                "protocolVersion": "2025-03-26", "capabilities": {},
                "clientInfo": {"name": "installer-test", "version": "1"},
            })
            mcp("notifications/initialized", notification=True)

            def tool(name, **arguments):
                result = mcp("tools/call", {"name": name, "arguments": arguments})
                assert not result.get("isError"), result
                return json.loads(result["content"][0]["text"])

            scoped = {"projectId": "installer-test"}
            opened = tool("project_open_session", workspaceRoot=str(workspace), **scoped)
            scoped["sessionToken"] = opened["sessionToken"]
            tool("project_create_task", taskId="shared-task", goal="安装后共用同一份状态",
                 actorId="verify", **scoped)
            tool("project_close_session", sessionToken=scoped["sessionToken"])

        data = json.loads((launcher.parent / "workbench.json").read_text(encoding="utf-8"))
        assert data["storageRoot"] == options["env"]["PROJECT_STATE_ROOT"]
        http = build_opener(ProxyHandler({}))
        try:
            result = json.loads(run([launcher, "--verify"], env, profile))
            base = result["url"].rstrip("/")
            with http.open(base + "/api/projects", timeout=5) as response:
                catalog = json.load(response)["projects"]
            project = next(item for item in catalog if item["projectId"] == "installer-test")
            assert project["taskCount"] == 1, catalog
            query = urlencode({"project": project["key"]})
            with http.open(base + "/api/state?" + query, timeout=5) as response:
                assert "安装后共用同一份状态" in response.read().decode("utf-8")
        finally:
            run([node, launcher.parents[1] / "scripts" / "stop-workbench.mjs"], env, profile)
        print("PASS: the installed workbench read a task written through the plugin")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("setup", type=Path)
    parser.add_argument("--codex", type=Path, default=shutil.which("codex.exe"))
    parser.add_argument("--temp-root", type=Path, help="Parent for the temporary Windows profile.")
    arguments = parser.parse_args()
    if arguments.codex is None:
        parser.error("codex.exe was not found. Pass its location using --codex.")
    verify(arguments.setup.resolve(), arguments.codex.resolve(), arguments.temp_root)
