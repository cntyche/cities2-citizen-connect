namespace SkylineDailyMod.Runtime
{
    // Query identity is the aggregate, component identity is a member edge.
    // Inspecting an aggregate with no Road (including an empty one) must finish;
    // a non-road first member says nothing about the remaining members.
    public sealed class RoadScanProbe
    {
        public int Offset { get; private set; }
        public bool Street { get; private set; }
        public bool Complete(int count) { return Street || Offset >= count; }
        public void Observe(bool hasRoad) { Offset++; Street |= hasRoad; }
        public void Reset() { Offset = 0; Street = false; }
    }
}
