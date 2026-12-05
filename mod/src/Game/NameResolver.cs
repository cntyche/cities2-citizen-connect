using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.RegularExpressions;
using Game.UI;
using SkylineDailyMod.Models;
using Unity.Entities;

namespace SkylineDailyMod.Game
{
    public sealed class NameResolver
    {
        private readonly NameSystem names;
        private readonly Dictionary<Entity, Dictionary<string, object>> cache = new Dictionary<Entity, Dictionary<string, object>>();
        private static readonly BindingFlags Fields = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
        private sealed class NameFields
        {
            public FieldInfo Id, Args, Kind;
            public NameFields(Type type) { Id = type.GetField("m_NameID", Fields); Args = type.GetField("m_NameArgs", Fields); Kind = type.GetField("m_NameType", Fields); }
        }
        private static readonly Dictionary<Type, NameFields> nameFields = new Dictionary<Type, NameFields>();
        private static readonly Dictionary<Type, PropertyInfo> dictionaryProperties = new Dictionary<Type, PropertyInfo>();
        private static readonly Dictionary<Type, MethodInfo> lookupMethods = new Dictionary<Type, MethodInfo>();
        private static readonly object reflectionLock = new object();
        public NameResolver(NameSystem names) { this.names = names; }
        public string Localize(string key)
        {
            if (string.IsNullOrWhiteSpace(key)) return null;
            try
            {
                var manager = global::Game.SceneFlow.GameManager.instance.localizationManager;
                PropertyInfo property;
                lock (reflectionLock) if (!dictionaryProperties.TryGetValue(manager.GetType(), out property)) dictionaryProperties[manager.GetType()] = property = manager.GetType().GetProperty("activeDictionary");
                var dictionary = property?.GetValue(manager, null); if (dictionary == null) return null;
                MethodInfo method;
                lock (reflectionLock) if (!lookupMethods.TryGetValue(dictionary.GetType(), out method)) lookupMethods[dictionary.GetType()] = method = dictionary.GetType().GetMethod("TryGetValue", new[] { typeof(string), typeof(string).MakeByRefType() });
                var arguments = new object[] { key, null };
                if (method != null && (bool)method.Invoke(dictionary, arguments)) return arguments[1] as string;
            }
            catch (Exception) { }
            return null;
        }
        public Dictionary<string, object> Resolve(Entity entity, bool checkChanges = true)
        {
            Dictionary<string, object> cached;
            if (cache.TryGetValue(entity, out cached))
            {
                if (!checkChanges || names == null) return new Dictionary<string, object>(cached);
                string custom;
                bool hasCustom = names.TryGetCustomName(entity, out custom) && !string.IsNullOrWhiteSpace(custom);
                if ((hasCustom ? custom : null) == (string)cached["customName"]) return new Dictionary<string, object>(cached);
            }
            var result = ResolveFresh(entity);
            cache[entity] = new Dictionary<string, object>(result);
            return result;
        }
        private Dictionary<string, object> ResolveFresh(Entity entity)
        {
            var result = Dto.Map("displayName", "名称待解析", "customName", null, "nameSource", "unresolved", "availability", "missing");
            if (names == null || entity == Entity.Null) return result;
            try
            {
                string custom;
                if (names.TryGetCustomName(entity, out custom) && !string.IsNullOrWhiteSpace(custom))
                { result["displayName"] = custom; result["customName"] = custom; result["nameSource"] = "custom"; result["availability"] = "available"; return result; }
                object name = names.GetName(entity, false);
                var type = name.GetType(); NameFields members;
                lock (reflectionLock) if (!nameFields.TryGetValue(type, out members)) nameFields[type] = members = new NameFields(type);
                var key = (members.Id?.GetValue(name) as string)?.Replace(" (copy)", "");
                var args = members.Args?.GetValue(name) as string[];
                var kind = members.Kind?.GetValue(name)?.ToString() ?? "";
                result["localizedNameId"] = key; result["nameArgs"] = args; result["rawNameType"] = kind;
                var text = kind.IndexOf("Custom", StringComparison.OrdinalIgnoreCase) >= 0 ? key : Localize(key);
                if (text != null && args != null)
                {
                    for (int i = 0; i + 1 < args.Length; i += 2) text = text.Replace("{" + args[i] + "}", Localize(args[i + 1]) ?? args[i + 1] ?? "");
                }
                if (text != null && !Regex.IsMatch(text, @"\{[^}]+\}"))
                { result["displayName"] = text; result["nameSource"] = args != null && args.Length > 0 ? "formatted" : "localized"; result["availability"] = "available"; }
                else
                {
                    var label = names.GetRenderedLabelName(entity);
                    if (!string.IsNullOrWhiteSpace(label) && label != key && !label.Contains("[")) { result["displayName"] = label; result["nameSource"] = "fallback"; result["availability"] = "partial"; }
                }
            }
            catch (Exception ex) { result["error"] = ex.GetType().Name; }
            return result;
        }
    }
}
