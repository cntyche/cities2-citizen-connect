namespace SkylineDailyMod.Abstractions
{
    public interface ILog
    {
        void Info(string message);
        void Warn(string message);
        void Error(string message, System.Exception exception = null);
    }
}
