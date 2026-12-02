using System;
using System.IO;
using System.Text;

namespace OmniGate
{
    /// <summary>
    /// 极简诊断日志。优先写到可执行文件所在目录（安装目录），
    /// 其次 %TEMP%；两者都不可写时静默放弃——绝不因为写日志而让安装失败。
    /// </summary>
    internal static class TraceLog
    {
        private static readonly object Sync = new object();
        private static string resolved;

        internal static string LogPath
        {
            get
            {
                if (resolved != null) return resolved;
                string[] cands = new string[]
                {
                    Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "install-trace.log"),
                    Path.Combine(Path.GetTempPath(), "omnigate-setup-trace.log")
                };
                foreach (string c in cands)
                {
                    try
                    {
                        string dir = Path.GetDirectoryName(c);
                        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                        File.AppendAllText(c, "", Encoding.UTF8);
                        resolved = c;
                        return resolved;
                    }
                    catch
                    {
                    }
                }
                resolved = cands[cands.Length - 1];
                return resolved;
            }
        }

        internal static void Write(string message)
        {
            try
            {
                lock (Sync)
                {
                    File.AppendAllText(LogPath, DateTime.Now.ToString("HH:mm:ss.fff") + "  " + message + Environment.NewLine, Encoding.UTF8);
                }
            }
            catch
            {
            }
        }
    }
}
