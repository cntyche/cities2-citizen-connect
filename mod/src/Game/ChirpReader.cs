using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.RegularExpressions;
using Game.Triggers;
using SkylineDailyMod.Models;
using Unity.Entities;

namespace SkylineDailyMod.Game
{
    public sealed class ChirpReader
    {
        private readonly EntityManager em;
        private readonly EntityReader entities;
        private readonly NameResolver names;
        private readonly object ui;
        private readonly MethodInfo getMessage;
        public ChirpReader(World world, EntityReader entities, NameResolver names)
        {
            em = world.EntityManager; this.entities = entities; this.names = names;
            ui = world.GetExistingSystemManaged<global::Game.UI.InGame.ChirperUISystem>();
            getMessage = typeof(global::Game.UI.InGame.ChirperUISystem).GetMethod("GetMessageID", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        }
        public void Read(Entity entity, CaptureEnvelope capture)
        {
            var chirp = em.GetComponentData<Chirp>(entity);
            var source = capture.sessionId + ":chirp:" + entity.Index + ":" + entity.Version;
            string messageId = null, text = null;
            var related = new List<string>(); var linkNames = new List<string>();
            if (em.HasBuffer<ChirpEntity>(entity))
            {
                var links = em.GetBuffer<ChirpEntity>(entity, true);
                for (int i = 0; i < links.Length && i < 64; i++)
                {
                    var target = links[i].m_Entity;
                    var record = entities.Read(target, capture, 2);
                    if (record != null) related.Add(entities.Id(target));
                    var name = names.Resolve(target);
                    linkNames.Add((string)name["availability"] == "missing" ? null : (string)name["displayName"]);
                }
            }
            try
            {
                if (ui != null && getMessage != null) messageId = getMessage.Invoke(ui, new object[] { entity }) as string;
                text = names.Localize(messageId);
                if (text != null)
                {
                    for (int i = 0; i < linkNames.Count; i++) if (linkNames[i] != null) { text = text.Replace("{LINK_" + i + "}", linkNames[i]); text = text.Replace("{LINK_NAME_" + i + "}", linkNames[i]); }
                    text = Regex.Replace(text, @"<[^<>|]*\|([^<>]+)>", "$1");
                    if (Regex.IsMatch(text, @"\{[^}]+\}")) text = null;
                }
            }
            catch (Exception) { text = null; }
            entities.AdmitFamily(chirp.m_Sender, "chirp_author");
            var sender = entities.Read(chirp.m_Sender, capture);
            capture.sourceEventId = source;
            capture.events.Add(Dto.Map("sourceEventId", source, "sourceKind", "game_chirp", "senderId", sender == null ? null : entities.Id(chirp.m_Sender), "senderKind", entities.Kind(chirp.m_Sender) ?? "service_account", "senderName", names.Resolve(chirp.m_Sender)["displayName"], "createdFrame", chirp.m_CreationFrame, "detectedFrame", capture.frameEnd, "rawText", text, "textStatus", text == null ? "unresolved" : "resolved", "localizedMessageId", messageId, "linkNames", linkNames, "likes", chirp.m_Likes, "relatedSubjectIds", related));
            capture.quality["contextTiming"] = chirp.m_CreationFrame == capture.frameEnd ? "at_detection" : "nearest_observation";
        }
    }
}
