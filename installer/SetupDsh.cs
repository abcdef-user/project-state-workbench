using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("共享状态 · DeepSeek Harness 安装程序")]

internal static class SetupDsh
{
    private const string Title = "共享状态 · DeepSeek Harness";
    private const string Package = "dsh-shared-state";
    private const string Legacy = "检测到 DSH 已通过配置文件挂载「共享状态」。可以继续使用现有插件和数据。";
    private static readonly Encoding Utf8 = new UTF8Encoding(false);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    [STAThread]
    private static int Main(string[] args)
    {
        bool quiet = Array.IndexOf(args, "--quiet") >= 0;
        if (quiet)
        {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), Utf8) { AutoFlush = true });
            Console.SetError(new StreamWriter(Console.OpenStandardError(), Utf8) { AutoFlush = true });
        }
        try
        {
            bool installed = Install(args);
            if (quiet) Console.WriteLine(installed ? "installed" : "legacy");
            else MessageBox.Show(installed ? "安装完成。重新打开 DeepSeek Harness，在对话中输入 /shared on。"
                                          : Legacy, Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            if (quiet) Console.Error.WriteLine(error.Message);
            else MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static bool Install(string[] args)
    {
        string home = Environment.GetEnvironmentVariable("DSH_HOME");
        if (String.IsNullOrWhiteSpace(home))
            home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dsh");
        home = Path.GetFullPath(home);
        string profile = Path.Combine(home, "profiles", "desktop");
        string manifest = Path.Combine(profile, "package.json");
        if (!File.Exists(manifest))
            throw new FileNotFoundException("请先打开一次 DeepSeek Harness Desktop，再完全退出后运行安装包。");
        if (HasManualMount(home, profile)) return false;

        int index = Array.IndexOf(args, "--desktop-app");
        if (index >= 0 && index + 1 == args.Length)
            throw new ArgumentException("--desktop-app 需要指定 DeepSeek Harness.exe 的路径。");
        string executable = index >= 0 ? Path.GetFullPath(args[index + 1]) :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                         "Programs", "DeepSeek Harness", "DeepSeek Harness.exe");
        string cli = Path.Combine(Path.GetDirectoryName(executable), "resources", "app.asar", "dsh",
                                  "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js");
        if (!File.Exists(executable) || !File.Exists(Path.Combine(Path.GetDirectoryName(executable), "resources", "app.asar")))
            throw new FileNotFoundException("未找到 DeepSeek Harness Desktop。自定义安装位置可以使用 --desktop-app 指定。");

        Assembly setup = Assembly.GetExecutingAssembly();
        string bundle = Array.Find(setup.GetManifestResourceNames(), name => name.EndsWith(".tgz", StringComparison.Ordinal));
        string directory = Path.Combine(home, "project-state-workbench", "installers");
        Directory.CreateDirectory(directory);
        using (File.Open(Path.Combine(directory, "install.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
        {
            string destination = Path.Combine(directory, bundle);
            string temporary = destination + ".new";
            using (Stream source = setup.GetManifestResourceStream(bundle))
            using (Stream output = File.Create(temporary))
                source.CopyTo(output);
            if (File.Exists(destination)) File.Replace(temporary, destination, null);
            else File.Move(temporary, destination);
            RunDesktopCli(executable, cli, home, profile, destination);
            if (!BundleIsEnabled(manifest))
                throw new InvalidOperationException("DSH 未将共享状态加入当前配置。请确认当前版本支持安装插件包。");
        }
        return true;
    }

    private static bool HasManualMount(string home, string profile)
    {
        foreach (string directory in new[] { home, profile })
        {
            string file = Path.Combine(directory, "cordis.patch.yml");
            if (File.Exists(file) && Regex.IsMatch(File.ReadAllText(file, Utf8),
                @"(?m)^\s*(?:-\s*)?name:\s*['""]?dsh-shared-state(?:['""]|\s|$)"))
                return true;
        }
        return false;
    }

    private static bool BundleIsEnabled(string manifest)
    {
        object current = Json.DeserializeObject(File.ReadAllText(manifest, Utf8));
        foreach (string key in new[] { "dsh", "profile", "bundles" })
        {
            var map = current as Dictionary<string, object>;
            if (map == null || !map.TryGetValue(key, out current)) return false;
        }
        var bundles = current as object[];
        return bundles != null && Array.IndexOf(bundles, Package) >= 0;
    }

    private static void RunDesktopCli(string executable, string cli, string home, string profile, string bundle)
    {
        string arguments = "--expose-internals \"" + cli + "\" plugin --profile desktop add \"" + bundle + "\"";
        if (File.Exists(Path.Combine(profile, "pnpm-workspace.yaml"))) arguments += " -w";
        var info = new ProcessStartInfo(executable, arguments)
        {
            WorkingDirectory = profile,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8
        };
        info.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
        info.EnvironmentVariables["DSH_HOME"] = home;
        using (Process process = Process.Start(info))
        {
            Task<string> output = process.StandardOutput.ReadToEndAsync();
            Task<string> error = process.StandardError.ReadToEndAsync();
            process.WaitForExit();
            if (process.ExitCode != 0)
                throw new InvalidOperationException(
                    "DSH 安装未完成。请完全退出 DeepSeek Harness 后重试。\n\n" +
                    (error.Result + "\n" + output.Result).Trim());
        }
    }
}
