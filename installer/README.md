# 安装包

[查看本版所有下载与 SHA-256](https://github.com/abcdef-user/project-state-workbench/releases/tag/v0.1.2)。Windows 安装包未做 Authenticode 签名。

## DeepSeek Harness

Windows 上已使用 DeepSeek Harness Desktop 的用户，可以完全退出 DSH，再双击 [Windows x64 安装包](https://github.com/abcdef-user/project-state-workbench/releases/download/v0.1.2/Project-State-Workbench-DSH-Setup-v0.3.1-windows-x64.exe)。安装器调用 DSH 自带的插件安装命令。重新打开 DSH，在需要共享的会话输入 `/shared on`。已有通过 `cordis.patch.yml` 挂载的 `dsh-shared-state` 时，安装器会保留该配置。

Web 或 WSL 可以使用同一份 [dsh-shared-state-0.3.1.tgz](https://github.com/abcdef-user/project-state-workbench/releases/download/v0.1.2/dsh-shared-state-0.3.1.tgz)。在 DSH 的插件管理器中添加该文件的绝对路径，然后启用。也可以用 CLI 安装。

```sh
dsh plugin --profile web add /absolute/path/dsh-shared-state-0.3.1.tgz
```

如果目标 profile 有 `pnpm-workspace.yaml`，在命令末尾加 `-w`。重启该 profile 后，在对话内输入 `/shared on`。

DSH 安装包包含插件和 SQLite 内核。新装的 Windows DSH 和 Windows 工作台都使用 `%LOCALAPPDATA%\ProjectStateWorkbench\data\workspaces`。显式配置的 `dataRoot` 优先，既有的 DSH 默认目录也继续使用。WSL 使用 Linux 原生目录 `~/.local/share/project-state-workbench/dsh/workspaces`，可通过工作台的 WSL 数据源查看。

构建命令为 `python installer/build_dsh.py`。在 Windows 上加 `--windows` 同时生成双击安装器。两种产物和校验文件都会写入 `dist/`。用 `python installer/verify_dsh.py --help` 查看实装验证的参数。

## Codex

安装包面向已安装 Codex 的 Windows x64 用户。双击 [Windows x64 安装包](https://github.com/abcdef-user/project-state-workbench/releases/download/v0.1.2/Project-State-Workbench-Setup-v0.1.2-windows-x64.exe)，然后重启 Codex。在新对话选择「共享状态」，在 Windows 开始菜单选择「共享状态工作台」打开网页。

安装包包含 Node.js、MCP 服务和网页工作台。它使用 Codex CLI 注册名为 `project-state-workbench` 的本地插件目录。程序安装到 `%LOCALAPPDATA%\Programs\ProjectStateWorkbench`。工作台和 MCP 使用 `%LOCALAPPDATA%\ProjectStateWorkbench\data\workspaces`，现有源码安装的数据需要单独迁移。

### 构建和验证

构建机需要 Windows x64、Python 3.12+、Git、npm 和 Windows .NET Framework C# 编译器。准备 [Node.js 正式发行版](https://nodejs.org/dist/)的 Windows x64 `node.exe`、同版本的 `SHASUMS256.txt` 和 `LICENSE`。许可证可从同版本的 Node.js 源码标签取得。脚本在执行和打包前校验 Node 二进制的 SHA-256，通过项目锁文件安装 MCP 生产依赖，并把安装包和校验文件输出到 `dist/`。

```powershell
python installer/build.py --node .\node.exe --node-license .\LICENSE.node --node-checksums .\SHASUMS256.txt
python installer/verify.py dist/Project-State-Workbench-Setup-v0.1.2-windows-x64.exe
```

验证脚本使用临时资料目录和实际 Codex 后台，检查重复安装、既有配置保留、MCP 工具发现以及工作台读取 MCP 写入的记录。它通过回环端口测试本地工作台。

### 移除

关闭工作台和 Codex 对话，再运行以下两条命令注销插件与对应的本地目录。

```powershell
codex plugin remove project-shared-state@project-state-workbench
codex plugin marketplace remove project-state-workbench
```

从开始菜单移除「共享状态工作台」快捷方式，然后删除 `%LOCALAPPDATA%\Programs\ProjectStateWorkbench`。若网页工作台的后台仍在运行，先用已安装的 `workbench\runtime\node.exe` 执行同一个程序版本下的 `scripts\stop-workbench.mjs`。共享状态保存在独立的数据目录里。
