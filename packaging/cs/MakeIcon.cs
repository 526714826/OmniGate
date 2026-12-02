using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace OmniGate
{
    internal static class MakeIcon
    {
        private static int Main(string[] args)
        {
            string outPath = args.Length > 0 ? args[0] : "icon.ico";
            int size = 256;
            using (Bitmap bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);

                    Rectangle rect = new Rectangle(8, 8, size - 16, size - 16);
                    using (GraphicsPath path = Rounded(rect, 52))
                    {
                        using (LinearGradientBrush brush = new LinearGradientBrush(rect, Color.FromArgb(124, 58, 237), Color.FromArgb(49, 16, 116), 45f))
                        {
                            g.FillPath(brush, path);
                        }
                    }

                    using (Font font = new Font("Segoe UI", 96F, FontStyle.Bold, GraphicsUnit.Pixel))
                    {
                        StringFormat fmt = new StringFormat();
                        fmt.Alignment = StringAlignment.Center;
                        fmt.LineAlignment = StringAlignment.Center;
                        RectangleF area = new RectangleF(0, 6, size, size);
                        g.DrawString("OG", font, Brushes.White, area, fmt);
                    }

                    using (Pen pen = new Pen(Color.FromArgb(60, 255, 255, 255), 6f))
                    {
                        g.DrawEllipse(pen, 18, 18, size - 36, size - 36);
                    }
                }

                byte[] png;
                using (MemoryStream ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    png = ms.ToArray();
                }

                using (FileStream fs = new FileStream(outPath, FileMode.Create, FileAccess.Write))
                {
                    BinaryWriter w = new BinaryWriter(fs);
                    w.Write((short)0);
                    w.Write((short)1);
                    w.Write((short)1);
                    w.Write((byte)0);
                    w.Write((byte)0);
                    w.Write((byte)0);
                    w.Write((byte)0);
                    w.Write((short)1);
                    w.Write((short)32);
                    w.Write(png.Length);
                    w.Write(22);
                    w.Write(png);
                    w.Flush();
                }
            }
            Console.WriteLine("icon written: " + outPath);
            return 0;
        }

        private static GraphicsPath Rounded(Rectangle r, int radius)
        {
            GraphicsPath p = new GraphicsPath();
            int d = radius * 2;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
    }
}
