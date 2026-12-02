using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace OmniGate
{
    internal static class Uninstaller
    {
        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = false;
            bool forceKeepData = false;
            string dirArg = null;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].ToLowerInvariant();
                if (a == "/s" || a == "--silent") silent = true;
                if (a == "/keepdata") forceKeepData = true;
                if (a.StartsWith("--dir=")) dirArg = args[i].Substring(6);
            }

            string rootDir = string.IsNullOrEmpty(dirArg) ? Path.GetDirectoryName(Application.ExecutablePath) : dirArg;
            Common.OverrideInstallDir(rootDir);
            TraceLog.Write("uninstall: root=" + rootDir + " silent=" + silent + " keepData=" + forceKeepData);
            bool keepData = true;

            if (!silent)
            {
                Form form = new Form();
                form.Text = "卸载 OmniGate";
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = FormStartPosition.CenterScreen;
                form.MaximizeBox = false;
                form.MinimizeBox = false;
                form.ClientSize = new Size(460, 220);
                form.BackColor = Color.White;

                Label title = new Label();
                title.Text = "卸载 OmniGate";
                title.Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Bold);
                title.ForeColor = Color.FromArgb(76, 29, 149);
                title.SetBounds(20, 18, 400, 30);
                form.Controls.Add(title);

                Label info = new Label();
                info.Text = "程序目录：" + rootDir + Environment.NewLine +
                    "配置与调用记录：" + Common.DataDir;
                info.ForeColor = Color.FromArgb(90, 90, 100);
                info.SetBounds(20, 54, 420, 44);
                form.Controls.Add(info);

                CheckBox keep = new CheckBox();
                keep.Text = "保留配置与调用记录（下次安装可继续使用）";
                keep.Checked = true;
                keep.SetBounds(20, 104, 420, 24);
                form.Controls.Add(keep);

                Button ok = new Button();
                ok.Text = "卸载";
                ok.SetBounds(250, 160, 90, 32);
                ok.BackColor = Color.FromArgb(220, 38, 38);
                ok.ForeColor = Color.White;
                ok.FlatStyle = FlatStyle.Flat;
                ok.FlatAppearance.BorderSize = 0;
                ok.Click += delegate
                {
                    keepData = keep.Checked;
                    form.Tag = "ok";
                    form.Close();
                };
                form.Controls.Add(ok);

                Button cancel = new Button();
                cancel.Text = "取消";
                cancel.SetBounds(350, 160, 90, 32);
                cancel.Click += delegate { form.Close(); };
                form.Controls.Add(cancel);

                Application.EnableVisualStyles();
                Application.Run(form);
                if (form.Tag == null || (string)form.Tag != "ok") return 0;
            }
            else if (forceKeepData)
            {
                keepData = true;
            }

            try
            {
                Common.StopServer();
                try { if (File.Exists(Common.DesktopLink)) File.Delete(Common.DesktopLink); } catch { }
                try { if (Directory.Exists(Common.StartMenuDir)) Directory.Delete(Common.StartMenuDir, true); } catch { }
                Common.RemoveUninstallRecord();
                if (!keepData)
                {
                    try { if (Directory.Exists(Common.DataDir)) Directory.Delete(Common.DataDir, true); } catch { }
                }
            }
            catch
            {
            }

            string cmd = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = cmd;
            psi.Arguments = "/c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + rootDir + "\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            try { Process.Start(psi); } catch { }

            if (!silent)
            {
                MessageBox.Show("OmniGate 已卸载。" + Environment.NewLine +
                    (keepData ? "配置与调用记录已保留在：" + Common.DataDir : "配置与调用记录已删除。"),
                    "卸载完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            return 0;
        }
    }
}