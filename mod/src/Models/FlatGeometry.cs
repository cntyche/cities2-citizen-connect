using System;
using System.Collections.Generic;

namespace SkylineDailyMod.Models
{
    public static class FlatGeometry
    {
        // Same tie rule as the existing v3 -> v6 JavaScript normalizer.
        public static double Round(double value) { return Math.Floor(value * 10 + .5) / 10; }
        public static void Add(List<double> points, double x, double z) { points.Add(Round(x)); points.Add(Round(z)); }
    }
}
