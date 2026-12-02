using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Windows.Forms;

namespace OmniGate
{
    internal static class Installer
    {
        private static Form form;
        private static TextBox dirBox;
        private static CheckBox deskBox;
        private static CheckBox startBox;
        private static ProgressBar bar;
        private static Label status;
        private static Button installBtn;
        private static Button cancelBtn;

        [STAThread]
        private static int Main(string[] args)
        {
            TraceLog.Write("boot: args=" + string.Join(" ", args) + " clr=" + Environment.Version + " os=" + Environment.OSVersion);
            bool silent = false;
            string forceDir = null;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].ToLowerInvariant();
                if (a == "/s" || a == "--silent" || a == "/silent") silent = true;
                if (a == "/d" && i + 1 < args.Length) forceDir = args[i + 1];
                if (a == "--dir" && i + 1 < args.Length) forceDir = args[i + 1];
                if (a == "--dir=" && i + 1 < args.Length) forceDir = args[i + 1];
                if (a.StartsWith("--dir=") && args[i].Length > 6) forceDir = args[i].Substring(6);
            }
            if (string.IsNullOrEmpty(forceDir)) forceDir = Environment.GetEnvironmentVariable("OMNIGATE_INSTALL_DIR");
            if (!string.IsNullOrEmpty(forceDir))
            {
                forceDir = forceDir.Trim().Trim('"');
                if (!Path.IsPathRooted(forceDir)) forceDir = Path.GetFullPath(forceDir);
            }

            TraceLog.Write("silent=" + silent + " dir=" + (forceDir == null ? "(default)" : forceDir));
            TraceLog.Write("resolved=" + Common.InstallDir + " shellLocalAppData=" + Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) + " envLocalAppData=" + Environment.GetEnvironmentVariable("LOCALAPPDATA"));
            if (silent)
            {
                try
                {
                    TraceLog.Write("install: begin");
                    Install(forceDir, true, true, false, delegate(string m, int p) { TraceLog.Write("install: " + m + " (" + p + "%)"); });
                    TraceLog.Write("install: done");
                    return 0;
                }
                catch (Exception ex)
                {
                    TraceLog.Write("install: FAILED " + ex);
                    try { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "setup-error.log"), ex.ToString(), Encoding.UTF8); } catch { }
                    try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "omnigate-setup-error.log"), ex.ToString()); } catch { }
                    return 1;
                }
            }

            Application.EnableVisualStyles();
            BuildUi(forceDir);
            Application.Run(form);
            return 0;
        }

        private static void BuildUi(string forceDir)
        {
            form = new Form();
            form.Text = "OmniGate 安装程序 " + Common.Version;
            form.StartPosition = FormStartPosition.CenterScreen;
            form.FormBorderStyle = FormBorderStyle.FixedSingle;
            form.MaximizeBox = false;
            form.ClientSize = new Size(560, 330);
            form.BackColor = Color.White;

            Label title = new Label();
            title.Text = "OmniGate · 本地 AI 模型网关";
            title.Font = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(76, 29, 149);
            title.SetBounds(24, 20, 500, 34);
            form.Controls.Add(title);

            Label sub = new Label();
            sub.Text = "装到当前用户目录，不需要管理员权限；已装过会覆盖升级（配置与调用记录保留）。";
            sub.ForeColor = Color.FromArgb(90, 90, 100);
            sub.SetBounds(24, 56, 510, 22);
            form.Controls.Add(sub);

            Label pathLabel = new Label();
            pathLabel.Text = "安装位置";
            pathLabel.SetBounds(24, 92, 80, 22);
            form.Controls.Add(pathLabel);

            dirBox = new TextBox();
            dirBox.SetBounds(24, 114, 400, 26);
            dirBox.Text = forceDir != null ? forceDir : Common.InstallDir;
            form.Controls.Add(dirBox);

            Button browse = new Button();
            browse.Text = "浏览…";
            browse.SetBounds(432, 113, 100, 26);
            browse.Click += delegate
            {
                FolderBrowserDialog dlg = new FolderBrowserDialog();
                dlg.Description = "选择安装目录";
                dlg.SelectedPath = dirBox.Text;
                if (dlg.ShowDialog() == DialogResult.OK) dirBox.Text = Path.Combine(dlg.SelectedPath, "OmniGate");
            };
            form.Controls.Add(browse);

            deskBox = new CheckBox();
            deskBox.Text = "创建桌面快捷方式";
            deskBox.Checked = true;
            deskBox.SetBounds(24, 152, 220, 24);
            form.Controls.Add(deskBox);

            startBox = new CheckBox();
            startBox.Text = "安装完成后立即启动";
            startBox.Checked = true;
            startBox.SetBounds(250, 152, 220, 24);
            form.Controls.Add(startBox);

            bar = new ProgressBar();
            bar.SetBounds(24, 190, 512, 16);
            bar.Minimum = 0;
            bar.Maximum = 100;
            form.Controls.Add(bar);

            status = new Label();
            status.Text = "准备就绪";
            status.ForeColor = Color.FromArgb(90, 90, 100);
            status.SetBounds(24, 212, 512, 40);
            form.Controls.Add(status);

            installBtn = new Button();
            installBtn.Text = "开始安装";
            installBtn.SetBounds(336, 264, 96, 34);
            installBtn.BackColor = Color.FromArgb(124, 58, 237);
            installBtn.ForeColor = Color.White;
            installBtn.FlatStyle = FlatStyle.Flat;
            installBtn.FlatAppearance.BorderSize = 0;
            installBtn.Click += delegate { DoInstall(); };
            form.Controls.Add(installBtn);

            cancelBtn = new Button();
            cancelBtn.Text = "取消";
            cancelBtn.SetBounds(440, 264, 96, 34);
            cancelBtn.Click += delegate { form.Close(); };
            form.Controls.Add(cancelBtn);

            Label foot = new Label();
            foot.Text = "开源 · 零依赖 · 只监听 127.0.0.1 · 不破解、不共享账号";
            foot.ForeColor = Color.FromArgb(140, 140, 150);
            foot.SetBounds(24, 300, 400, 20);
            form.Controls.Add(foot);
        }

        private static void DoInstall()
        {
            installBtn.Enabled = false;
            cancelBtn.Enabled = false;
            try
            {
                string dir = dirBox.Text.Trim();
                Install(dir, deskBox.Checked, true, startBox.Checked, delegate(string msg, int pct)
                {
                    status.Text = msg;
                    bar.Value = Math.Max(0, Math.Min(100, pct));
                    Application.DoEvents();
                });
                status.Text = "安装完成";
                installBtn.Text = "完成";
                installBtn.Enabled = true;
                installBtn.Click += delegate { form.Close(); };
            }
            catch (Exception ex)
            {
                status.Text = "安装失败：" + ex.Message;
                installBtn.Enabled = true;
                cancelBtn.Enabled = true;
                TraceLog.Write("install(gui): FAILED " + ex);
                MessageBox.Show("安装失败：\r\n\r\n" + ex.Message + "\r\n\r\n诊断日志：" + TraceLog.LogPath, "安装失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        internal delegate void Progress(string message, int pct);

        private static void Install(string targetDir, bool desktop, bool startMenu, bool launchAfter, Progress progress)
        {
            if (progress == null) progress = delegate(string m, int p) { };
            System.Collections.Generic.List<string> warnings = new System.Collections.Generic.List<string>();
            targetDir = string.IsNullOrEmpty(targetDir) ? Common.InstallDir : targetDir;
            Common.OverrideInstallDir(targetDir);
            try
            {
                Directory.CreateDirectory(targetDir);
            }
            catch (Exception ex)
            {
                throw new InvalidOperationException(
                    "目标目录不可写：" + targetDir + "\r\n\r\n" +
                    "常见原因：安装包被 Windows 标记为低完整性（从受限目录复制/下载），或该目录被安全软件保护。\r\n" +
                    "请把安装包复制到桌面后再运行，或点“浏览…”换一个目录。\r\n\r\n" +
                    "原始错误：" + ex.Message, ex);
            }

            progress("正在解压程序文件（内置 Node 运行时）…", 5);
            string payload = Path.Combine(targetDir, ".omnigate-payload-" + Process.GetCurrentProcess().Id + ".zip");
            using (Stream s = typeof(Installer).Assembly.GetManifestResourceStream("payload.zip"))
            {
                if (s == null) throw new InvalidOperationException("安装包损坏：缺少内嵌 payload");
                using (FileStream fs = new FileStream(payload, FileMode.Create, FileAccess.Write))
                {
                    byte[] buf = new byte[81920];
                    int n;
                    while ((n = s.Read(buf, 0, buf.Length)) > 0) fs.Write(buf, 0, n);
                }
            }

            string appRoot = Path.Combine(targetDir, "app");
            int entries = CountEntries(payload);
            int done = 0;
            using (ZipArchive zip = ZipFile.OpenRead(payload))
            {
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    string dest = Path.Combine(targetDir, rel);
                    if (entry.Name.Length == 0)
                    {
                        Directory.CreateDirectory(dest);
                    }
                    else
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        entry.ExtractToFile(dest, true);
                    }
                    done++;
                    if (done % 25 == 0 || done == entries)
                    {
                        progress("正在解压程序文件… " + done + "/" + entries, 5 + (int)(70.0 * done / Math.Max(1, entries)));
                    }
                }
            }
            try { File.Delete(payload); } catch { }

            progress("正在创建快捷方式…", 82);
            string launcherExe = Path.Combine(targetDir, "OmniGate.exe");
            string uninstallerExe = Path.Combine(targetDir, "uninstall.exe");
            if (File.Exists(launcherExe))
            {
                if (desktop)
                {
                    try { Common.CreateShortcut(Common.DesktopLink, launcherExe, "", targetDir, launcherExe, "OmniGate 本地 AI 模型网关"); }
                    catch (Exception ex) { warnings.Add("桌面快捷方式跳过：" + ex.Message); }
                }
                if (startMenu)
                {
                    try { Common.CreateShortcut(Common.StartMenuLink, launcherExe, "", targetDir, launcherExe, "OmniGate 本地 AI 模型网关"); }
                    catch (Exception ex) { warnings.Add("开始菜单快捷方式跳过：" + ex.Message); }
                }
            }

            progress("正在写入卸载信息…", 90);
            long sizeKb = Common.DirSize(targetDir) / 1024;
            try { Common.WriteUninstallRecord(targetDir, sizeKb, launcherExe, uninstallerExe); }
            catch (Exception ex) { warnings.Add("卸载登记跳过（不影响使用）：" + ex.Message); }

            if (launchAfter)
            {
                progress("正在启动 OmniGate…", 96);
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = Path.Combine(targetDir, "OmniGate.exe");
                    psi.WorkingDirectory = targetDir;
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                }
                catch
                {
                }
            }
            if (warnings.Count > 0)
            {
                try
                {
                    string logFile = Path.Combine(targetDir, "install-warnings.log");
                    File.WriteAllText(logFile, string.Join(Environment.NewLine, warnings.ToArray()), Encoding.UTF8);
                }
                catch { }
                foreach (string w in warnings) TraceLog.Write("warn: " + w);
            }
            progress("安装完成", 100);
        }

        private static int CountEntries(string zipPath)
        {
            try
            {
                using (ZipArchive zip = ZipFile.OpenRead(zipPath)) return zip.Entries.Count;
            }
            catch
            {
                return 1;
            }
        }
    }
}