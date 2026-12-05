using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("共享状态工作台安装程序")]
[assembly: AssemblyProduct("Project State Workbench")]

internal static class Setup
{
    private const string Product = "ProjectStateWorkbench";
    private const string Title = "共享状态工作台";
    private const string Marketplace = "project-state-workbench";
    private const string Plugin = "project-shared-state";
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    [STAThread]
    private static int Main(string[] args)
    {
        bool quiet = Array.IndexOf(args, "--quiet") >= 0;
        try
        {
            if (quiet)
            {
                Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), Utf8) { AutoFlush = true });
                Console.SetError(new StreamWriter(Console.OpenStandardError(), Utf8) { AutoFlush = true });
            }
            string location = Install();
            if (quiet) Console.WriteLine(location);
            else MessageBox.Show(
                "安装完成。在开始菜单可以打开「共享状态工作台」。\n\n" +
                "请重启 Codex 并开启一个新对话，选择「共享状态」。",
                Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            if (quiet) Console.Error.WriteLine(error.Message);
            else MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string Install()
    {
        string local = UserDirectory("LOCALAPPDATA", Environment.SpecialFolder.LocalApplicationData);
        string roaming = UserDirectory("APPDATA", Environment.SpecialFolder.ApplicationData);
        string codex = FindCodex(local);
        string root = Path.Combine(local, "Programs", Product);
        string data = Path.Combine(local, Product, "data");
        string storage = Path.Combine(data, "workspaces");
        Directory.CreateDirectory(root);
        using (File.Open(Path.Combine(root, "install.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
        {
            string app = InstallPayload(root, data, storage);
            string source = Path.Combine(root, "marketplace");
            ConfigureMarketplace(source, app, storage);
            Run(codex, root, "plugin", "marketplace", "add", source);
            Run(codex, root, "plugin", "add", Plugin + "@" + Marketplace);
            string launcher = Path.Combine(app, "workbench", "ProjectWorkbench.exe");
            CreateShortcut(roaming, launcher);
            return launcher;
        }
    }

    private static string UserDirectory(string variable, Environment.SpecialFolder folder)
    {
        string value = Environment.GetEnvironmentVariable(variable);
        return Path.GetFullPath(String.IsNullOrWhiteSpace(value) ? Environment.GetFolderPath(folder) : value);
    }

    private static string FindCodex(string local)
    {
        string exe = Path.Combine(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe");
        if (File.Exists(exe)) return exe;
        foreach (string item in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            string folder = item.Trim().Trim('"');
            if (folder.Length == 0 || !Path.IsPathRooted(folder)) continue;
            exe = Path.Combine(folder, "codex.exe");
            if (File.Exists(exe)) return exe;
        }
        throw new FileNotFoundException("请先安装支持本地插件的 Codex，再运行这个安装包。");
    }

    private static string InstallPayload(string root, string data, string storage)
    {
        using (Stream archive = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (SHA256 sha = SHA256.Create())
        {
            string version = BitConverter.ToString(sha.ComputeHash(archive)).Replace("-", "").Substring(0, 24);
            string releases = Path.Combine(root, "app");
            string target = Path.Combine(releases, version);
            if (Directory.Exists(target)) return target;
            string stage = Path.Combine(releases, "setup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(stage);
            try
            {
                archive.Position = 0;
                using (ZipArchive zip = new ZipArchive(archive, ZipArchiveMode.Read))
                    zip.ExtractToDirectory(stage);
                WriteJson(Path.Combine(stage, "workbench", "workbench.json"), new
                {
                    storageRoot = storage,
                    dataDirectory = data
                });
                Directory.Move(stage, target);
            }
            finally
            {
                if (Directory.Exists(stage)) Directory.Delete(stage, true);
            }
            return target;
        }
    }

    private static void ConfigureMarketplace(string source, string app, string storage)
    {
        string plugin = Path.Combine(source, "plugins", Plugin);
        WriteJson(Path.Combine(source, ".agents", "plugins", "marketplace.json"), new
        {
            name = Marketplace,
            @interface = new { displayName = Title },
            plugins = new[]
            {
                new { name = Plugin, source = new { source = "local", path = "./plugins/" + Plugin } }
            }
        });
        string package = File.ReadAllText(Path.Combine(app, "server", "package.json"), Utf8);
        object version = Json.Deserialize<Dictionary<string, object>>(package)["version"];
        WriteJson(Path.Combine(plugin, ".codex-plugin", "plugin.json"), new
        {
            name = Plugin,
            version,
            description = "在同一工作区的不同对话之间共享任务、决策和操作记录。",
            requires_local_executor = true,
            mcpServers = "./.mcp.json",
            @interface = new
            {
                displayName = "共享状态",
                shortDescription = "让同一工作区的多个对话共享项目状态。",
                developerName = "Project State Workbench",
                defaultPrompt = new[] { "开启当前工作区的共享状态。", "读取当前项目的共享状态。" }
            }
        });
        WriteJson(Path.Combine(plugin, ".mcp.json"), new
        {
            mcpServers = new
            {
                project_state_workbench = new
                {
                    command = Path.Combine(app, "workbench", "runtime", "node.exe"),
                    args = new[] { Path.Combine(app, "server", "src", "mcp-server.js") },
                    cwd = app,
                    startup_timeout_sec = 30,
                    env = new Dictionary<string, string>
                    {
                        { "PROJECT_STATE_ROOT", storage },
                        { "PROJECT_STATE_DB", "" }
                    }
                }
            }
        });
    }

    private static void WriteJson(string file, object value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file));
        string next = file + ".new";
        File.WriteAllText(next, Json.Serialize(value) + "\n", Utf8);
        if (File.Exists(file)) File.Replace(next, file, null);
        else File.Move(next, file);
    }

    private static void Run(string command, string directory, params string[] args)
    {
        string arguments = String.Join(" ", Array.ConvertAll(args, arg => "\"" + arg + "\""));
        var info = new ProcessStartInfo(command, arguments)
        {
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8
        };
        using (Process process = Process.Start(info))
        {
            Task<string> output = process.StandardOutput.ReadToEndAsync();
            Task<string> error = process.StandardError.ReadToEndAsync();
            if (!process.WaitForExit(45000))
            {
                process.Kill();
                throw new TimeoutException("等待 Codex 注册插件超时。可以重新运行安装包。");
            }
            if (process.ExitCode != 0)
                throw new InvalidOperationException(
                    "Codex 无法注册插件。请确认 Codex 支持本地插件。\n\n" +
                    (error.Result + "\n" + output.Result).Trim());
        }
    }

    private static void CreateShortcut(string roaming, string launcher)
    {
        string programs = Path.Combine(roaming, "Microsoft", "Windows", "Start Menu", "Programs");
        Directory.CreateDirectory(programs);
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic shortcut = shell.CreateShortcut(Path.Combine(programs, Title + ".lnk"));
        try
        {
            shortcut.TargetPath = launcher;
            shortcut.WorkingDirectory = Path.GetDirectoryName(launcher);
            shortcut.Description = Title;
            shortcut.Save();
        }
        finally
        {
            Marshal.FinalReleaseComObject(shortcut);
            Marshal.FinalReleaseComObject(shell);
        }
    }
}
