using System.Collections.Generic;

namespace SkylineDailyMod.Models
{
    public static class TenancyRecord
    {
        public static Dictionary<string, object> Create(string session, int index, int version, Dictionary<string, object> name, long frame, long start, int expected, int renters, int households, decimal rent, bool complete)
        {
            return Dto.Map("subjectId", session + ":" + index + ":" + version, "entityRef", Dto.Map("sessionId", session, "index", index, "version", version), "name", name, "observedFrame", frame, "scanStartFrame", start, "tenantCount", expected, "renterCount", complete ? (object)renters : null, "households", complete ? (object)households : null, "rent", complete ? Dto.Exact(rent) : null, "complete", complete);
        }
    }
}
