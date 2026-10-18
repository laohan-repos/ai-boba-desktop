using System;
using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Threading;

// Reads an isolated test queue, never claiming the production camera writer.
class CameraQueueProbe {
    static int Main(string[] args) {
        using (var mapping = MemoryMappedFile.OpenExisting(args[0]))
        using (var view = mapping.CreateViewAccessor()) {
            if (view.ReadInt32(8) != 2) return 2;
            int width = view.ReadInt32(28), height = view.ReadInt32(32);
            uint first = view.ReadUInt32(4);
            var timer = Stopwatch.StartNew();
            Thread.Sleep(1500);
            uint last = view.ReadUInt32(4);
            double fps = (last - first) / timer.Elapsed.TotalSeconds;
            int offset = view.ReadInt32(12 + (int)(last % 3) * 4) + 32;
            int y = view.ReadByte(offset + 10 * width + 10);
            int uv = offset + width * height + 5 * width + 10;
            int u = view.ReadByte(uv), v = view.ReadByte(uv + 1);
            Console.WriteLine("{\"width\":" + width + ",\"height\":" + height +
                ",\"fps\":" + fps.ToString(System.Globalization.CultureInfo.InvariantCulture) +
                ",\"interval\":" + view.ReadInt64(40) + ",\"yuv\":[" + y + "," + u + "," + v + "]}");
            return 0;
        }
    }
}
