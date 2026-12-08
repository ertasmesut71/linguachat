import { useEffect, useRef, useMemo, useState, useCallback } from "react";
import { useChatStore } from "../../store/chatStore";
import { useAuthStore } from "../../store/authStore";
import { getLanguage } from "../../lib/constants";
import Avatar from "../ui/Avatar";
import MessageBubble from "./MessageBubble";
import MessageInput from "./MessageInput";
import TypingIndicator from "./TypingIndicator";
import ChatSettings from "./ChatSettings";
import VoiceRecorder from "./VoiceRecorder";
import LiveVoice from "./LiveVoice";
import { useCallStore } from "../../store/callStore";
import MediaUpload from "./MediaUpload";
import SearchPanel from "./SearchPanel";
import SummaryPanel from "./SummaryPanel";
import DocChatPanel from "./DocChatPanel";
import PlusPromo, { useIsPlus } from "../PlusPromo";
import { ArrowLeft, Globe, Phone, Search, Paperclip, Sparkles, Pin, Star, Trash2, X, ChevronDown, Lock, Settings, MoreVertical } from "lucide-react";
import { useT } from "../../i18n";

function fmtStatus(u, s, t) {
  if (!u) return "";
  if (s === "online") return t("chat.online");
  if (s === "away") return t("chat.away");
  if (u.lastSeenAt) {
    const ms = Date.now() - new Date(u.lastSeenAt);
    if (ms < 60000) return t("chat.justNow");
    if (ms < 3600000) return t("chat.minutesAgo", { count: Math.floor(ms / 60000) });
    return new Date(u.lastSeenAt).toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" });
  }
  return t("chat.offline");
}

function groupByDate(msgs) {
  const g = []; let last = null;
  for (const m of msgs) {
    const d = new Date(m.createdAt).toLocaleDateString();
    if (d !== last) { g.push({ type: "date", ts: m.createdAt }); last = d; }
    g.push({ type: "msg", message: m });
  }
  return g;
}

function dateLabel(ts, t) {
  const d = new Date(ts);
  const days = Math.floor((Date.now() - d) / 864e5);
  if (days === 0) return t("chat.today");
  if (days === 1) return t("chats.yesterday");
  return d.toLocaleDateString(t.locale, { weekday: "long", month: "long", day: "numeric" });
}

export default function ChatView({ onBack }) {
  const t = useT();
  const me = useAuthStore((s) => s.user);
  const {
    activeChatId, getActiveChat, getChatMessages, getTypingUsers,
    onlineUsers, isLoadingMessages, fetchMessages, getMySettingsForChat,
    sendVoiceMessage, sendMessage, liveVoiceActive, setLiveVoiceActive,
    fetchStarredIds, fetchPinnedMessages, pinnedMessages,
    selectionMode, selectedMessageIds, exitSelectionMode, bulkAction,
    highlightMessage, getChatTheme,
  } = useChatStore();
  const { call: currentCall, startCall, hangup } = useCallStore();
  const inCallHere = currentCall?.status === "active" && currentCall.chatId === activeChatId;

  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkResult, setBulkResult] = useState(null); // { allSucceeded, anySucceeded, counts }
  const messageRefs = useRef({});

  // Right-panel routing — mutually exclusive.
  // rightPanel can be: null | "settings" | "search" | "summary" | "docChat"
  const [rightPanel, setRightPanel] = useState(null);
  // Plus-only panels (chat summary, document AI): free users get the promo, no request.
  const isPlus = useIsPlus();
  const [showPlusPromo, setShowPlusPromo] = useState(false);
  const [docChatFile, setDocChatFile] = useState(null); // { fileId, originalName, kindHint }

  const [showVoiceRec, setShowVoiceRec] = useState(false);
  const [showMedia, setShowMedia] = useState(false);
  const [showMore, setShowMore] = useState(false); // "⋮" menu, narrow screens only
  const endRef = useRef(null);
  const prevCount = useRef(0);

  const chat = getActiveChat();
  const messages = getChatMessages();
  const typingIds = getTypingUsers(activeChatId);
  const mySettings = getMySettingsForChat(activeChatId);

  useEffect(() => {
    // Reset panels when switching chats
    setRightPanel(null);
    setDocChatFile(null);
    setShowMedia(false);
    setShowMore(false);
    setPinnedExpanded(false);
    setBulkResult(null);
    if (activeChatId) {
      fetchStarredIds(activeChatId);
      fetchPinnedMessages(activeChatId);
    }
  }, [activeChatId]);

  const other = useMemo(() => chat?.members?.find((m) => m.userId !== me?.id), [chat, me]);
  const otherUser = other?.user;
  const otherStatus = otherUser ? onlineUsers[otherUser.id] || otherUser.status : "offline";
  const typingNames = useMemo(() =>
    typingIds.filter((id) => id !== me?.id)
      .map((id) => chat?.members?.find((m) => m.userId === id)?.user?.displayName?.split(" ")[0] || t("chat.someone")),
    [typingIds, me, chat, t]
  );
  const grouped = useMemo(() => groupByDate(messages), [messages]);

  useEffect(() => { if (messages.length > prevCount.current) endRef.current?.scrollIntoView({ behavior: "smooth" }); prevCount.current = messages.length; }, [messages.length]);
  useEffect(() => { if (messages.length > 0) endRef.current?.scrollIntoView({ behavior: "auto" }); }, [activeChatId]);
  const handleScroll = (e) => { if (e.target.scrollTop === 0 && messages.length > 0 && !isLoadingMessages) fetchMessages(activeChatId, messages[0]?.createdAt); };

  const handleVoiceSend = ({ audioBase64, mimeType, duration }) => { setShowVoiceRec(false); sendVoiceMessage({ audioBase64, mimeType, duration }); };

  // Search navigation — scroll to message and briefly highlight
  const handleSearchNavigate = useCallback((msg) => {
    const el = messageRefs.current[msg.id];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    highlightMessage(msg.id);
    setRightPanel(null);
  }, [highlightMessage]);

  // Bulk actions
  const handleBulkAction = async (action) => {
    const ids = [...selectedMessageIds];
    if (ids.length === 0) return;
    setBulkLoading(true);
    setBulkResult(null);
    try {
      const result = await bulkAction(ids, action);
      const succeeded = result.results?.filter((r) => r.success).length || 0;
      const failed = result.results?.filter((r) => !r.success).length || 0;
      setBulkResult({ allSucceeded: result.allSucceeded, anySucceeded: result.anySucceeded, succeeded, failed });
      if (result.allSucceeded) {
        exitSelectionMode();
        setTimeout(() => setBulkResult(null), 2000);
      }
    } catch (err) {
      setBulkResult({ allSucceeded: false, anySucceeded: false, error: err?.message || t("chat.actionFailed") });
    }
    setBulkLoading(false);
  };

  const handleMediaUploaded = (fileData) => {
    setShowMedia(false);
    const msgType = fileData.messageType || (fileData.isImage ? "image" : fileData.isVideo ? "video" : "file");
    sendMessage(fileData.originalName, msgType, {
      url: fileData.url,
      fileId: fileData.fileId,
      originalName: fileData.originalName,
      mimeType: fileData.mimeType,
      size: fileData.size,
      kind: fileData.kind,
      isImage: fileData.isImage,
      isVideo: fileData.isVideo,
    });
  };

  // Part 3: open DocChatPanel for a given uploaded file.
  // Mutually exclusive with settings/search/summary.
  const handleOpenDocChat = (fileId, originalName, kindHint) => {
    if (!fileId) return;
    if (!isPlus) { setShowPlusPromo(true); return; }
    setDocChatFile({ fileId, originalName, kindHint });
    setRightPanel("docChat");
  };

  const togglePanel = (name) => {
    setRightPanel((prev) => {
      if (prev === name) { if (name === "docChat") setDocChatFile(null); return null; }
      if (prev === "docChat") setDocChatFile(null);
      return name;
    });
  };

  const closeRightPanel = () => {
    setRightPanel(null);
    setDocChatFile(null);
  };

  if (!chat) return (
    <div className="empty-state">
      <div className="empty-icon">💬</div>
      <div className="empty-title">{t("chat.welcomeTitle")}</div>
      <div className="empty-desc">{t("chat.welcomeText")}</div>
    </div>
  );

  const isGroup = chat.type === "group";
  // Fix A: self-chat (1 member = self) must display "Saved Messages"
  const isSelfChat = !isGroup && chat.members?.length === 1;
  const chatName = isSelfChat ? t("chats.savedMessages") : isGroup ? chat.name : otherUser?.displayName || t("chat.fallbackName");
  const receiveLang = mySettings?.receiveLang || mySettings?.effectiveReceiveLang || me?.primaryLang;
  const rl = getLanguage(receiveLang);
  const autoTr = mySettings?.autoTranslate !== false;

  // Fix D: apply per-chat theme as CSS variable overrides
  const THEME_COLORS = { default: null, ocean: "#0ea5e9", forest: "#22c55e", sunset: "#f97316", rose: "#f43f5e" };
  const chatThemeId = activeChatId ? getChatTheme(activeChatId) : "default";
  const themeColor = THEME_COLORS[chatThemeId] || null;
  const themeStyle = themeColor ? {
    "--accent": themeColor,
    "--accent-hover": themeColor,
    "--accent-soft": `${themeColor}1a`,
    "--accent-glow": `${themeColor}40`,
  } : {};

  return (
    <div style={{ display: "flex", height: "100%", minWidth: 0, flex: 1, ...themeStyle }}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div className="chat-header" style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", background: "var(--bg-secondary)", display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
          <button className="icon-btn chat-back-btn chat-touch-target" onClick={onBack} aria-label={t("lists.back")}><ArrowLeft size={18} /></button>
          {isSelfChat && <div style={{ width: 36, height: 36, borderRadius: 11, background: "linear-gradient(135deg, var(--accent), #7c3aed)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>📌</div>}
          {!isSelfChat && otherUser && <Avatar user={{ ...otherUser, status: otherStatus }} size={36} showStatus />}
          {isGroup && <div style={{ width: 36, height: 36, borderRadius: 11, background: "linear-gradient(135deg, var(--accent), #a855f7)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>👥</div>}
          <div className="chat-header-info" style={{ flex: 1, minWidth: 0 }}>
            <div className="chat-header-name" style={{ fontSize: 14, fontWeight: 600 }}>{chatName}</div>
            <div className="chat-header-status" style={{ fontSize: 11, color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: 4 }}>
              {typingNames.length > 0 ? <><span style={{ display: "inline-flex", gap: 2 }}>{[0,1,2].map(i => <span key={i} style={{ width:3,height:3,borderRadius:"50%",background:"var(--accent)",animation:`typingBounce 1.4s infinite ease-in-out`,animationDelay:`${i*.15}s` }}/>)}</span><span style={{ color: "var(--accent)" }}>{t("chat.isTyping", { name: typingNames[0] })}</span></> : isSelfChat ? t("chat.savedSubtitle") : isGroup ? t("chat.members", { count: chat.members?.length || 0 }) : otherStatus === "online" ? <><div style={{ width:5,height:5,borderRadius:"50%",background:"var(--green)",animation:"pulse 2s infinite" }} />{t("chat.online")}</> : fmtStatus(otherUser, otherStatus, t)}
            </div>
          </div>
          {/* Narrow screens (≤430px): search and AI summary move into the "⋮" menu (see globals.css) */}
          <button onClick={() => togglePanel("search")} className={`icon-btn chat-touch-target chat-header-secondary${rightPanel === "search" ? " active" : ""}`} title={t("chat.search")}><Search size={15} /></button>
          <button onClick={() => (isPlus ? togglePanel("summary") : setShowPlusPromo(true))} className={`icon-btn chat-touch-target chat-header-secondary${rightPanel === "summary" ? " active" : ""}`} title={isPlus ? t("chat.aiSummary") : t("chat.aiSummaryPlus")}>
            {isPlus ? <Sparkles size={15} /> : (
              <span style={{ position: "relative", display: "inline-flex" }}>
                <Sparkles size={15} />
                <Lock size={9} aria-label="Plus" style={{ position: "absolute", right: -5, bottom: -4, background: "var(--bg-secondary)", borderRadius: 3 }} />
              </span>
            )}
          </button>
          <button onClick={() => setShowMedia(!showMedia)} className="icon-btn chat-touch-target" title={t("chat.attach")}><Paperclip size={15} /></button>
          {/* Saved Messages: no call and no translation settings; a plain settings button instead */}
          {!isSelfChat && <button
            onClick={() => (!isGroup ? startCall(chat.id) : setLiveVoiceActive(true))}
            disabled={!!currentCall}
            className="icon-btn chat-touch-target"
            title={!isGroup ? t("chat.voiceCallTranslated") : t("chat.liveVoice")}
            aria-label={!isGroup ? t("chat.voiceCall") : t("chat.liveVoice")}
            style={{ background: "var(--green-soft)", color: "var(--green)" }}><Phone size={15} /></button>}
          {isSelfChat ? <button onClick={() => togglePanel("settings")} className={`icon-btn chat-touch-target${rightPanel === "settings" ? " active" : ""}`} title={t("settings.title")} aria-label={t("settings.title")}><Settings size={15} /></button> : <div className="chat-header-lang" onClick={() => togglePanel("settings")} title={rl && t.langName(rl.code)} style={{ display: "flex", alignItems: "center", gap: 5, padding: "4px 10px", borderRadius: "var(--radius-full)", cursor: "pointer", fontSize: 11, fontWeight: 600, background: autoTr ? "var(--accent-soft)" : "var(--bg-tertiary)", border: `1px solid ${autoTr ? "var(--accent)" : "var(--border)"}`, color: autoTr ? "var(--accent)" : "var(--text-tertiary)" }}>
            <Globe size={12} className="chat-header-lang-globe" /> {rl?.flag} <span className="chat-header-lang-label">{rl && t.langName(rl.code)}</span>
          </div>}
          <div className="chat-header-more" style={{ position: "relative" }}>
            <button onClick={() => setShowMore((v) => !v)} className={`icon-btn chat-touch-target${showMore ? " active" : ""}`} title={t("chat.more")} aria-label={t("chat.more")} aria-expanded={showMore}><MoreVertical size={16} /></button>
            {showMore && <>
              <div onClick={() => setShowMore(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
              <div role="menu" style={{ position: "absolute", right: 0, top: "100%", marginTop: 4, zIndex: 41, minWidth: 180, padding: 4, background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", boxShadow: "0 8px 24px rgba(0,0,0,0.3)" }}>
                {[
                  { key: "search", icon: <Search size={15} />, label: t("chat.search"), run: () => togglePanel("search") },
                  { key: "summary", icon: isPlus ? <Sparkles size={15} /> : <Lock size={15} />, label: isPlus ? t("chat.aiSummary") : t("chat.aiSummaryPlus"), run: () => (isPlus ? togglePanel("summary") : setShowPlusPromo(true)) },
                ].map((item) => (
                  <button key={item.key} role="menuitem" onClick={() => { setShowMore(false); item.run(); }} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", minHeight: 44, padding: "0 12px", background: "transparent", border: "none", borderRadius: "var(--radius-sm)", color: "var(--text-primary)", fontSize: 14, fontFamily: "var(--font-sans)", cursor: "pointer", textAlign: "left" }}>
                    {item.icon}{item.label}
                  </button>
                ))}
              </div>
            </>}
          </div>
        </div>

        {/* I — Pinned messages banner */}
        {pinnedMessages.length > 0 && (
          <div style={{ background: "var(--surface-raised)", borderBottom: "1px solid var(--border)", padding: "6px 16px", flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Pin size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                {pinnedMessages.length === 1 ? (
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span style={{ fontWeight: 600, color: "var(--accent)", marginRight: 4 }}>{t("chat.pinned")}</span>
                    {pinnedMessages[0].content?.slice(0, 80) || t("chat.media")}
                  </div>
                ) : (
                  <button onClick={() => setPinnedExpanded(!pinnedExpanded)} style={{
                    background: "none", border: "none", cursor: "pointer", fontSize: 12,
                    color: "var(--text-secondary)", padding: 0, fontFamily: "var(--font-sans)",
                    display: "flex", alignItems: "center", gap: 4, width: "100%",
                  }}>
                    <span style={{ fontWeight: 600, color: "var(--accent)" }}>{t("chat.pinnedCount", { count: pinnedMessages.length })}</span>
                    <ChevronDown size={12} style={{ transform: pinnedExpanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
                  </button>
                )}
              </div>
            </div>
            {pinnedExpanded && (
              <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                {pinnedMessages.map((pm) => (
                  <div key={pm.id}
                    onClick={() => handleSearchNavigate(pm)}
                    style={{ fontSize: 12, color: "var(--text-secondary)", padding: "4px 8px", borderRadius: 6, cursor: "pointer", background: "var(--bg-hover)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span style={{ fontWeight: 500, marginRight: 4 }}>{pm.sender?.displayName || ""}:</span>
                    {pm.content?.slice(0, 60) || t("chat.media")}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* E/F — Selection mode toolbar */}
        {selectionMode && (
          <div style={{
            padding: "8px 16px", background: "var(--surface-raised)", borderBottom: "1px solid var(--border)",
            display: "flex", alignItems: "center", gap: 8, flexShrink: 0, flexWrap: "wrap",
          }}>
            <button onClick={exitSelectionMode} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-secondary)", display: "flex", alignItems: "center" }}><X size={16} /></button>
            <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{t("chat.selected", { count: selectedMessageIds.size })}</span>
            <button onClick={() => handleBulkAction("star")} disabled={bulkLoading || selectedMessageIds.size === 0}
              style={{ display: "flex", alignItems: "center", gap: 4, padding: "5px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "transparent", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer", fontFamily: "var(--font-sans)" }}>
              <Star size={13} /> {t("chat.star")}
            </button>
            <button onClick={() => handleBulkAction("unstar")} disabled={bulkLoading || selectedMessageIds.size === 0}
              style={{ display: "flex", alignItems: "center", gap: 4, padding: "5px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "transparent", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer", fontFamily: "var(--font-sans)" }}>
              <Star size={13} style={{ opacity: 0.5 }} /> {t("chat.unstar")}
            </button>
            <button onClick={() => handleBulkAction("delete_for_me")} disabled={bulkLoading || selectedMessageIds.size === 0}
              style={{ display: "flex", alignItems: "center", gap: 4, padding: "5px 10px", borderRadius: 6, border: "1px solid var(--red)", background: "transparent", color: "var(--red)", fontSize: 12, cursor: "pointer", fontFamily: "var(--font-sans)" }}>
              <Trash2 size={13} /> {t("chat.deleteForMe")}
            </button>
            {bulkResult && (
              <div style={{ fontSize: 11, color: bulkResult.allSucceeded ? "var(--green)" : bulkResult.anySucceeded ? "var(--yellow, #f59e0b)" : "var(--red)", width: "100%" }}>
                {bulkResult.error
                  ? t("chat.bulkError", { error: bulkResult.error })
                  : bulkResult.allSucceeded
                  ? t("chat.bulkDone", { count: bulkResult.succeeded })
                  : bulkResult.anySucceeded
                  ? t("chat.bulkPartial", { succeeded: bulkResult.succeeded, failed: bulkResult.failed })
                  : t("chat.bulkFailed", { count: bulkResult.failed })
                }
              </div>
            )}
          </div>
        )}

        <div onScroll={handleScroll} style={{ flex: 1, overflowY: "auto", padding: "16px 24px", display: "flex", flexDirection: "column", gap: 3 }}>
          {isLoadingMessages && messages.length === 0 && <div style={{ display: "flex", justifyContent: "center", padding: 40 }}><div className="spinner spinner-md" /></div>}
          {grouped.map((item, i) => {
            if (item.type === "date") return <div key={`d${i}`} style={{ textAlign: "center", margin: "12px 0", position: "relative" }}><div style={{ position: "absolute", top: "50%", left: 0, right: 0, height: 1, background: "var(--border-subtle)" }} /><span style={{ position: "relative", background: "var(--bg-primary)", padding: "4px 14px", fontSize: 11, color: "var(--text-tertiary)", fontWeight: 500 }}>{dateLabel(item.ts, t)}</span></div>;
            const msg = item.message;
            const prev = i > 0 && grouped[i - 1].type === "msg" ? grouped[i - 1].message : null;
            return (
              <div key={msg.id} ref={(el) => { if (el) messageRefs.current[msg.id] = el; else delete messageRefs.current[msg.id]; }}>
                <MessageBubble
                  message={msg}
                  showSender={isGroup && (!prev || prev.senderId !== msg.senderId)}
                  isGroup={isGroup}
                  onOpenDocChat={handleOpenDocChat}
                  selectionMode={selectionMode}
                  isSelected={selectedMessageIds.has(msg.id)}
                />
              </div>
            );
          })}
          {typingNames.length > 0 && <TypingIndicator names={typingNames} />}
          <div ref={endRef} />
        </div>

        {showMedia && <MediaUpload onUploaded={handleMediaUploaded} onCancel={() => setShowMedia(false)} />}
        <MessageInput onVoiceRecord={() => setShowVoiceRec(true)} />
      </div>

      {/* Right-panel — mutually exclusive */}
      {rightPanel === "settings" && <ChatSettings chat={chat} onClose={closeRightPanel} />}
      {rightPanel === "search" && <SearchPanel chatId={activeChatId} onClose={closeRightPanel} onNavigate={handleSearchNavigate} />}
      {rightPanel === "summary" && <SummaryPanel chatId={activeChatId} onClose={closeRightPanel} />}
      {rightPanel === "docChat" && docChatFile && (
        <DocChatPanel
          fileId={docChatFile.fileId}
          originalName={docChatFile.originalName}
          kindHint={docChatFile.kindHint}
          chatId={activeChatId}
          onClose={closeRightPanel}
        />
      )}

      {showVoiceRec && <VoiceRecorder onSend={handleVoiceSend} onCancel={() => setShowVoiceRec(false)} />}
      {showPlusPromo && <PlusPromo onClose={() => setShowPlusPromo(false)} />}
      {liveVoiceActive && (
        <LiveVoice
          chatId={activeChatId}
          autoStart={inCallHere}
          onClose={() => (inCallHere ? hangup() : setLiveVoiceActive(false))}
        />
      )}

      <style>{`
        @keyframes msgSlideIn { from { opacity:0; transform:translateY(6px) } to { opacity:1; transform:translateY(0) } }
        @keyframes pulse { 0%,100% { opacity:1; transform:scale(1) } 50% { opacity:0.5; transform:scale(1.3) } }
        @keyframes typingBounce { 0%,80%,100% { transform:translateY(0) } 40% { transform:translateY(-5px) } }
        @keyframes spin { from { transform:rotate(0deg) } to { transform:rotate(360deg) } }
      `}</style>
    </div>
  );
}
