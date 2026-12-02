using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace OmniGate
{
    internal static class Launcher
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string mode = args.Length > 0 ? args[0].ToLowerInvariant() : "";
            Common.OverrideInstallDir(Path.GetDirectoryName(System.Windows.Forms.Application.ExecutablePath));
            TraceLog.Write("launcher: mode=" + mode + " dir=" + Common.InstallDir + " data=" + Common.DataDir);
            try
            {
                if (mode == "--stop" || mode == "/stop")
                {
                    Common.StopServer();
                    return 0;
                }
                if (mode == "--status")
                {
                    return Common.Healthy() ? 0 : 3;
                }
                if (!Common.Healthy())
                {
                    Common.StartServer();
                    if (!Common.WaitHealthy(45000))
                    {
                        MessageBox.Show(
                            "网关未能在 45 秒内启动。" + Environment.NewLine + Environment.NewLine +
                            "请检查日志：" + Environment.NewLine + Common.LogFile,
                            "OmniGate 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return 1;
                    }
                }
                if (mode != "--no-open") Common.OpenConsole();
                return 0;
            }
            catch (Exception ex)
            {
                try
                {
                    MessageBox.Show(ex.Message, "OmniGate 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                catch
                {
                }
                return 1;
            }
        }
    }
}