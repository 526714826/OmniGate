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
        // 产品显示名（2026-12 由 Gate33 改为 Gate33）。
        // 改这一处 = 安装目录、数据目录、exe 名、快捷方式名、注册表项一起走。
        // 注意：namespace 仍是 Gate33（内部符号，用户不可见），无需跟改。
        public const string Product = "Gate33";
        public const string Version = "0.9.3";
        public const string Publisher = "看月亮的三十三";

        // 旧品牌名：仅用于一次性数据迁移探测，不要用于新路径。
        public const string LegacyProduct = "OmniGate";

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
        /// 用户数据目录：默认 %LOCALAPPDATA%\Gate33；不可写时回退到 &lt;安装目录&gt;\data，
        /// 这样受限账户、便携版或只读环境的安装也能正常起服务。
        /// 首次从 Gate33 升级时自动搬迁旧数据（只复制，不改旧目录内容）。
        /// </summary>
        public static string DataDir
        {
            get
            {
                if (dataDirResolved != null) return dataDirResolved;
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string preferred = Path.Combine(localAppData, Product);
                string fallback = Path.Combine(InstallDir, "data");

                TryMigrateLegacyData(localAppData, preferred);

                if (CanWrite(preferred)) dataDirResolved = preferred;
                else if (CanWrite(fallback)) dataDirResolved = fallback;
                else dataDirResolved = preferred;
                return dataDirResolved;
            }
        }

        /// <summary>
        /// 一次性数据迁移：%LOCALAPPDATA%\Gate33 -> %LOCALAPPDATA%\Gate33。
        ///
        /// 安全约束（任一不满足即跳过，宁可让用户手动处理）：
        ///   1. 旧目录存在且确实有文件
        ///   2. 新目录不存在，或存在但为空（没有用户数据）
        ///   3. 只复制不删除；失败不写标记，下次启动会重试
        ///
        /// 幂等：成功后在旧目录写 .migrated-to-gate33 标记。
        /// </summary>
        public static void TryMigrateLegacyData(string localAppData, string newDir)
        {
            try
            {
                string oldDir = Path.Combine(localAppData, LegacyProduct);
                if (!Directory.Exists(oldDir)) return;

                string marker = Path.Combine(oldDir, ".migrated-to-gate33");
                if (File.Exists(marker)) return;

                string[] oldEntries = Directory.GetFileSystemEntries(oldDir);
                if (oldEntries.Length == 0) return;

                if (Directory.Exists(newDir))
                {
                    int real = 0;
                    foreach (var e in Directory.GetFileSystemEntries(newDir))
                    {
                        if (Path.GetFileName(e) == ".migrated-to-gate33") continue;
                        real++;
                    }
                    if (real > 0) return;   // 新目录已有数据，绝不覆盖
                }

                Directory.CreateDirectory(newDir);

                int copied = 0;
                foreach (var src in Directory.GetFiles(oldDir))
                {
                    string name = Path.GetFileName(src);
                    if (name == ".migrated-to-gate33") continue;
                    try { File.Copy(src, Path.Combine(newDir, name), false); copied++; }
                    catch { }
                }
                foreach (var sub in Directory.GetDirectories(oldDir))
                {
                    try { CopyDir(sub, Path.Combine(newDir, Path.GetFileName(sub))); copied++; }
                    catch { }
                }

                if (copied > 0)
                {
                    try
                    {
                        File.WriteAllText(marker,
                            "migrated to " + newDir + " at " + DateTime.Now.ToString("o") +
                            Environment.NewLine + "entries=" + copied);
                    }
                    catch { }
                    try { TraceLog.Write("migrated legacy data: " + copied + " entries -> " + newDir); }
                    catch { }
                }
            }
            catch
            {
                // 迁移是增强能力，任何异常都不能阻止服务启动
            }
        }

        private static void CopyDir(string src, string dst)
        {
            Directory.CreateDirectory(dst);
            foreach (var f in Directory.GetFiles(src))
            {
                File.Copy(f, Path.Combine(dst, Path.GetFileName(f)), false);
            }
            foreach (var d in Directory.GetDirectories(src))
            {
                CopyDir(d, Path.Combine(dst, Path.GetFileName(d)));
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
