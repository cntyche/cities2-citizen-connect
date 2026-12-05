using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using Newtonsoft.Json;

namespace SkylineDailyMod.Infrastructure
{
    public sealed class BodyLimitException : IOException
    {
        public BodyLimitException() : base("gzip DTO exceeds 1 MiB protocol limit") { }
    }
    public static class GzipJson
    {
        public const int MaxBytes = 1048576;
        private sealed class BoundedStream : MemoryStream
        {
            public override void Write(byte[] buffer, int offset, int count)
            { if (Length + count > MaxBytes) throw new BodyLimitException(); base.Write(buffer, offset, count); }
            public override void WriteByte(byte value)
            { if (Length + 1 > MaxBytes) throw new BodyLimitException(); base.WriteByte(value); }
        }
        // No full UTF-16 JSON or uncompressed UTF-8 body is ever materialized.
        // The same bounded compressed buffer can be rewound on an HTTP retry.
        public static MemoryStream Serialize(object value)
        {
            var output = new BoundedStream();
            try
            {
                using (var gzip = new GZipStream(output, CompressionLevel.Fastest, true))
                using (var text = new StreamWriter(gzip, new UTF8Encoding(false), 4096, true))
                using (var json = new JsonTextWriter(text)) JsonSerializer.CreateDefault().Serialize(json, value);
                output.Position = 0; return output;
            }
            catch { output.Dispose(); throw; }
        }
    }
}
