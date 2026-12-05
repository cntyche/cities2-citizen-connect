using System;
using System.IO;
using System.Text;
using Newtonsoft.Json;

namespace SkylineDailyMod.Infrastructure
{
    public static class JsonSize
    {
        private sealed class Counter : Stream
        {
            public long Bytes;
            public override void Write(byte[] buffer, int offset, int count) { Bytes += count; }
            public override bool CanRead { get { return false; } }
            public override bool CanSeek { get { return false; } }
            public override bool CanWrite { get { return true; } }
            public override long Length { get { return Bytes; } }
            public override long Position { get { return Bytes; } set { throw new NotSupportedException(); } }
            public override void Flush() { }
            public override int Read(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
            public override long Seek(long offset, SeekOrigin origin) { throw new NotSupportedException(); }
            public override void SetLength(long value) { throw new NotSupportedException(); }
        }
        // Exact bytes with the sender's serializer/UTF-8 settings, without
        // materializing a JSON string or byte array. Called once per new record.
        public static long Estimate(object value)
        {
            var output = new Counter();
            using (var text = new StreamWriter(output, new UTF8Encoding(false), 1024, true))
            using (var json = new JsonTextWriter(text)) JsonSerializer.CreateDefault().Serialize(json, value);
            return output.Bytes;
        }
    }
}
