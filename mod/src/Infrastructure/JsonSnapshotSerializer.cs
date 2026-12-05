using System.IO;
using System.Runtime.Serialization.Json;
using System.Text;
using SkylineDailyMod.Models;

namespace SkylineDailyMod.Infrastructure
{
    public sealed class JsonSnapshotSerializer
    {
        private readonly DataContractJsonSerializer serializer = new DataContractJsonSerializer(typeof(Snapshot));

        public string Serialize(Snapshot snapshot)
        {
            using (var stream = new MemoryStream())
            {
                serializer.WriteObject(stream, snapshot);
                return Encoding.UTF8.GetString(stream.ToArray());
            }
        }
    }
}
