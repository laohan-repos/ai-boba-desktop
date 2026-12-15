using System;
using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Threading;

// Reads an isolated test queue, never claiming the production camera writer.
class CameraQueueProbe {
    // Mirror native/BobaFrames.h so that the GPU test also checks the wire format.
    const int Magic = 0x31424f42, Header = 64, FrameBytes = 2560 * 1440 * 3 / 2;
    const int MaxSequence = 2147483646;

    static int Main(string[] args) {
        if (args.Length != 1 || !args[0].StartsWith("Vomate.Camera.Test.", StringComparison.Ordinal))
            return 1;
        using (var mapping = MemoryMappedFile.OpenExisting(args[0], MemoryMappedFileRights.Read))
        using (var view = mapping.CreateViewAccessor(0, Header + 3 * FrameBytes, MemoryMappedFileAccess.Read)) {
            if (view.ReadInt32(0) != Magic) return 2;
            int width = view.ReadInt32(8), height = view.ReadInt32(12);
            int edge = Math.Min(width, height);
            if (!(edge == 720 || edge == 1080 || edge == 1440) || Math.Max(width, height) != edge * 16 / 9) return 2;
            int first = view.ReadInt32(4);
            var timer = Stopwatch.StartNew();
            Thread.Sleep(1500);
            int last = view.ReadInt32(4);
            if (first <= 0 || first > MaxSequence || last <= 0 || last > MaxSequence) return 2;
            double fps = (last >= first ? last - first : MaxSequence - first + last) / timer.Elapsed.TotalSeconds;
            int stamp = 20 + last % 3 * 4;
            if (view.ReadInt32(stamp) != last) return 3;
            Thread.MemoryBarrier();
            int offset = Header + last % 3 * FrameBytes;
            int y = view.ReadByte(offset + 10 * width + 10);
            int uv = offset + width * height + 5 * width + 10;
            int u = view.ReadByte(uv), v = view.ReadByte(uv + 1);
            Thread.MemoryBarrier();
            if (view.ReadInt32(stamp) != last || view.ReadInt32(0) != Magic) return 3;
            Console.WriteLine("{\"width\":" + width + ",\"height\":" + height +
                ",\"fps\":" + fps.ToString(System.Globalization.CultureInfo.InvariantCulture) +
                ",\"interval\":" + view.ReadInt32(16) + ",\"yuv\":[" + y + "," + u + "," + v + "]}");
            return 0;
        }
    }
}
