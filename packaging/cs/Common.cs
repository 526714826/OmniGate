using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using Microsoft.Win32;

namespace OmniGate
{
    internal static class Common
    {
        public const string Product = "OmniGate";
        public const string Version = "0.3.2";
        public const string Publisher = "OmniGate";
        public const int DefaultPort = 8787;

        private static string installDirOverride;

        public static string InstallDir
        {
            get
            {
                if (installDirOverride != null) return installDirOverride;
                // 以自身所在目录为准：这样自定义安装路径、便携版、默认路径都能正确找到 app\。
                string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                if (Directory.Exists(Path.Combine(exeDir, "app"))) return exeDir;
                return Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"), Product);
            }
        }

        /// <summary>允许把「安装目录」指向别处（自定义安装路径 / 卸载器定位自身）。</summary>
        public static void OverrideInstallDir(string dir)
        {
            installDirOverride = string.IsNullOrEmpty(dir) ? null : dir;
            dataDirResolved = null;
        }

        private static string dataDirResolved;

        /// <summary>
        /// 用户数据目录：默认 %LOCALAPPDATA%\OmniGate；不可写时回退到 &lt;安装目录&gt;\data，
        /// 这样受限账户、便携版或只读环境的安装也能正常起服务。
        /// </summary>
        public static string DataDir
        {
            get
            {
                if (dataDirResolved != null) return dataDirResolved;
                string preferred = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Product);
                string fallback = Path.Combine(InstallDir, "data");
                if (CanWrite(preferred)) dataDirResolved = preferred;
                else if (CanWrite(fallback)) dataDirResolved = fallback;
                else dataDirResolved = preferred;
                return dataDirResolved;
            }
        }

        public static bool CanWrite(string dir)
        {
            try
            {
                Directory.CreateDirectory(dir);
                string probe = Path.Combine(dir, ".og-write-test");
                File.WriteAllText(probe, "1");
                File.Delete(probe);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static string AppDir { get { return Path.Combine(InstallDir, "app"); } }
        public static string LauncherExe { get { return Path.Combine(InstallDir, Product + ".exe"); } }
        public static string UninstallerExe { get { return Path.Combine(InstallDir, "uninstall.exe"); } }
        public static string PidFile { get { return Path.Combine(DataDir, "server.pid"); } }
        public static string LogFile { get { return Path.Combine(DataDir, "server.log"); } }
        public static string ConfigFile { get { return Path.Combine(DataDir, "providers.json"); } }
        public static string LedgerFile { get { return Path.Combine(DataDir, "omnigate.db"); } }
        public static string RegKeyPath { get { return "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + Product; } }

        public static string DesktopLink
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Product + ".lnk"); }
        }

        public static string StartMenuDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Product); }
        }

        public static string StartMenuLink { get { return Path.Combine(StartMenuDir, Product + ".lnk"); } }

        public static int Port
        {
            get
            {
                string s = Environment.GetEnvironmentVariable("OMNIGATE_PORT");
                int p;
                if (!string.IsNullOrEmpty(s) && int.TryParse(s, out p) && p > 0 && p < 65536) return p;
                return DefaultPort;
            }
        }

        public static bool Healthy()
        {
            try
            {
                using (WebClient wc = new WebClient())
                {
                    wc.Proxy = null;
                    wc.Encoding = Encoding.UTF8;
                    string body = wc.DownloadString("http://127.0.0.1:" + Port + "/health");
                    return body.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        public static bool WaitHealthy(int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (Healthy()) return true;
                System.Threading.Thread.Sleep(400);
            }
            return false;
        }

        public static void StartServer()
        {
            Directory.CreateDirectory(DataDir);
            string node = Path.Combine(Path.Combine(AppDir, "runtime"), "node.exe");
            string server = Path.Combine(Path.Combine(AppDir, "src"), "server.mjs");
            if (!File.Exists(node)) throw new FileNotFoundException("安装不完整：缺少 app\\runtime\\node.exe", node);
            if (!File.Exists(server)) throw new FileNotFoundException("安装不完整：缺少 app\\src\\server.mjs", server);

            if (!File.Exists(ConfigFile))
            {
                string tpl = Path.Combine(Path.Combine(AppDir, "config"), "providers.template.json");
                if (File.Exists(tpl)) File.Copy(tpl, ConfigFile, false);
                else File.WriteAllText(ConfigFile, "{\"providers\":{},\"aliases\":{}}", Encoding.UTF8);
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            psi.Arguments = "/c \"\"" + node + "\" \"" + server + "\" > \"" + LogFile + "\" 2>&1\"";
            psi.WorkingDirectory = AppDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.EnvironmentVariables["OMNIGATE_CONFIG"] = ConfigFile;
            psi.EnvironmentVariables["OMNIGATE_LEDGER"] = LedgerFile;
            psi.EnvironmentVariables["OMNIGATE_PORT"] = Port.ToString();
            psi.EnvironmentVariables["OMNIGATE_HOST"] = "127.0.0.1";

            Process p = Process.Start(psi);
            if (p != null) File.WriteAllText(PidFile, p.Id.ToString(), Encoding.ASCII);
        }

        public static void StopServer()
        {
            try
            {
                if (!File.Exists(PidFile)) return;
                string text = File.ReadAllText(PidFile).Trim();
                int pid;
                if (int.TryParse(text, out pid) && pid > 0)
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
                    psi.Arguments = "/PID " + pid + " /T /F";
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    Process p = Process.Start(psi);
                    if (p != null) p.WaitForExit(8000);
                }
            }
            catch
            {
            }
            try { File.Delete(PidFile); } catch { }
        }

        public static void OpenConsole()
        {
            string url = "http://127.0.0.1:" + Port + "/";
            string profile = Path.Combine(DataDir, "browser");
            Directory.CreateDirectory(profile);
            string[] cands = new string[]
            {
                Environment.GetEnvironmentVariable("OMNIGATE_BROWSER"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google\\Chrome\\Application\\chrome.exe")
            };
            for (int i = 0; i < cands.Length; i++)
            {
                string exe = cands[i];
                if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) continue;
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = exe;
                    psi.Arguments = "--app=" + url + " --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --window-size=1440,1000";
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    return;
                }
                catch
                {
                }
            }
            try { Process.Start(url); } catch { }
        }

        public static void CreateShortcut(string lnkPath, string target, string args, string workDir, string icon, string desc)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(lnkPath));
            object shell = null;
            object shortcut = null;
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                shell = Activator.CreateInstance(shellType);
                shortcut = shellType.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type st = shortcut.GetType();
                st.InvokeMember("TargetPath", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { target });
                st.InvokeMember("Arguments", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { args });
                st.InvokeMember("WorkingDirectory", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { workDir });
                st.InvokeMember("IconLocation", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { icon });
                st.InvokeMember("Description", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { desc });
                st.InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, shortcut, new object[0] as object[]);
            }
            finally
            {
                if (shortcut != null)
                {
                    try { System.Runtime.InteropServices.Marshal.ReleaseComObject(shortcut); } catch { }
                }
                if (shell != null)
                {
                    try { System.Runtime.InteropServices.Marshal.ReleaseComObject(shell); } catch { }
                }
            }
        }

        public static void WriteUninstallRecord(string installDir, long sizeKb, string launcherExe, string uninstallerExe)
        {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RegKeyPath))
            {
                k.SetValue("DisplayName", Product);
                k.SetValue("DisplayVersion", Version);
                k.SetValue("Publisher", Publisher);
                k.SetValue("InstallLocation", installDir);
                k.SetValue("DisplayIcon", launcherExe + ",0");
                k.SetValue("UninstallString", "\"" + uninstallerExe + "\"");
                k.SetValue("QuietUninstallString", "\"" + uninstallerExe + "\" /S");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                k.SetValue("EstimatedSize", (int)sizeKb, RegistryValueKind.DWord);
            }
        }

        public static void RemoveUninstallRecord()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(RegKeyPath, false); } catch { }
        }

        public static long DirSize(string dir)
        {
            long total = 0;
            try
            {
                foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try { total += new FileInfo(f).Length; } catch { }
                }
            }
            catch { }
            return total;
        }
    }
}
