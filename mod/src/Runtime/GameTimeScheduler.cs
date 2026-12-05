using System;

namespace SkylineDailyMod.Runtime
{
    public sealed class ScheduleDecision
    {
        public bool City, HalfDay, Directory, Rollback;
        public int MissingHours;
    }
    public sealed class GameTimeScheduler
    {
        private DateTime? last;
        private long frame;
        private long hour = -1, half = -1, day = -1;
        public ScheduleDecision Observe(DateTime time, long currentFrame, int cityHours = 1, int companyHours = 12, int directoryDays = 1, int daysPerYear = 365)
        {
            bool rollback = last.HasValue && (time < last.Value || currentFrame < frame);
            if (rollback) hour = half = day = -1;
            // The game encodes a simulated year with e.g. 12 days into January.
            // Avoid counting the unused Gregorian months as missing simulation hours.
            long d = (long)time.Year * daysPerYear + time.DayOfYear - 1;
            long h = d * 24 + time.Hour;
            var decision = new ScheduleDecision { Rollback = rollback, City = hour < 0 || h / cityHours > hour / cityHours, HalfDay = half < 0 || h / companyHours > half / companyHours, Directory = day < 0 || d / directoryDays > day / directoryDays, MissingHours = hour < 0 ? 0 : (int)Math.Max(0, h - hour - 1) };
            if (decision.City) hour = h;
            if (decision.HalfDay) half = h;
            if (decision.Directory) day = d;
            last = time; frame = currentFrame;
            return decision;
        }
    }
}
