import React, { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import { isSiteConversationId } from "@/lib/livechat/site-channel-policy";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildChatRoutePath, buildDealRoutePath } from "@/lib/app-routes";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Briefcase,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Folder,
  Forward,
  GripVertical,
  Image as ImageIcon,
  LayoutTemplate,
  Loader2,
  Lock,
  Maximize2,
  Megaphone,
  MessageCircle,
  MessageSquare,
  MessageSquareDashed,
  Mic,
  Minus,
  Paperclip,
  Pause,
  PhoneCall,
  Pin,
  Play,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  User,
  UserCheck,
  Users,
  Video as VideoIcon,
  X,
  CircleHelp,
} from "lucide-react";
import {
  InstagramLogo,
  MessengerLogo,
  SiteLogo,
  WhatsappLogo,
} from "@/components/chat/ChatList";
import { SystemAnnotationBubble } from "@/components/chat/SystemAnnotationBubble";
import { CitedMessageMediaPreview } from "@/components/chat/CitedMessageMediaPreview";
import { ChannelTransitionDivider, SiteOriginTag } from "@/components/chat/ChannelOriginIndicators";
import { computeChannelBoundaryMarkers } from "@/lib/chat/message-channel-origin";
import { isManualTransferReasonRequired } from "@/lib/crm/manual-transfer-reason";
import { getVigosPhoneLink } from "@/lib/utils";
export { getVigosPhoneLink };
import {
  OperatorInitialQuickBar,
  OperatorAvatarWithInitial,
  type OperatorInitialMatchMeta,
} from "@/components/chat/OperatorInitialQuickBar";
import {
  sortAlphabeticallyByName,
  getAvailableInitials,
  cycleItemByInitial,
  stepActiveItem,
  normalizeInitialLetter,
  isEditableKeyboardTarget,
  extractInitialKeyFromKeyboardEvent,
} from "@/lib/operator-initial-navigation";
import { MessageKnowledgeSourceButton, VtexProductPreviewCard } from "@/components/chat/ChatMessageBubble";
import { MessageContextMenu } from "@/components/chat/MessageContextMenu";
import {
  downloadChatMedia,
  extractDownloadableMediaFromMessage,
  resolveMessageInfoAuthor,
  type DownloadableMediaDescriptor,
  type MessageContextMenuState,
} from "@/lib/chat/message-context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ensureMiniChatBodyEventGuard,
} from "@/components/ui/dialog";
import { SystemTooltip } from "@/components/ui/tooltip";
import { useChat, getBrtTodayDateStr, extractBrtMessageDateStr, isValentinaMessageArchived } from "@/hooks/useChatState";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermissions } from "@/hooks/usePermissions";
import { getAiPersona } from "@/lib/ai-persona";
import { AiAvatar } from "@/components/ui/AiAvatar";
import { AgenticThoughtTrace } from "@/components/valentina/chat-blocks/AgenticThoughtTrace";
import { stripNotificationEmojis } from "@/lib/format-notification-text";
import { useDeployReloadHold } from "@/lib/deploy-activity-guard";
import { shouldShowMiniChatWidget } from "@/lib/widget-visibility";
import { isAppShellPath } from "@/lib/app-routes";
import { QuotedMessagePreview } from "@/components/chat/ChatPanel";
import { WhatsappNumberPicker } from "@/components/chat/WhatsappNumberPicker";
import {
  enqueueInlineNoteFiles,
  hasDraggedFiles,
  InlineChatNoteComposer,
} from "@/components/chat/InlineChatNoteComposer";
import type { ApprovedMetaTemplate } from "@/components/chat/MetaTemplateSelectModal";
import {
  MetaExperimentFallbackCard,
  MetaGenericDeliveryStatusBar,
  MetaUndeliverableNoticeCard,
} from "@/components/chat/MetaExperimentFallbackCard";
import { MetaUnsupportedNoticeCard } from "@/components/chat/MetaUnsupportedNoticeCard";
import { analyzeMetaUnsupportedMessage } from "@/lib/whatsapp/meta-message-text";
import {
  collectTemplateCustomGroups,
  formatTemplateFirstName,
  isMetaExperimentError,
  isMetaUndeliverableError,
  matchesMetaTemplateFilter,
  normalizeTemplateCustomGroups,
} from "@/lib/whatsapp/meta-template-common";
import { toast } from "sonner";
import {
  cachedDealContext,
  fetchDealContext,
  fetchDealRequirement,
} from "@/lib/crm/conversation-deal-client";
import {
  getPermittedDealActions,
  resolveTransferTargetDeal,
} from "@/lib/crm/chat-transfer-deal-action";
import {
  ChatTransferDealActionModal,
  type PendingChatTransferIntent,
} from "@/components/chat/ChatTransferDealActionModal";
import { type Conversation, type Message } from "@/lib/mockData";
import {
  compareConversationsForList,
  hasActiveSupervisorAttention,
} from "@/lib/supervisor-attention-queue";
import {
  classifyConversationMessageSender,
  formatBrtDateDDMMYYYY,
  formatBrtTimeAndDate,
  formatBrtTimeHHMM,
  getConversationLastRealMessage,
  getConversationPreviewMessage,
  getConversationPreviewPrefix,
  getConversationPreviewTime,
  isAutoDealContextNote as isAutoDealContextSystemNote,
  isConversationSystemLog as isSystemLogMessage,
} from "@/lib/chat-preview";
import {
  useAudioPlaybackRate,
  formatAudioPlaybackRate,
  applyAudioPlaybackRate,
} from "@/lib/audio-playback-rate";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

export {
  formatBrtDateDDMMYYYY,
  formatBrtTimeAndDate,
  formatBrtTimeHHMM,
  getConversationPreviewMessage,
  getConversationPreviewTime,
  isAutoDealContextSystemNote,
  isSystemLogMessage,
};

export function formatDisplayPhone(phone?: string | null): string {
  if (!phone) return "";
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return phone;
}

// Cores determinísticas e vibrantes para avatares sem foto
const AVATAR_PALETTE = [
  "linear-gradient(135deg, #ef4444, #b91c1c)",
  "linear-gradient(135deg, #3b82f6, #1d4ed8)",
  "linear-gradient(135deg, #10b981, #047857)",
  "linear-gradient(135deg, #f59e0b, #b45309)",
  "linear-gradient(135deg, #8b5cf6, #6d28d9)",
  "linear-gradient(135deg, #ec4899, #be185d)",
  "linear-gradient(135deg, #06b6d4, #0e7490)",
  "linear-gradient(135deg, #6366f1, #4338ca)",
];

function getAvatarBg(name: string, fallback?: string): string {
  if (fallback && fallback !== "#eee") return fallback;
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % AVATAR_PALETTE.length;
  return AVATAR_PALETTE[index];
}

function previewSnippet(text: string) {
  if (!text) return "Sem mensagens";
  const unsupported = analyzeMetaUnsupportedMessage(text);
  if (unsupported) return unsupported.previewLabel;
  if (!text.startsWith("[MEDIA:") && !text.startsWith("[LOCAL_MEDIA:")) {
    return stripNotificationEmojis(text).replace(/\*\*/g, "").replace(/\*/g, "").replace(/`/g, "");
  }
  const type = text.match(/^\[(?:LOCAL_)?MEDIA:([^\]:]+)/)?.[1];
  const labels: Record<string, string> = {
    image: "Imagem",
    video: "Vídeo",
    audio: "Áudio",
    document: "Documento",
    sticker: "Figurinha",
  };
  const caption = text.includes("\n") ? text.slice(text.indexOf("\n") + 1).trim() : "";
  return `${labels[type || ""] || "Mídia"}${caption ? `: ${caption}` : ""}`;
}

function renderInlineBoldSegments(segment: string, keyPrefix: string) {
  if (!segment) return segment;
  const withBackticksConverted = segment.includes("`")
    ? segment.replace(/`([^`\n]+)`/g, "*$1*")
    : segment;
  if (!withBackticksConverted.includes("*")) return withBackticksConverted;
  const normalized = withBackticksConverted.replace(/\*([^*\n]*)\*([^*\n]+)\*([^*\n]*)\*/g, "*$1$2$3*");
  const tokenRegex = /(\*\*[^*\n]+\*\*|\*[^\s*](?:[^*\n]*[^\s*])?\*)/g;
  const tokens = normalized.split(tokenRegex);
  if (tokens.length === 1) return withBackticksConverted;

  return tokens.map((tok, i) => {
    if (!tok) return null;
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={`${keyPrefix}-b2-${i}`} className="font-semibold">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return (
        <strong key={`${keyPrefix}-b1-${i}`} className="font-semibold">
          {tok.slice(1, -1)}
        </strong>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${i}`}>{tok}</React.Fragment>;
  });
}

function renderTextWithLinks(text: string, isMe?: boolean) {
  if (!text) return "";
  const urlRegex = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi;
  const parts = text.split(urlRegex);
  if (parts.length === 1) {
    return renderInlineBoldSegments(text, "w-txt");
  }

  return parts.map((part, index) => {
    if (part.match(urlRegex)) {
      let url = part;
      let trailing = "";
      const lastChar = url.slice(-1);
      if ([".", ",", "!", "?", ";", ")", "]", "}"].includes(lastChar)) {
        trailing = lastChar;
        url = url.slice(0, -1);
      }
      let href = url;
      if (url.toLowerCase().startsWith("www.")) {
        href = `https://${url}`;
      }
      const linkClass = isMe
        ? "underline font-semibold break-all text-white/95 hover:text-white decoration-white/70"
        : "underline font-semibold break-all text-primary hover:opacity-85 decoration-primary/70";

      return (
        <React.Fragment key={index}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
            onClick={(e) => e.stopPropagation()}
          >
            {url}
          </a>
          {trailing}
        </React.Fragment>
      );
    }
    return <React.Fragment key={index}>{renderInlineBoldSegments(part, `w-p-${index}`)}</React.Fragment>;
  });
}

function CustomerAvatar({
  avatar,
  name,
  initials,
  initialsBg,
  channel,
  size = "md",
  showChannel = true,
  tone = "default",
  className = "",
}: {
  avatar?: string;
  name: string;
  initials?: string;
  initialsBg?: string;
  channel?: string;
  size?: "xs" | "sm" | "md" | "lg";
  showChannel?: boolean;
  tone?: "default" | "operator";
  className?: string;
}) {
  const [imgError, setImgError] = useState(false);

  const sizeClasses = {
    xs: "h-6 w-6 text-[9px]",
    sm: "h-7 w-7 text-[10px]",
    md: "h-9 w-9 text-xs",
    lg: "h-10 w-10 text-sm",
  };

  const badgeSizes = {
    xs: "h-2.5 w-2.5 -bottom-0.5 -right-0.5",
    sm: "h-3 w-3 -bottom-0.5 -right-0.5",
    md: "h-3.5 w-3.5 -bottom-0.5 -right-0.5",
    lg: "h-4 w-4 -bottom-0.5 -right-0.5",
  };

  const iconSizes = {
    xs: "h-1.5 w-1.5",
    sm: "h-2 w-2",
    md: "h-2 w-2",
    lg: "h-2.5 w-2.5",
  };

  const computedInitials =
    initials ||
    name
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() ||
    "CL";

  const bg = getAvatarBg(name, initialsBg);
  const isOperatorTone = tone === "operator";

  return (
    <div className={`relative shrink-0 select-none ${className}`}>
      {avatar && !imgError ? (
        <img
          src={avatar}
          alt={name}
          onError={() => setImgError(true)}
          className={`${sizeClasses[size]} rounded-full object-cover shadow-xs ${
            isOperatorTone
              ? "border-2 border-neutral-900 dark:border-black dark:ring-1 dark:ring-neutral-600"
              : "border border-border/80"
          }`}
        />
      ) : (
        <div
          className={`${sizeClasses[size]} rounded-full flex items-center justify-center font-bold border shadow-xs ${
            isOperatorTone
              ? "text-white bg-neutral-950 border-neutral-900 dark:bg-black dark:text-neutral-100 dark:border-neutral-700"
              : "text-primary bg-primary/10 border-primary/20"
          }`}
        >
          {computedInitials}
        </div>
      )}

      {showChannel && (
        <span
          className={`absolute ${badgeSizes[size]} flex items-center justify-center rounded-full border border-card shadow-xs ${
            isOperatorTone
              ? "bg-neutral-950 text-white dark:bg-black dark:text-neutral-100"
              : "bg-primary text-primary-foreground"
          }`}
        >
          {channel === "whatsapp" ? (
            <WhatsappLogo className={iconSizes[size]} />
          ) : channel === "instagram" ? (
            <InstagramLogo className={iconSizes[size]} />
          ) : channel === "messenger" ? (
            <MessengerLogo className={iconSizes[size]} />
          ) : channel === "livechat" ? (
            <SiteLogo className={iconSizes[size]} />
          ) : (
            <MessageCircle className={iconSizes[size]} />
          )}
        </span>
      )}
    </div>
  );
}

function MiniAudioBubble({
  src,
  isMe,
  transcription,
  messageId,
  mediaId,
}: {
  src: string;
  isMe: boolean;
  transcription?: string | null;
  messageId?: string;
  mediaId?: string;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [openTranscript, setOpenTranscript] = useState(false);
  const [localTranscript, setLocalTranscript] = useState<string | null>(transcription || null);
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const { playbackRate, cyclePlaybackRate, syncAudioElement } = useAudioPlaybackRate(audioRef, src);

  useEffect(() => {
    if (transcription) {
      setLocalTranscript(transcription);
      setLoadingTranscript(false);
    }
  }, [transcription]);

  const handleToggleTranscript = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextOpen = !openTranscript;
    setOpenTranscript(nextOpen);

    if (!nextOpen || localTranscript || loadingTranscript) return;

    const validMessageId =
      messageId && !messageId.startsWith("msg-") && !messageId.startsWith("temp-")
        ? messageId
        : undefined;
    if (!validMessageId && !mediaId) return;

    setLoadingTranscript(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/chats/transcribe-audio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          messageId: validMessageId,
          mediaId: mediaId || undefined,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const resolvedTranscript =
          typeof data?.mediaInterpretation === "string" && data.mediaInterpretation.trim()
            ? data.mediaInterpretation.trim()
            : typeof data?.transcription === "string" && data.transcription.trim()
              ? data.transcription.trim()
              : null;
        if (resolvedTranscript) {
          setLocalTranscript(resolvedTranscript);
        }
      }
    } catch (err) {
      console.warn("[MiniAudioBubble] Falha ao buscar transcrição:", err);
    } finally {
      setLoadingTranscript(false);
    }
  };

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      syncAudioElement();
      void a.play();
      setPlaying(true);
    }
  };

  const fmt = (s: number) => {
    if (!isFinite(s) || isNaN(s) || s < 0) return "0:00";
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  const pct = duration > 0 && isFinite(duration) ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;
  const isPendingLocal = Boolean(
    !localTranscript &&
      ((messageId && (messageId.startsWith("msg-") || messageId.startsWith("temp-"))) ||
        (!messageId && !mediaId)),
  );

  return (
    <div
      className={`flex flex-col rounded-xl px-2.5 py-2 min-w-[215px] max-w-[260px] select-none ${
        isMe
          ? "bg-white/10 text-primary-foreground border border-white/15"
          : "bg-muted/70 text-foreground border border-border"
      }`}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => syncAudioElement()}
        onTimeUpdate={() => setCurrent(audioRef.current?.currentTime || 0)}
        onLoadedMetadata={() => {
          const a = audioRef.current;
          if (!a) return;
          applyAudioPlaybackRate(a, playbackRate);
          if (isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
        }}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
      />
      <div className="flex items-center gap-2 w-full">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? "Pausar áudio" : "Tocar áudio"}
          className={`grid h-7 w-7 shrink-0 place-items-center rounded-full transition-transform active:scale-95 cursor-pointer ${
            isMe
              ? "bg-white text-primary hover:bg-white/90"
              : "bg-primary text-primary-foreground hover:bg-primary/90"
          }`}
        >
          {playing ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current ml-0.5" />}
        </button>
        <div className="flex flex-1 flex-col gap-1 min-w-0">
          <div className="relative h-1.5 w-full rounded-full bg-black/15 overflow-hidden">
            <div
              className={`absolute inset-y-0 left-0 rounded-full transition-all duration-100 ${
                isMe ? "bg-white" : "bg-primary"
              }`}
              style={{ width: `${pct}%` }}
            />
            <input
              type="range"
              min={0}
              max={duration > 0 && isFinite(duration) ? duration : 1}
              step={0.05}
              value={current}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                e.stopPropagation();
                const v = Number(e.target.value);
                setCurrent(v);
                if (audioRef.current && isFinite(v)) {
                  audioRef.current.currentTime = v;
                }
              }}
              className="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
            />
          </div>
          <div className="flex items-center justify-between text-[9px] opacity-85 font-mono">
            <span>{fmt(current)}</span>
            <div className="flex items-center gap-1">
              <SystemTooltip
                content={`Velocidade ${formatAudioPlaybackRate(playbackRate)} (clique para alternar: 1x → 1.5x → 2.0x → 2.5x)`}
              >
                <button
                  type="button"
                  onClick={cyclePlaybackRate}
                  aria-label={`Velocidade de reprodução: ${formatAudioPlaybackRate(playbackRate)}`}
                  className={`inline-flex h-4 px-1.5 shrink-0 items-center justify-center rounded-full text-[9px] font-extrabold tracking-tight transition active:scale-95 cursor-pointer tabular-nums ${
                    isMe
                      ? playbackRate > 1
                        ? "bg-white text-primary shadow-2xs"
                        : "bg-white/20 text-white hover:bg-white/30"
                      : playbackRate > 1
                        ? "bg-primary text-primary-foreground shadow-2xs"
                        : "bg-primary/15 text-primary hover:bg-primary/25"
                  }`}
                >
                  {formatAudioPlaybackRate(playbackRate)}
                </button>
              </SystemTooltip>
              <span>{duration > 0 && isFinite(duration) ? fmt(duration) : <Mic className="h-2.5 w-2.5" />}</span>
              <SystemTooltip content={openTranscript ? "Ocultar transcrição" : "Ver transcrição"}>
                <button
                  type="button"
                  onClick={handleToggleTranscript}
                  aria-label={openTranscript ? "Ocultar transcrição" : "Ver transcrição"}
                  className="inline-flex h-3.5 w-3.5 items-center justify-center rounded opacity-65 hover:opacity-100 transition cursor-pointer"
                >
                  <ChevronDown
                    className={`h-2.5 w-2.5 transition-transform duration-200 ${openTranscript ? "rotate-180" : ""}`}
                  />
                </button>
              </SystemTooltip>
            </div>
          </div>
        </div>
      </div>

      {openTranscript && (
        <div
          className={`mt-1.5 pt-1.5 border-t text-[10.5px] leading-relaxed select-text ${
            isMe ? "border-white/15 text-primary-foreground/90" : "border-border/60 text-foreground/85"
          }`}
        >
          {loadingTranscript || isPendingLocal ? (
            <span className="inline-flex items-center gap-1 opacity-75 italic">
              <Loader2 className="h-2.5 w-2.5 animate-spin shrink-0" />
              Transcrevendo áudio...
            </span>
          ) : localTranscript ? (
            <p className="whitespace-pre-wrap break-words">{localTranscript}</p>
          ) : (
            <span className="opacity-70 italic">Transcrição indisponível.</span>
          )}
        </div>
      )}
    </div>
  );
}

function MiniMediaRenderer({
  text,
  isMe,
  onImageClick,
  transcription,
  messageRowId,
}: {
  text?: string | null;
  isMe: boolean;
  onImageClick?: (url: string) => void;
  transcription?: string | null;
  messageRowId?: string;
}) {
  const safeInput = typeof text === "string" ? text : "";
  const normalizedText = safeInput.replace(/\[SEND_IMAGE:([^\]]+)\]/gi, (_m, rawUrl: string) => {
    const trimmed = String(rawUrl || "").trim();
    const kfMatch = trimmed.match(/(kf-[a-z0-9-]+)(?:\.([a-z0-9]+))?/i);
    const resolvedUrl = kfMatch
      ? `/api/valentina/catalog-images?action=rawImage&fileId=${encodeURIComponent(kfMatch[1])}`
      : trimmed;
    const fName = kfMatch ? `${kfMatch[1]}.${kfMatch[2] || "png"}` : "equipamento.png";
    return `[LOCAL_MEDIA:image:${resolvedUrl}:${fName}]`;
  });
  const newlineIndex = normalizedText.indexOf("\n");
  const mediaTag = newlineIndex !== -1 ? normalizedText.slice(0, newlineIndex).trim() : normalizedText.trim();
  const captionText = newlineIndex !== -1 ? normalizedText.slice(newlineIndex + 1).trim() : "";

  // 1) Local Media
  if (mediaTag.startsWith("[LOCAL_MEDIA:")) {
    const rest = mediaTag.slice("[LOCAL_MEDIA:".length);
    const typeEnd = rest.indexOf(":");
    const type = rest.slice(0, typeEnd);
    const afterType = rest.slice(typeEnd + 1);
    const lastColon = afterType.lastIndexOf(":");
    const blobUrl = afterType.slice(0, lastColon);
    const fileName = afterType.slice(lastColon + 1).replace(/\]$/, "");

    if (type === "image") {
      return (
        <div className="space-y-1.5">
          <div
            onClick={() => (onImageClick ? onImageClick(blobUrl) : window.open(blobUrl, "_blank"))}
            className="group relative overflow-hidden rounded-xl border border-white/20 bg-black/10 cursor-pointer max-h-48"
          >
            <img src={blobUrl} alt={fileName} className="max-h-48 w-full object-cover rounded-xl transition group-hover:scale-[1.02]" />
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition-colors">
              <Maximize2 className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
            </div>
          </div>
          {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
        </div>
      );
    }

    if (type === "audio") {
      return (
        <div className="space-y-1">
          <MiniAudioBubble
            src={blobUrl}
            isMe={isMe}
            transcription={transcription}
            messageId={messageRowId}
          />
          {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
        </div>
      );
    }

    return (
      <div className="space-y-1.5">
        <a
          href={blobUrl}
          target="_blank"
          rel="noopener noreferrer"
          download={fileName}
          className={`flex items-center gap-2 rounded-xl p-2 text-xs border ${
            isMe ? "bg-white/10 border-white/20 text-white" : "bg-muted border-border text-foreground"
          }`}
        >
          <FileText className="h-4 w-4 shrink-0" />
          <span className="truncate flex-1 font-medium text-[11px]">{fileName || "Documento"}</span>
          <Download className="h-3.5 w-3.5 shrink-0 opacity-70" />
        </a>
        {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
      </div>
    );
  }

  // 2) Baileys Media
  if (mediaTag.startsWith("[MEDIA:")) {
    const match = mediaTag.match(/^\[MEDIA:(image|video|audio|document|sticker)\]([^:]+)(?::(.+))?$/);
    if (match) {
      const [, type, messageId, extra] = match;
      const mediaUrl = `${BACKEND_URL}/api/baileys/media?messageId=${messageId}`;

      if (type === "image") {
        return (
          <div className="space-y-1.5">
            <div
              onClick={() => (onImageClick ? onImageClick(mediaUrl) : window.open(mediaUrl, "_blank"))}
              className="group relative overflow-hidden rounded-xl border border-border/40 bg-black/10 cursor-pointer max-h-48"
            >
              <img src={mediaUrl} alt="Imagem" className="max-h-48 w-full object-cover rounded-xl transition group-hover:scale-[1.02]" />
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition-colors">
                <Maximize2 className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
              </div>
            </div>
            {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
          </div>
        );
      }

      if (type === "sticker") {
        return (
          <img src={mediaUrl} alt="Figurinha" className="h-28 w-28 object-contain drop-shadow" />
        );
      }

      if (type === "audio") {
        return (
          <div className="space-y-1">
            <MiniAudioBubble
              src={mediaUrl}
              isMe={isMe}
              transcription={transcription}
              messageId={messageRowId}
              mediaId={messageId}
            />
            {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
          </div>
        );
      }

      if (type === "video") {
        return (
          <div className="space-y-1.5">
            <div
              onClick={() => window.open(mediaUrl, "_blank")}
              className="group relative overflow-hidden rounded-xl border border-border/40 bg-black/20 cursor-pointer max-h-44 flex items-center justify-center"
            >
              <video src={mediaUrl} className="max-h-44 w-full object-cover pointer-events-none" />
              <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/35 transition">
                <div className="grid h-9 w-9 place-items-center rounded-full bg-white/90 text-slate-800 shadow">
                  <Play className="h-4 w-4 fill-slate-800 ml-0.5" />
                </div>
              </div>
            </div>
            {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
          </div>
        );
      }

      // document
      const fileName = extra || "Documento";
      const downloadUrl = mediaUrl.includes("/api/baileys/media")
        ? `${mediaUrl}${mediaUrl.includes("?") ? "&" : "?"}download=1&fileName=${encodeURIComponent(fileName)}`
        : mediaUrl;
      return (
        <div className="space-y-1.5">
          <a
            href={downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            download={fileName}
            className={`flex items-center gap-2 rounded-xl p-2 text-xs border transition hover:opacity-90 ${
              isMe ? "bg-white/10 border-white/20 text-white" : "bg-muted border-border text-foreground"
            }`}
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span className="truncate flex-1 font-medium text-[11px]">{fileName}</span>
            <Download className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </a>
          {captionText && <p className="text-xs leading-relaxed">{renderTextWithLinks(captionText, isMe)}</p>}
        </div>
      );
    }
  }

  // 3) Texto comum com links
  return <p className="whitespace-pre-wrap break-words">{renderTextWithLinks(text, isMe)}</p>;
}

function MiniChatTemplateSelector({
  templates,
  customGroups: configuredGroups = [],
  customerName = "Cliente",
  operatorName = "Atendente",
  loading = false,
  onClose,
  onSend,
}: {
  templates: ApprovedMetaTemplate[];
  customGroups?: string[];
  customerName?: string;
  operatorName?: string;
  loading?: boolean;
  onClose: () => void;
  onSend: (template: ApprovedMetaTemplate, parameters: string[]) => Promise<boolean>;
}) {
  const [search, setSearch] = useState("");
  const [selectedFilter, setSelectedFilter] = useState<string>("ALL");
  const [selectedTemplate, setSelectedTemplate] = useState<ApprovedMetaTemplate | null>(null);
  const [parameters, setParameters] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const formattedCustomerName = useMemo(
    () => formatTemplateFirstName(customerName, "Cliente"),
    [customerName],
  );
  const formattedOperatorName = useMemo(
    () => formatTemplateFirstName(operatorName, "Atendente"),
    [operatorName],
  );

  const supportedTemplates = useMemo(
    () => templates.filter((t) => t.supported),
    [templates],
  );

  const categories = useMemo(() => {
    const cats = new Set<string>();
    supportedTemplates.forEach((t) => {
      if (t.category) cats.add(t.category.toUpperCase());
    });
    return Array.from(cats);
  }, [supportedTemplates]);

  const customGroups = useMemo(
    () => collectTemplateCustomGroups(supportedTemplates, configuredGroups),
    [supportedTemplates, configuredGroups],
  );

  const filteredTemplates = useMemo(() => {
    return supportedTemplates.filter((t) =>
      matchesMetaTemplateFilter(t, { search, selectedFilter }),
    );
  }, [supportedTemplates, search, selectedFilter]);

  const handleSelect = (template: ApprovedMetaTemplate) => {
    setSelectedTemplate(template);
    const initialParams = Array.from({ length: template.variableCount }, (_, idx) => {
      const binding = template.bindings?.[String(idx + 1)];
      if (binding === "customer_name") return formattedCustomerName;
      if (binding === "operator_name") return formattedOperatorName;
      return "";
    });
    setParameters(initialParams);
  };

  const handleBack = () => {
    setSelectedTemplate(null);
    setParameters([]);
  };

  const handleConfirmSend = async () => {
    if (!selectedTemplate) return;
    if (
      parameters.length !== selectedTemplate.variableCount ||
      parameters.some((p) => !p.trim())
    ) {
      return;
    }
    setSending(true);
    try {
      const ok = await onSend(selectedTemplate, parameters);
      if (ok) {
        handleBack();
        onClose();
      }
    } finally {
      setSending(false);
    }
  };

  const previewText = useMemo(() => {
    if (!selectedTemplate) return "";
    return selectedTemplate.bodyText.replace(/@?\{\{(\d+)\}\}/g, (_, num) => {
      const idx = Number(num) - 1;
      const val = parameters[idx]?.trim();
      if (val) return val.replace(/^@+/, "");
      const binding = selectedTemplate.bindings?.[num];
      if (binding === "customer_name") return formattedCustomerName;
      if (binding === "operator_name") return formattedOperatorName;
      return `{{${num}}}`;
    });
  }, [selectedTemplate, parameters, formattedCustomerName, formattedOperatorName]);

  return (
    <motion.div
      data-tour="mini.templates"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="absolute inset-0 z-20 flex flex-col bg-card"
    >
      {/* Sub-header interno do seletor de templates */}
      <div className="flex shrink-0 items-center justify-between border-b border-border/70 bg-muted/25 px-3 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {selectedTemplate ? (
            <SystemTooltip content="Voltar para a lista de templates">
              <button
                type="button"
                onClick={handleBack}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
            </SystemTooltip>
          ) : (
            <div className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <LayoutTemplate className="h-3.5 w-3.5" />
            </div>
          )}
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-foreground">
              {selectedTemplate ? selectedTemplate.name : "Templates Meta Oficiais"}
            </div>
            <div className="truncate text-[10px] text-muted-foreground">
              {selectedTemplate
                ? "Configure os campos antes de enviar"
                : "Selecione um template aprovado para iniciar"}
            </div>
          </div>
        </div>
        <SystemTooltip content="Fechar templates">
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar templates"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </SystemTooltip>
      </div>

      {loading && templates.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <p className="text-xs font-medium">Carregando templates aprovados...</p>
        </div>
      ) : !selectedTemplate ? (
        <>
          {/* Busca + Filtro por Categoria e Grupo Personalizado */}
          <div className="shrink-0 space-y-2 border-b border-border/60 bg-background/60 p-2.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Pesquisar por nome, texto ou grupo..."
                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/20"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2 p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {(categories.length > 0 || customGroups.length > 0) && (
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-none">
                <button
                  type="button"
                  onClick={() => setSelectedFilter("ALL")}
                  className={`shrink-0 rounded-md px-2.5 py-1 text-[10px] font-bold transition-colors cursor-pointer ${
                    selectedFilter === "ALL"
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  TODOS ({supportedTemplates.length})
                </button>
                {categories.map((cat) => {
                  const filterKey = `CAT:${cat}`;
                  return (
                    <button
                      key={filterKey}
                      type="button"
                      onClick={() => setSelectedFilter(filterKey)}
                      className={`shrink-0 rounded-md px-2.5 py-1 text-[10px] font-bold transition-colors cursor-pointer ${
                        selectedFilter === filterKey
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      {cat === "UTILITY" ? "UTILIDADE" : cat}
                    </button>
                  );
                })}
                {customGroups.length > 0 && categories.length > 0 && (
                  <span className="h-3.5 w-px bg-border shrink-0 mx-0.5" />
                )}
                {customGroups.map((groupName) => {
                  const filterKey = `GRP:${groupName}`;
                  return (
                    <button
                      key={filterKey}
                      type="button"
                      onClick={() => setSelectedFilter(filterKey)}
                      className={`shrink-0 inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[10px] font-bold transition-colors cursor-pointer ${
                        selectedFilter === filterKey
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "bg-primary/10 text-primary hover:bg-primary/15 border border-primary/20"
                      }`}
                    >
                      <Folder className="h-2.5 w-2.5 shrink-0" />
                      <span>{groupName}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Lista compacta de Templates para o Mini Chat */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5 space-y-2 scrollbar-thin">
            {filteredTemplates.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border p-6 text-center my-4">
                <LayoutTemplate className="h-6 w-6 text-muted-foreground/50 mb-1.5" />
                <p className="text-xs font-semibold text-foreground">Nenhum template encontrado</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Tente outro termo de busca, categoria ou grupo.
                </p>
              </div>
            ) : (
              filteredTemplates.map((template) => {
                const buttonsComponent = template.components?.find((c) => c.type === "BUTTONS");
                const tplGroups = normalizeTemplateCustomGroups(template.customGroups);
                return (
                  <button
                    key={`${template.name}:${template.language}`}
                    type="button"
                    onClick={() => handleSelect(template)}
                    className="group w-full text-left rounded-xl border border-border/80 bg-background hover:border-primary/50 hover:bg-primary/5 p-2.5 transition-all cursor-pointer shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <div className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                          <LayoutTemplate className="h-3 w-3" />
                        </div>
                        <span className="truncate text-[11px] font-bold text-foreground font-mono group-hover:text-primary transition-colors">
                          {template.name}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {tplGroups.map((gName) => (
                          <span
                            key={gName}
                            className="inline-flex items-center gap-0.5 shrink-0 rounded bg-primary/10 border border-primary/20 px-1.5 py-0.5 text-[9px] font-bold text-primary"
                          >
                            <Folder className="h-2.5 w-2.5" />
                            <span>{gName}</span>
                          </span>
                        ))}
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-bold uppercase text-muted-foreground">
                          {template.category === "UTILITY" ? "UTILIDADE" : template.category}
                        </span>
                      </div>
                    </div>

                    <p className="text-[11px] text-muted-foreground line-clamp-2 leading-relaxed">
                      {template.bodyText.replace(/@?\{\{(\d+)\}\}/g, (_, num) => {
                        const binding = template.bindings?.[num];
                        if (binding === "customer_name") return formattedCustomerName;
                        if (binding === "operator_name") return formattedOperatorName;
                        return `{{${num}}}`;
                      })}
                    </p>

                    {buttonsComponent?.buttons && buttonsComponent.buttons.length > 0 && (
                      <div className="mt-2 pt-1.5 border-t border-border/50 flex flex-wrap gap-1">
                        {buttonsComponent.buttons.map((btn, bIdx) => (
                          <span
                            key={bIdx}
                            className="rounded bg-muted/70 border border-border/60 px-1.5 py-0.5 text-[9.5px] font-semibold text-foreground"
                          >
                            {btn.text}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        /* Etapa 2: Configurar variáveis e enviar dentro do Mini Chat */
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-3 scrollbar-thin">
            {/* Prévia estilo balão do WhatsApp */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Prévia da mensagem
                </span>
                <span className="text-[10px] text-muted-foreground font-medium">
                  {selectedTemplate.category === "UTILITY" ? "UTILIDADE" : selectedTemplate.category} · {selectedTemplate.language}
                </span>
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/35 p-2.5">
                <div className="rounded-xl rounded-br-xs bg-primary px-3 py-2 text-primary-foreground shadow-xs space-y-1.5">
                  <p className="text-xs whitespace-pre-wrap leading-relaxed">
                    {previewText}
                  </p>
                  {selectedTemplate.components?.some((c) => c.type === "BUTTONS") && (
                    <div className="pt-1.5 border-t border-white/20 flex flex-col gap-1">
                      {selectedTemplate.components
                        ?.find((c) => c.type === "BUTTONS")
                        ?.buttons?.map((btn, bIdx) => (
                          <div
                            key={bIdx}
                            className="rounded-lg bg-white/15 py-1 text-center text-[11px] font-semibold text-white"
                          >
                            {btn.text}
                          </div>
                        ))}
                    </div>
                  )}
                  <div className="flex justify-end text-[9.5px] text-primary-foreground/75 font-medium">
                    Agora
                  </div>
                </div>
              </div>
            </div>

            {/* Variáveis */}
            <div className="space-y-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Variáveis ({selectedTemplate.variableCount})
              </div>
              {selectedTemplate.variableCount === 0 ? (
                <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                  Este template não possui variáveis editáveis e está pronto para envio.
                </div>
              ) : (
                <div className="space-y-2">
                  {Array.from({ length: selectedTemplate.variableCount }, (_, idx) => {
                    const num = String(idx + 1);
                    const binding = selectedTemplate.bindings?.[num] || "manual";
                    const isAuto = binding === "customer_name" || binding === "operator_name";

                    return (
                      <div key={idx} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-foreground">
                            Variável {`{{${num}}}`}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {binding === "customer_name"
                              ? "Automático (Contato)"
                              : binding === "operator_name"
                                ? "Automático (Atendente)"
                                : "Manual"}
                          </span>
                        </div>
                        <input
                          value={parameters[idx] || ""}
                          readOnly={isAuto}
                          onChange={(e) => {
                            const val = e.target.value;
                            setParameters((prev) =>
                              prev.map((item, i) => (i === idx ? val : item)),
                            );
                          }}
                          placeholder={`Informe o valor para {{${num}}}`}
                          className={`h-8 w-full rounded-lg border px-2.5 text-xs outline-none transition ${
                            isAuto
                              ? "border-border/60 bg-muted/50 text-muted-foreground cursor-not-allowed"
                              : "border-border bg-background text-foreground focus:border-primary/60 focus:ring-1 focus:ring-primary/20"
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/70 bg-card/95 px-3 py-2.5">
            <button
              type="button"
              onClick={handleBack}
              className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
            >
              Voltar
            </button>
            <button
              type="button"
              disabled={
                sending ||
                parameters.length !== selectedTemplate.variableCount ||
                parameters.some((p) => !p.trim())
              }
              onClick={() => void handleConfirmSend()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition cursor-pointer"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>{sending ? "Enviando..." : "Enviar Template"}</span>
            </button>
          </div>
        </>
      )}
    </motion.div>
  );
}

/**
 * CrmChatWidget — Redesign completo do Mini Chat Flutuante
 * Harmonia com o sistema dark, animações Framer Motion, balões com estética WhatsApp/SaaS,
 * avatares dinâmicos com badges dos canais e responsividade.
 */
export function CrmChatWidget() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"list" | "thread">("list");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [metaWindowOpen, setMetaWindowOpen] = useState<boolean | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [previewVideo, setPreviewVideo] = useState<string | null>(null);
  const [showSystemInfo, setShowSystemInfo] = useState(false);
  const [openedChatIds, setOpenedChatIds] = useState<string[]>([]);
  const [resolvingThread, setResolvingThread] = useState<{
    conversationId?: string;
    name?: string;
    phone?: string;
  } | null>(null);

  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const currentMetaChatIdRef = useRef<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const {
    activeProvider,
    activeView,
    captureChat,
    conversations,
    currentOperatorId,
    sessionRole,
    isAuthenticated,
    logSystemEvent,
    markAsRead,
    markAsUnread,
    messageStatusOverrides,
    operatorProfile,
    operators,
    pinChat,
    refreshConversations,
    selectedChatId,
    sendMessage,
    setActiveView,
    setSelectedChatId,
    tenant,
    transferChat,
    isValentinaTyping,
    valentinaThoughtTrace,
    reloadValentinaHistory,
    valentinaResetAt,
    resetValentinaChat,
    acknowledgeWhisper,
  } = useChat();
  const {
    permissions,
    canAccessView,
    canViewCrm,
    canSendInternalNotes,
    canCloseDeals,
    canEditDeals,
    canMoveStages,
  } = usePermissions();
  const [pendingTransferIntent, setPendingTransferIntent] =
    useState<PendingChatTransferIntent | null>(null);
  const [showMiniNoteComposer, setShowMiniNoteComposer] = useState(false);

  useEffect(() => {
    setShowMiniNoteComposer(false);
  }, [selectedChatId]);

  const [currentBrtDateStr, setCurrentBrtDateStr] = useState<string>(() => getBrtTodayDateStr());
  const [showOlderValentinaDays, setShowOlderValentinaDays] = useState(false);
  const [showValOlderPrompt, setShowValOlderPrompt] = useState(false);
  const [loadingOlderValentina, setLoadingOlderValentina] = useState(false);

  useEffect(() => {
    const handleDayChanged = (e: Event) => {
      const custom = e as CustomEvent<{ date?: string }>;
      setCurrentBrtDateStr(custom.detail?.date || getBrtTodayDateStr());
      setShowOlderValentinaDays(false);
      setShowValOlderPrompt(false);
    };
    window.addEventListener("valentina:day-changed", handleDayChanged);
    return () => window.removeEventListener("valentina:day-changed", handleDayChanged);
  }, []);

  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;

  const aiPersona = getAiPersona(tenant || "valem");
  const aiConversation = conversations.find((conversation) => conversation.id === "valentina");

  // ── Gravação de Áudio no Mini Chat ──────────────────────────────────────────
  const [recordingState, setRecordingState] = useState<"idle" | "recording" | "preview">("idle");
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelRecordingRef = useRef(false);

  useDeployReloadHold(recordingState === "recording", "crm-widget-audio-recording", "audio_recording");
  useDeployReloadHold(recordingState === "preview", "crm-widget-audio-preview", "audio_preview");
  useDeployReloadHold(sending, "crm-widget-sending", "sending_message");

  const fmtSec = (s: number) =>
    `${Math.floor(s / 60)
      .toString()
      .padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

  const discardRecording = useCallback(() => {
    cancelRecordingRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
    }
    setAudioBlob(null);
    setAudioUrl(null);
    setRecordingSeconds(0);
    setRecordingState("idle");
  }, [audioUrl]);

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let recorderOptions: MediaRecorderOptions = {};
      if (typeof MediaRecorder !== "undefined") {
        if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) {
          recorderOptions = { mimeType: "audio/webm;codecs=opus" };
        } else if (MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")) {
          recorderOptions = { mimeType: "audio/ogg;codecs=opus" };
        } else if (MediaRecorder.isTypeSupported("audio/mp4")) {
          recorderOptions = { mimeType: "audio/mp4" };
        }
      }
      cancelRecordingRef.current = false;
      const mr = new MediaRecorder(stream, recorderOptions);
      chunksRef.current = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (cancelRecordingRef.current) {
          chunksRef.current = [];
          return;
        }
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || "audio/webm" });
        const url = URL.createObjectURL(blob);
        setAudioBlob(blob);
        setAudioUrl(url);
        setRecordingState("preview");
      };
      mediaRecorderRef.current = mr;
      setRecordingSeconds(0);
      setRecordingState("recording");
      mr.start();
      timerRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
    } catch {
      toast.error("Não foi possível acessar o microfone. Verifique as permissões do navegador.");
    }
  };

  const stopRecording = () => {
    cancelRecordingRef.current = false;
    mediaRecorderRef.current?.stop();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  // Lista de conversas arquivadas localmente apenas no Mini Chat
  const archivedKey = `mini_chat_archived_${currentOperatorId || "global"}`;
  const [archivedIds, setArchivedIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const stored = localStorage.getItem(archivedKey);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  const archiveFromMiniChat = (id: string) => {
    setArchivedIds((prev) => {
      const updated = prev.includes(id) ? prev : [...prev, id];
      try {
        localStorage.setItem(archivedKey, JSON.stringify(updated));
      } catch (e) {
        console.error("Erro ao salvar arquivados do mini chat:", e);
      }
      return updated;
    });
    toast.success("Conversa arquivada do mini chat");
  };

  const unarchiveInMiniChat = (id: string) => {
    setArchivedIds((prev) => {
      if (!prev.includes(id)) return prev;
      const updated = prev.filter((item) => item !== id);
      try {
        localStorage.setItem(archivedKey, JSON.stringify(updated));
      } catch (e) {
        console.error("Erro ao atualizar arquivados do mini chat:", e);
      }
      return updated;
    });
  };

  // Context Menu (Right Click)
  const [contextMenu, setContextMenu] = useState<{
    chatId: string;
    x: number;
    y: number;
  } | null>(null);
  const [expandedMsgId, setExpandedMsgId] = useState<string | null>(null);
  const [messageContextMenu, setMessageContextMenu] = useState<
    (MessageContextMenuState & {
      downloadMedia: DownloadableMediaDescriptor | null;
      showInfoOption: boolean;
    }) | null
  >(null);

  useEffect(() => {
    const handleClose = () => setContextMenu(null);
    window.addEventListener("click", handleClose);
    return () => window.removeEventListener("click", handleClose);
  }, []);

  useEffect(() => {
    setMessageContextMenu(null);
    setExpandedMsgId(null);
  }, [selectedChatId, view, open]);

  const handleMessageContextMenu = useCallback(
    (
      e: React.MouseEvent,
      id: string,
      message?: { text?: string | null; isInternalNote?: boolean },
    ) => {
      const downloadMedia = extractDownloadableMediaFromMessage(message?.text, BACKEND_URL);
      const showInfoOption = !message?.isInternalNote;
      if (!showInfoOption && !downloadMedia) return;
      e.preventDefault();
      e.stopPropagation();
      setContextMenu(null);
      setMessageContextMenu({
        messageId: id,
        x: e.clientX,
        y: e.clientY,
        downloadMedia,
        showInfoOption,
      });
    },
    [],
  );

  const handleToggleMessageInfo = useCallback((id: string) => {
    setExpandedMsgId((prev) => (prev === id ? null : id));
  }, []);

  const handleCloseMessageContextMenu = useCallback(() => {
    setMessageContextMenu(null);
  }, []);

  const handleDownloadContextMedia = useCallback(async (media: DownloadableMediaDescriptor) => {
    const result = await downloadChatMedia(media);
    if (!result.ok) {
      toast.error(result.error || "Não foi possível baixar a mídia.");
    }
  }, []);

  // Modal de Transferência
  const [transferTargetChat, setTransferTargetChat] = useState<Conversation | null>(null);
  const [transferSearch, setTransferSearch] = useState("");
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [highlightedTransferOpId, setHighlightedTransferOpId] = useState<string | null>(null);
  const [transferInitialMeta, setTransferInitialMeta] = useState<OperatorInitialMatchMeta | null>(null);
  const transferListRef = useRef<HTMLDivElement | null>(null);

  const sortedTransferOperators = useMemo(() => {
    const term = transferSearch.trim().toLowerCase();
    return sortAlphabeticallyByName(
      operators.filter((op) => op.id !== currentOperatorId),
    ).filter((op) => !term || op.name.toLowerCase().includes(term));
  }, [operators, currentOperatorId, transferSearch]);

  const transferInitials = useMemo(
    () => getAvailableInitials(sortedTransferOperators),
    [sortedTransferOperators],
  );

  const scrollTransferOpIntoView = useCallback((opId: string) => {
    requestAnimationFrame(() => {
      const container = transferListRef.current;
      if (!container) return;
      const rows = container.querySelectorAll<HTMLElement>("[data-transfer-op-id]");
      for (const row of Array.from(rows)) {
        if (row.getAttribute("data-transfer-op-id") === opId) {
          row.scrollIntoView({ block: "nearest", behavior: "smooth" });
          break;
        }
      }
    });
  }, []);

  const handleCycleTransferInitial = useCallback(
    (letter: string) => {
      const match = cycleItemByInitial({
        items: sortedTransferOperators,
        letter,
        currentActiveId: highlightedTransferOpId,
      });
      if (match) {
        setHighlightedTransferOpId(match.id);
        setTransferInitialMeta({
          letter: match.letter,
          position: match.matchPosition,
          total: match.matchCount,
        });
        scrollTransferOpIntoView(match.id);
      }
    },
    [sortedTransferOperators, highlightedTransferOpId, scrollTransferOpIntoView],
  );

  const handleExecuteTransfer = async (targetOpId: string) => {
    if (!transferTargetChat || transferSubmitting) return;
    setTransferSubmitting(true);
    try {
      const targetOp = operators.find((op) => op.id === targetOpId);
      const targetLabel = targetOp?.name || "Operador";
      let resolvedContext =
        tenant && currentOperatorId
          ? cachedDealContext(tenant, currentOperatorId, transferTargetChat.id)
          : undefined;
      if (!resolvedContext && tenant && currentOperatorId) {
        resolvedContext = await fetchDealContext(
          tenant,
          currentOperatorId,
          transferTargetChat.id,
        ).catch(() => undefined);
      }

      const currentDeal = resolveTransferTargetDeal(resolvedContext);
      const dealPerms = getPermittedDealActions(
        {
          canViewCrm,
          canCloseDeals,
          canEditDeals,
          canMoveStages,
          canSendToHiddenStagesOrPipelines: Boolean(
            permissions?.crm?.canSendToHiddenStagesOrPipelines,
          ),
        },
        currentDeal?.status,
      );

      const shouldPromptTransferReason =
        isManualTransferReasonRequired(tenant) && targetOpId !== currentOperatorId;

      if ((currentDeal && dealPerms.hasAnyAction) || shouldPromptTransferReason) {
        const chatToTransfer = transferTargetChat;
        setTransferTargetChat(null);
        setTransferSearch("");
        setHighlightedTransferOpId(null);
        setTransferInitialMeta(null);
        setPendingTransferIntent({
          conversationId: chatToTransfer.id,
          contactName: chatToTransfer.name,
          sectorName: null,
          targetOperatorId: targetOpId,
          targetLabel,
          currentDeal: currentDeal && dealPerms.hasAnyAction ? currentDeal : null,
        });
        return;
      }

      const ok = await transferChat(transferTargetChat.id, null, targetOpId);
      if (ok) {
        setTransferTargetChat(null);
        setTransferSearch("");
        setHighlightedTransferOpId(null);
        setTransferInitialMeta(null);
        if (selectedChatId === transferTargetChat.id) {
          setView("list");
          setSelectedChatId(null);
        }
      }
    } finally {
      setTransferSubmitting(false);
    }
  };

  // Templates Meta Aprovados
  const [metaTemplates, setMetaTemplates] = useState<ApprovedMetaTemplate[]>([]);
  const [metaTemplateCustomGroups, setMetaTemplateCustomGroups] = useState<string[]>([]);
  const [metaTemplatesLoading, setMetaTemplatesLoading] = useState(false);
  const [showMetaTemplateModal, setShowMetaTemplateModal] = useState(false);

  const ensureMiniChatDealReady = async (convId: string): Promise<boolean> => {
    if (!convId || convId === "valentina" || convId === "__resolving__") return true;
    try {
      const reqState = await fetchDealRequirement(convId);
      if (reqState.pending) {
        toast.error(
          reqState.currentRequired
            ? "Selecione a negociação atual deste atendimento antes de enviar mensagens ou templates."
            : "Vincule ou crie uma negociação no CRM antes de enviar mensagens ou templates.",
        );
        setOpen(false);
        setActiveView("chat");
        if (location.pathname !== "/") navigate({ to: "/" });
        return false;
      }
    } catch {}
    return true;
  };

  const loadMetaTemplates = async (convId: string) => {
    if (!(await ensureMiniChatDealReady(convId))) {
      setShowMetaTemplateModal(false);
      return;
    }
    setMetaTemplatesLoading(true);
    try {
      const res = await fetch(
        `${BACKEND_URL}/api/whatsapp/meta-state?conversationId=${encodeURIComponent(convId)}&templates=1`,
        { credentials: "include" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Falha ao carregar templates da Meta");
      setMetaTemplates(
        (data.templates || []).filter((item: { supported: boolean }) => item.supported)
      );
      setMetaTemplateCustomGroups(
        Array.isArray(data.customGroups) ? data.customGroups : []
      );
      if (data.window) setMetaWindowOpen(data.window.open === true);
    } catch (err: any) {
      toast.error(err.message || "Erro ao consultar templates aprovados");
    } finally {
      setMetaTemplatesLoading(false);
    }
  };

  const handleSendMetaTemplate = async (
    template: ApprovedMetaTemplate,
    parameters: string[],
  ): Promise<boolean> => {
    try {
      if (selected && !(await ensureMiniChatDealReady(selected.id))) {
        return false;
      }
      if (
        selected &&
        selected.id !== "valentina" &&
        selected.id !== "__resolving__" &&
        (selected.queue !== "meus" || selected.operatorId !== currentOperatorId)
      ) {
        await captureChat(selected.id);
      }
      const sent = await sendMessage("", false, undefined, null, {
        name: template.name,
        language: template.language,
        parameters: parameters.map((v) => v.trim()),
      });
      if (sent) {
        setShowMetaTemplateModal(false);
        toast.success("Template Meta enviado com sucesso!");
        return true;
      }
      return false;
    } catch (err: any) {
      toast.error(err.message || "Falha ao disparar template");
      return false;
    }
  };

  const isWidgetAllowed = shouldShowMiniChatWidget({
    activeView,
    pathname: location.pathname,
    isAuthenticated,
    isMobile,
  });

  const [isSuppressed, setIsSuppressed] = useState(false);

  useEffect(() => {
    const handleSuppressed = (event: Event) => {
      const custom = event as CustomEvent<{ suppressed?: boolean }>;
      setIsSuppressed(Boolean(custom.detail?.suppressed));
    };
    window.addEventListener("crm:set-chat-widget-suppressed", handleSuppressed);
    return () => window.removeEventListener("crm:set-chat-widget-suppressed", handleSuppressed);
  }, []);

  // Publicar estado do mini chat para que useChatState saiba se a conversa está visível na tela
  useEffect(() => {
    if (typeof window !== "undefined") {
      (window as any).__miniChatState = {
        open,
        selectedChatId: view === "thread" ? selectedChatId : null,
      };
    }
  }, [open, view, selectedChatId]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined") {
        (window as any).__miniChatState = { open: false, selectedChatId: null };
      }
    };
  }, []);

  const visible =
    isWidgetAllowed &&
    canAccessView("chat") &&
    !isSuppressed;

  const assigned = conversations.filter(
    (conversation) =>
      conversation.id !== "valentina" &&
      !archivedIds.includes(conversation.id) &&
      ((conversation.queue === "meus" && conversation.operatorId === currentOperatorId) ||
       (conversation.walletOperatorId === currentOperatorId && conversation.queue !== "finalizados") ||
       openedChatIds.includes(conversation.id)),
  );

  const selected =
    view === "thread"
      ? (selectedChatId === "valentina"
          ? (aiConversation || ({
              id: "valentina",
              name: aiPersona.name,
              avatar: aiPersona.avatarUrl,
              channel: "whatsapp",
              queue: "meus",
              messages: [],
              lastMessageTime: "Agora",
              unreadCount: 0,
            } as any))
          : conversations.find((conversation) => conversation.id === selectedChatId) ||
            (resolvingThread
              ? ({
                  id: resolvingThread.conversationId || "__resolving__",
                  name: resolvingThread.name || "Iniciando atendimento...",
                  phone: resolvingThread.phone || "",
                  initials: (resolvingThread.name || "C").slice(0, 2).toUpperCase(),
                  initialsBg: "#10b981",
                  channel: "whatsapp",
                  queue: "meus",
                  messages: [],
                  lastMessageTime: "Agora",
                  unreadCount: 0,
                } as any)
              : undefined))
      : undefined;

  // ── Histórico completo de mensagens no Mini Chat + sincronização em tempo real ──
  useTrainingSurface("mini", (step) => {
    const conversation = conversations.find(c => c.id !== "valentina" && c.operatorId === currentOperatorId);
    if (!conversation) return false;
    setOpen(step.id !== "crm.mini-open");
    const thread = !["crm.mini-open", "crm.mini-list", "crm.mini-menu"].includes(step.id);
    setView(thread ? "thread" : "list");
    if (thread) setSelectedChatId(conversation.id);
    setContextMenu(step.id === "crm.mini-menu" ? { chatId: conversation.id, x: 250, y: 220 } : null);
    setShowMetaTemplateModal(step.id === "crm.mini-meta");
    if (step.id === "crm.mini-meta" && !metaTemplates.length && !metaTemplatesLoading) void loadMetaTemplates(conversation.id);
    return true;
  });
  const [history, setHistory] = useState<{ chatId: string; messages: Message[] } | null>(null);

  useEffect(() => {
    if (
      !open ||
      view !== "thread" ||
      !selected?.id ||
      selected.id === "valentina" ||
      selected.id === "__resolving__"
    ) {
      return;
    }
    const chatId = selected.id;
    let disposed = false;

    const fetchMessages = async () => {
      if (disposed || document.hidden) return;
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/chats/${encodeURIComponent(chatId)}/messages?limit=100`,
          { credentials: "include", cache: "no-store" },
        );
        if (!res.ok || disposed) return;
        const data = await res.json();
        if (disposed || !Array.isArray(data?.messages)) return;
        setHistory((prev) => {
          const base = prev && prev.chatId === chatId ? prev.messages : [];
          const byId = new Map<string, Message>(base.map((m) => [m.id, m]));
          for (const msg of data.messages as Message[]) {
            byId.set(msg.id, msg);
          }
          const merged = Array.from(byId.values()).sort((a, b) =>
            (a.sentAtISO || "").localeCompare(b.sentAtISO || ""),
          );
          return { chatId, messages: merged };
        });
      } catch {}
    };

    void fetchMessages();
    const pollTimer = window.setInterval(fetchMessages, 4000);
    window.addEventListener("chat:reconnected", fetchMessages);
    return () => {
      disposed = true;
      window.clearInterval(pollTimer);
      window.removeEventListener("chat:reconnected", fetchMessages);
    };
  }, [open, view, selected?.id]);

  // Mescla mensagens carregadas do histórico com as mensagens em tempo real de `selected.messages`
  const threadMessages = useMemo<Message[]>(() => {
    if (!selected) return [];
    if (selected.id === "valentina") {
      const base = selected.messages || [];
      if (showOlderValentinaDays) return base;
      return base.filter((m) => {
        if (m.id === "val_welcome") return true;
        return !isValentinaMessageArchived(m, currentBrtDateStr, valentinaResetAt);
      });
    }
    if (
      selected.id === "__resolving__" ||
      !history ||
      history.chatId !== selected.id
    ) {
      return selected.messages || [];
    }
    const map = new Map<string, Message>();
    for (const msg of history.messages) {
      map.set(msg.id, msg);
    }
    for (const msg of selected.messages || []) {
      const existing = map.get(msg.id);
      map.set(msg.id, existing ? { ...existing, ...msg } : msg);
    }
    return Array.from(map.values()).sort((a, b) => {
      if (!a.sentAtISO) return 1;
      if (!b.sentAtISO) return -1;
      return a.sentAtISO.localeCompare(b.sentAtISO);
    });
  }, [selected, history, showOlderValentinaDays, currentBrtDateStr, valentinaResetAt]);

  // Identifica a última mensagem recebida do cliente (side === 'in')
  const lastInboundMessage = useMemo<Message | null>(() => {
    for (let i = threadMessages.length - 1; i >= 0; i--) {
      const msg = threadMessages[i];
      if (
        msg &&
        msg.side === "in" &&
        !msg.isInternalNote &&
        msg.author !== "Sistema" &&
        !(msg as any).isWarning
      ) {
        return msg;
      }
    }
    return null;
  }, [threadMessages]);

  // Limpar gravação e modal de template ao trocar de conversa ou fechar
  useEffect(() => {
    if (document.documentElement.dataset.trainingStep !== "crm.mini-meta") {
      setShowMetaTemplateModal(false);
    }
    setShowValOlderPrompt(false);
    setShowOlderValentinaDays(false);
    setCurrentBrtDateStr(getBrtTodayDateStr());
    discardRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, open, view]);

  const query = search.trim().toLocaleLowerCase("pt-BR");
  const filtered = [...assigned]
    .sort((a, b) => compareConversationsForList(a as any, b as any, currentOperatorId))
    .filter(
      (conversation) =>
        !query ||
        conversation.name.toLocaleLowerCase("pt-BR").includes(query) ||
        conversation.phone?.includes(query),
    );

  const showAiAssistant =
    !query ||
    aiPersona.name.toLocaleLowerCase("pt-BR").includes(query) ||
    "ia".includes(query) ||
    "assistente".includes(query) ||
    "fagner".includes(query) ||
    "valentina".includes(query);

  const aiUnreadCount = aiConversation?.unreadCount || 0;
  const unread =
    assigned.reduce(
      (total, conversation) => total + (conversation.unreadCount || 0),
      0,
    ) + aiUnreadCount;

  // Garante guarda de eventos no body (wheel, touchmove, focusin/focusout) para uso simultâneo com modais
  useEffect(() => {
    ensureMiniChatBodyEventGuard();
  }, []);

  // Resetar ao trocar de tenant
  useEffect(() => {
    setOpen(false);
    setView("list");
    setResolvingThread(null);
    setOpenedChatIds([]);
    setDraft("");
    setSearch("");
  }, [tenant]);

  // Fechar no Escape (respeitando modais abertos em segundo plano)
  useEffect(() => {
    if (!open || !visible) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;

      if (transferTargetChat) {
        event.stopPropagation();
        setTransferTargetChat(null);
        return;
      }
      if (showMetaTemplateModal) {
        event.stopPropagation();
        setShowMetaTemplateModal(false);
        return;
      }
      if (recordingState !== "idle") {
        event.stopPropagation();
        discardRecording();
        return;
      }
      if (contextMenu) {
        event.stopPropagation();
        setContextMenu(null);
        return;
      }
      if (previewImage || previewVideo) {
        event.stopPropagation();
        setPreviewImage(null);
        setPreviewVideo(null);
        return;
      }

      const activeEl = document.activeElement as HTMLElement | null;
      const isFocusedInsideMiniChat = Boolean(activeEl?.closest?.("[data-crm-chat-widget]"));
      const hasOtherOpenDialog = Boolean(
        document.querySelector('[role="dialog"][data-state="open"], [data-crm-interactive-portal]'),
      );

      // Se outro modal está aberto e o foco não está no Mini Chat, deixa o Escape atuar apenas no modal
      if (hasOtherOpenDialog && !isFocusedInsideMiniChat) {
        return;
      }

      if (isFocusedInsideMiniChat) {
        event.stopPropagation();
      }

      if (view === "thread") {
        setResolvingThread(null);
        setView("list");
      } else {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    open,
    visible,
    view,
    previewImage,
    previewVideo,
    contextMenu,
    transferTargetChat,
    showMetaTemplateModal,
    recordingState,
    discardRecording,
  ]);

  // Listener para eventos globais crm:open-mini-chat e open-crm-chat-widget
  useEffect(() => {
    const handleOpenMiniChat = (event: Event) => {
      const custom = event as CustomEvent<{
        conversationId?: string;
        contactId?: string;
        contactPhoneId?: string;
        dealId?: string;
        phone?: string;
        name?: string;
      }>;
      const detail = custom.detail || {};
      const hasSpecificTarget = Boolean(
        detail.conversationId ||
        detail.contactId ||
        detail.contactPhoneId ||
        detail.dealId ||
        detail.phone ||
        detail.name,
      );

      setOpen(true);

      if (!hasSpecificTarget) {
        return;
      }

      // Entra imediatamente na tela de thread da pessoa selecionada (nunca cai na lista geral)
      setView("thread");

      const currentList = conversationsRef.current;
      const cleanPhone = detail.phone ? detail.phone.replace(/\D/g, "") : "";
      const localMatch =
        (detail.conversationId
          ? currentList.find((c) => c.id === detail.conversationId)
          : undefined) ||
        (detail.contactPhoneId
          ? currentList.find((c) => c.contactPhoneId === detail.contactPhoneId)
          : undefined) ||
        (detail.contactId && cleanPhone.length >= 8
          ? currentList.find((c) => {
              if (c.contactId !== detail.contactId) return false;
              const cPhone = c.phone?.replace(/\D/g, "");
              return Boolean(
                cPhone &&
                  cPhone.length >= 8 &&
                  (cPhone.includes(cleanPhone) || cleanPhone.includes(cPhone)),
              );
            })
          : undefined) ||
        (detail.contactId && !cleanPhone && !detail.contactPhoneId
          ? currentList.find((c) => c.contactId && c.contactId === detail.contactId)
          : undefined) ||
        (cleanPhone.length >= 8
          ? currentList.find((c) => {
              const cPhone = c.phone?.replace(/\D/g, "");
              return (
                cPhone &&
                cPhone.length >= 8 &&
                (cPhone.includes(cleanPhone) || cleanPhone.includes(cPhone))
              );
            })
          : undefined);

      const initialConvId = detail.conversationId || localMatch?.id;
      if (initialConvId === "valentina") {
        setResolvingThread(null);
        setSelectedChatId("valentina");
        markAsRead("valentina");
        return;
      }
      setResolvingThread({
        conversationId: initialConvId,
        name: detail.name || localMatch?.name || "Atendimento",
        phone: detail.phone || localMatch?.phone || "",
      });

      if (initialConvId) {
        unarchiveInMiniChat(initialConvId);
        setOpenedChatIds((prev) =>
          prev.includes(initialConvId) ? prev : [...prev, initialConvId],
        );
        setSelectedChatId(initialConvId);
        markAsRead(initialConvId);
      }

      void (async () => {
        try {
          let resolvedConvId = initialConvId || null;

          // 1. Se contactId foi informado (ou se ainda não temos conversa), garante/inicia conversa do contato (e do número específico)
          if (detail.contactId && !detail.conversationId) {
            const res = await fetch(
              `${BACKEND_URL}/api/contacts/${encodeURIComponent(detail.contactId)}/conversations`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                  dealId: detail.dealId || undefined,
                  contactPhoneId: detail.contactPhoneId || undefined,
                  phone: detail.phone || undefined,
                  autoCapture: false,
                }),
              },
            );
            if (res.ok) {
              const data = await res.json();
              if (data?.conversationId) {
                resolvedConvId = data.conversationId;
              }
            }
          }

          // 2. Se ainda não há conversationId e dealId foi informado, resolve/cria contato e conversa da negociação
          if (!resolvedConvId && detail.dealId) {
            const res = await fetch(
              `${BACKEND_URL}/api/crm/deals/${encodeURIComponent(detail.dealId)}/conversations`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                  ensure: true,
                  autoCapture: false,
                  contactId: detail.contactId || undefined,
                  contactPhoneId: detail.contactPhoneId || undefined,
                  phone: detail.phone || undefined,
                  name: detail.name || undefined,
                }),
              },
            );
            if (res.ok) {
              const data = await res.json();
              if (data?.conversationId) {
                resolvedConvId = data.conversationId;
              }
            }
          }

          // 3. Se ainda não há conversationId mas temos telefone ou nome, localiza ou cria o contato e inicia a conversa
          if (!resolvedConvId && (detail.phone || detail.name)) {
            let targetContactId: string | null = null;
            const searchQuery = (detail.phone || detail.name || "").trim();
            if (searchQuery) {
              const searchRes = await fetch(
                `${BACKEND_URL}/api/contacts?search=${encodeURIComponent(searchQuery)}&limit=5`,
                { credentials: "include" },
              );
              if (searchRes.ok) {
                const searchData = await searchRes.json();
                const list = Array.isArray(searchData?.contacts)
                  ? searchData.contacts
                  : Array.isArray(searchData)
                    ? searchData
                    : [];
                if (list.length > 0) {
                  targetContactId = list[0].id;
                }
              }
            }

            if (!targetContactId) {
              const createContactRes = await fetch(`${BACKEND_URL}/api/contacts`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                  name: detail.name?.trim() || detail.phone?.trim() || "Contato CRM",
                  dealId: detail.dealId,
                  phone: detail.phone?.trim() || null,
                }),
              });
              if (createContactRes.ok) {
                const createdContact = await createContactRes.json();
                targetContactId = createdContact?.contactId || createdContact?.contact?.id || createdContact?.id || null;
              }
            }

            if (targetContactId) {
              const convRes = await fetch(
                `${BACKEND_URL}/api/contacts/${encodeURIComponent(targetContactId)}/conversations`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  credentials: "include",
                  body: JSON.stringify({
                    dealId: detail.dealId || undefined,
                    autoCapture: false,
                  }),
                },
              );
              if (convRes.ok) {
                const convData = await convRes.json();
                if (convData?.conversationId) {
                  resolvedConvId = convData.conversationId;
                }
              }
            }
          }

          if (resolvedConvId) {
            setResolvingThread((prev) =>
              prev ? { ...prev, conversationId: resolvedConvId! } : null,
            );
            unarchiveInMiniChat(resolvedConvId);
            setOpenedChatIds((prev) =>
              prev.includes(resolvedConvId!) ? prev : [...prev, resolvedConvId!],
            );
            setSelectedChatId(resolvedConvId);
            setView("thread");
            await refreshConversations(resolvedConvId);
            markAsRead(resolvedConvId);
            setResolvingThread(null);
          } else {
            toast.error("Não foi possível abrir o atendimento selecionado.");
            setResolvingThread(null);
          }
        } catch (err) {
          console.error("[CrmChatWidget] Erro ao abrir conversa no Mini Chat:", err);
          setResolvingThread(null);
        }
      })();
    };

    window.addEventListener("crm:open-mini-chat", handleOpenMiniChat);
    window.addEventListener("open-crm-chat-widget", handleOpenMiniChat);
    return () => {
      window.removeEventListener("crm:open-mini-chat", handleOpenMiniChat);
      window.removeEventListener("open-crm-chat-widget", handleOpenMiniChat);
    };
  }, [markAsRead, refreshConversations, setSelectedChatId]);

  // Desbloqueio imediato da janela de 24h assim que uma mensagem recente do cliente é detectada
  useEffect(() => {
    if (
      !open ||
      activeProvider !== "meta" ||
      selected?.channel !== "whatsapp" ||
      isSiteConversationId(selected?.id) ||
      !lastInboundMessage
    ) {
      return;
    }
    const sentTime = lastInboundMessage.sentAtISO
      ? new Date(lastInboundMessage.sentAtISO).getTime()
      : NaN;
    const isWithin24h = !isNaN(sentTime) && Date.now() - sentTime < 24 * 60 * 60 * 1000;
    if (isWithin24h) {
      setMetaWindowOpen(true);
    }
  }, [open, activeProvider, selected?.id, selected?.channel, lastInboundMessage?.id, lastInboundMessage?.sentAtISO]);

  // Validação de janela de 24h na Meta API (reativa a novas mensagens do cliente)
  useEffect(() => {
    if (
      !open ||
      activeProvider !== "meta" ||
      selected?.channel !== "whatsapp" ||
      isSiteConversationId(selected?.id) ||
      selected?.id === "valentina" ||
      selected?.id === "__resolving__"
    ) {
      setMetaWindowOpen(null);
      currentMetaChatIdRef.current = null;
      return;
    }
    const conversationId = selected.id;
    let cancelled = false;
    if (currentMetaChatIdRef.current !== conversationId) {
      currentMetaChatIdRef.current = conversationId;
      setMetaWindowOpen(null);
    }
    const refresh = async () => {
      try {
        const response = await fetch(
          `/api/whatsapp/meta-state?conversationId=${encodeURIComponent(conversationId)}`,
          { credentials: "include", cache: "no-store" },
        );
        const data = response.ok ? await response.json() : null;
        if (!cancelled) {
          const isOpen =
            data?.activeProvider === "meta" ? data.window?.open === true : response.ok;
          setMetaWindowOpen(isOpen);
        }
      } catch {
        if (!cancelled) setMetaWindowOpen(false);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, activeProvider, selected?.id, selected?.channel, lastInboundMessage?.id]);

  // Pré-carrega silenciosamente os templates aprovados da Meta quando houver falha 130472 / 131049 na conversa
  useEffect(() => {
    if (
      !open ||
      activeProvider !== "meta" ||
      selected?.channel !== "whatsapp" ||
      !selected?.id ||
      selected.id === "valentina" ||
      selected.id === "__resolving__" ||
      metaTemplates.length > 0 ||
      metaTemplatesLoading
    ) {
      return;
    }
    const hasMarketingRestriction = threadMessages.some((msg) => {
      const ov = messageStatusOverrides[msg.id];
      const st = ov?.status || msg.status;
      const err = ov?.error ?? msg.errorMessage;
      return st === "failed" && isMetaExperimentError(err);
    });
    if (!hasMarketingRestriction) return;

    let cancelled = false;
    setMetaTemplatesLoading(true);
    fetch(
      `${BACKEND_URL}/api/whatsapp/meta-state?conversationId=${encodeURIComponent(selected.id)}&templates=1`,
      { credentials: "include" },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setMetaTemplates(
          (data.templates || []).filter((item: { supported: boolean }) => item.supported),
        );
        setMetaTemplateCustomGroups(
          Array.isArray(data.customGroups) ? data.customGroups : [],
        );
        if (data.window) setMetaWindowOpen(data.window.open === true);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setMetaTemplatesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    activeProvider,
    selected?.id,
    selected?.channel,
    threadMessages,
    messageStatusOverrides,
    metaTemplates.length,
    metaTemplatesLoading,
  ]);

  // Scroll automático ao final da conversa (sempre começa da mensagem/imagem mais recente, de baixo para cima)
  const threadScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevThreadChatIdRef = useRef<string | null>(null);
  const prevThreadHistoryChatIdRef = useRef<string | null>(null);
  const prevThreadLastMsgIdRef = useRef<string | null>(null);
  const threadOpenedAtRef = useRef<number>(0);
  const shouldStickThreadToBottomRef = useRef<boolean>(true);

  const scrollThreadToBottom = useCallback((instant = true) => {
    const el = threadScrollContainerRef.current;
    if (el) {
      if (instant) {
        el.scrollTop = el.scrollHeight;
      } else {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      }
    }
    endRef.current?.scrollIntoView({ behavior: instant ? "auto" : "smooth", block: "end" });
  }, []);

  const lastThreadScrollTopRef = useRef<number>(0);
  const isLoadingOlderValRef = useRef<boolean>(false);

  const handleThreadScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      shouldStickThreadToBottomRef.current = distanceFromBottom <= 140;

      const prevTop = lastThreadScrollTopRef.current;
      lastThreadScrollTopRef.current = el.scrollTop;

      if (selected?.id === "valentina" && !showOlderValentinaDays) {
        if (el.scrollTop < prevTop && el.scrollTop <= 80) {
          setShowValOlderPrompt(true);
        } else if (el.scrollTop > prevTop && el.scrollTop > 140) {
          setShowValOlderPrompt(false);
        }
      }
    },
    [selected?.id, showOlderValentinaDays]
  );

  const handleThreadWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (selected?.id !== "valentina" || showOlderValentinaDays) return;
      const el = e.currentTarget;
      if (e.deltaY < 0 && el.scrollTop <= 100) {
        setShowValOlderPrompt(true);
      } else if (e.deltaY > 20 && el.scrollTop > 100) {
        setShowValOlderPrompt(false);
      }
    },
    [selected?.id, showOlderValentinaDays]
  );

  const handleLoadOlderValentina = useCallback(async () => {
    if (loadingOlderValentina) return;
    isLoadingOlderValRef.current = true;
    setLoadingOlderValentina(true);
    try {
      await reloadValentinaHistory(250);
      setShowOlderValentinaDays(true);
      setShowValOlderPrompt(false);
    } finally {
      setLoadingOlderValentina(false);
      requestAnimationFrame(() => {
        const el = threadScrollContainerRef.current;
        if (el) {
          el.scrollTop = 0;
        }
        isLoadingOlderValRef.current = false;
      });
    }
  }, [loadingOlderValentina, reloadValentinaHistory]);

  const handleThreadMediaLoad = useCallback(
    (e: React.SyntheticEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target || (target.tagName !== "IMG" && target.tagName !== "VIDEO")) return;
      if (isLoadingOlderValRef.current) return;
      if (Date.now() - threadOpenedAtRef.current < 3000 || shouldStickThreadToBottomRef.current) {
        scrollThreadToBottom(true);
        requestAnimationFrame(() => scrollThreadToBottom(true));
      }
    },
    [scrollThreadToBottom],
  );

  useEffect(() => {
    if (!open || view !== "thread" || !selected?.id) {
      prevThreadChatIdRef.current = null;
      prevThreadHistoryChatIdRef.current = null;
      prevThreadLastMsgIdRef.current = null;
      return;
    }

    const currentChatId = selected.id;
    const isNewChat = currentChatId !== prevThreadChatIdRef.current;
    const historyLoadedForCurrent =
      history?.chatId === currentChatId && prevThreadHistoryChatIdRef.current !== currentChatId;
    const lastMsg = threadMessages.length > 0 ? threadMessages[threadMessages.length - 1] : null;
    const lastMsgId = lastMsg ? lastMsg.clientMessageId || lastMsg.id : null;
    const hasNewLastMsg = lastMsgId !== null && lastMsgId !== prevThreadLastMsgIdRef.current;

    prevThreadChatIdRef.current = currentChatId;
    if (history?.chatId === currentChatId) {
      prevThreadHistoryChatIdRef.current = currentChatId;
    }
    prevThreadLastMsgIdRef.current = lastMsgId;

    if (isLoadingOlderValRef.current) return;

    if (isNewChat || historyLoadedForCurrent) {
      threadOpenedAtRef.current = Date.now();
      shouldStickThreadToBottomRef.current = true;
      scrollThreadToBottom(true);
      const rafId = requestAnimationFrame(() => scrollThreadToBottom(true));
      const t1 = setTimeout(() => scrollThreadToBottom(true), 60);
      const t2 = setTimeout(() => scrollThreadToBottom(true), 190);
      const t3 = setTimeout(() => scrollThreadToBottom(true), 350);
      return () => {
        cancelAnimationFrame(rafId);
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
    }

    if (hasNewLastMsg) {
      shouldStickThreadToBottomRef.current = true;
      scrollThreadToBottom(false);
      const t1 = setTimeout(() => scrollThreadToBottom(true), 100);
      return () => clearTimeout(t1);
    }
  }, [open, view, selected?.id, history?.chatId, history?.messages?.length, threadMessages, scrollThreadToBottom]);

  // Posição horizontal do widget (distância em px a partir da borda direita da viewport)
  const STORAGE_KEY = "crm_chat_widget_right_offset";
  const [rightOffset, setRightOffset] = useState<number>(() => {
    if (typeof window === "undefined") return 20;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        const val = parseFloat(saved);
        if (!isNaN(val) && isFinite(val) && val >= 0) return val;
      }
    } catch {}
    return 20;
  });

  const [isDragging, setIsDragging] = useState(false);
  const dragInfoRef = useRef<{
    startX: number;
    initialRight: number;
    moved: boolean;
  }>({ startX: 0, initialRight: 20, moved: false });
  const buttonRef = useRef<HTMLButtonElement>(null);

  const startDrag = (e: React.PointerEvent) => {
    // Permite apenas o botão principal (esquerdo) ou toque
    if (e.button !== 0) return;

    const target = e.target as HTMLElement;
    const isMainTrigger = Boolean(target.closest("[data-drag-trigger]"));
    // Se não for o botão principal e for um elemento interativo interno, não inicia arrasto
    if (!isMainTrigger && target.closest("button, input, textarea, a, select")) {
      return;
    }

    e.preventDefault();
    dragInfoRef.current = {
      startX: e.clientX,
      initialRight: rightOffset,
      moved: false,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - dragInfoRef.current.startX;
      if (!dragInfoRef.current.moved && Math.abs(deltaX) > 3) {
        dragInfoRef.current.moved = true;
        setIsDragging(true);
      }

      if (dragInfoRef.current.moved) {
        const buttonWidth = buttonRef.current?.offsetWidth || 170;
        const minRight = 16;
        const maxRight = Math.max(minRight, window.innerWidth - buttonWidth - 16);
        // deltaX < 0 significa que arrastou para a esquerda -> aumenta a distância da direita
        const newRight = dragInfoRef.current.initialRight - deltaX;
        const clamped = Math.max(minRight, Math.min(newRight, maxRight));
        setRightOffset(clamped);
      }
    };

    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);

      if (dragInfoRef.current.moved) {
        setIsDragging(false);
        setRightOffset((current) => {
          try {
            localStorage.setItem(STORAGE_KEY, current.toString());
          } catch {}
          return current;
        });
        setTimeout(() => {
          dragInfoRef.current.moved = false;
        }, 80);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  // Ajusta automaticamente a posição caso a janela do navegador seja redimensionada
  useEffect(() => {
    const handleResize = () => {
      const buttonWidth = buttonRef.current?.offsetWidth || 170;
      const minRight = 16;
      const maxRight = Math.max(minRight, window.innerWidth - buttonWidth - 16);
      setRightOffset((prev) => Math.max(minRight, Math.min(prev, maxRight)));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Calcula se o pop-up (400px) ultrapassaria o limite esquerdo da tela ao mover o chat para a esquerda
  const popupWidth = typeof window !== "undefined" ? Math.min(400, window.innerWidth - 32) : 400;
  const popupShiftX =
    typeof window !== "undefined"
      ? Math.max(0, 16 - (window.innerWidth - rightOffset - popupWidth))
      : 0;

  if (!visible) return null;

  const fullChatHref =
    view === "thread" && selectedChatId
      ? selectedChatId === "valentina"
        ? "/chat/assistente"
        : buildChatRoutePath(selectedChatId)
      : "/chat";

  const openFullChat = () => {
    setOpen(false);
    setActiveView("chat");
    if (location.pathname !== "/") navigate({ to: "/" });
  };

  const selectConversation = (conversation: Conversation) => {
    setSelectedChatId(conversation.id);
    markAsRead(conversation.id);
    setDraft("");
    setView("thread");
  };

  const handleOpenWarningChat = (clientId?: string, clientName?: string) => {
    const cleanId = clientId?.trim() || "";
    const cleanName = clientName?.trim() || "";
    if (!cleanId && !cleanName) return;

    const localMatch =
      (cleanId ? conversations.find((c) => c.id === cleanId) : undefined) ||
      (cleanName
        ? conversations.find(
            (c) =>
              c.id !== "valentina" &&
              c.name.trim().toLocaleLowerCase("pt-BR") === cleanName.toLocaleLowerCase("pt-BR"),
          )
        : undefined);

    const resolvedId = localMatch?.id || cleanId;
    if (localMatch && resolvedId) {
      unarchiveInMiniChat(resolvedId);
      setOpenedChatIds((prev) => (prev.includes(resolvedId) ? prev : [...prev, resolvedId]));
      setSelectedChatId(resolvedId);
      markAsRead(resolvedId);
      setDraft("");
      setResolvingThread(null);
      setView("thread");
      void refreshConversations(resolvedId).catch(() => {});
      return;
    }

    window.dispatchEvent(
      new CustomEvent("crm:open-mini-chat", {
        detail: {
          conversationId: resolvedId || undefined,
          name: cleanName || undefined,
        },
      }),
    );
  };

  const handleOpenCrmDeal = (dealId?: string) => {
    const cleanDealId = dealId?.trim();
    if (!cleanDealId) return;
    setActiveView("crm");
    navigate({
      to: "/crm/deals/$dealId",
      params: { dealId: cleanDealId },
      search: { from: "crm" },
    });
  };

  const handleVigosCallClick = (clientName?: string, conversationId?: string) => {
    const operatorName =
      operatorProfile?.name ||
      operators.find((op) => op.id === currentOperatorId)?.name ||
      "Agente";
    if (conversationId) {
      logSystemEvent(
        conversationId,
        `Clique no botão de ligação (VigosPhone) para ${clientName || "o cliente"} por ${operatorName}`,
      );
    }
    toast.success(`Abrindo VigosPhone para ligar para ${clientName || "o cliente"}...`);
  };

  const metaRestricted =
    selected?.id !== "valentina" &&
    selected?.id !== "__resolving__" &&
    activeProvider === "meta" &&
    selected?.channel === "whatsapp" &&
    metaWindowOpen !== true;

  const handleSend = async () => {
    const text = draft.trim();
    if (
      !text ||
      sending ||
      metaRestricted ||
      !selected ||
      selected.id === "__resolving__" ||
      selected.id !== selectedChatId
    ) {
      return;
    }
    if (!(await ensureMiniChatDealReady(selected.id))) {
      return;
    }
    setSending(true);
    setDraft("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    textareaRef.current?.focus();
    try {
      if (
        selected.id !== "valentina" &&
        (selected.queue !== "meus" || selected.operatorId !== currentOperatorId)
      ) {
        await captureChat(selected.id);
      }
      const ok = await sendMessage(text);
      if (!ok) {
        setDraft(text);
      }
    } finally {
      setSending(false);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 50);
    }
  };

  const handleSendAudio = async () => {
    if (
      !audioBlob ||
      sending ||
      metaRestricted ||
      !selected ||
      selected.id === "__resolving__" ||
      selected.id !== selectedChatId
    ) {
      return;
    }
    if (!(await ensureMiniChatDealReady(selected.id))) {
      return;
    }
    setSending(true);
    try {
      if (
        selected.id !== "valentina" &&
        (selected.queue !== "meus" || selected.operatorId !== currentOperatorId)
      ) {
        await captureChat(selected.id);
      }
      const ext = audioBlob.type.includes("ogg")
        ? "ogg"
        : audioBlob.type.includes("mp4")
          ? "mp4"
          : "webm";
      const mimeType = audioBlob.type || "audio/webm";
      const audioFile = new File([audioBlob], `audio-${Date.now()}.${ext}`, {
        type: mimeType,
        lastModified: Date.now(),
      });
      const ok = await sendMessage("", false, [audioFile]);
      if (ok) {
        discardRecording();
      }
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  };

  const handleTextareaInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
  };

  return (
    <>
      {/* Lightbox rápido para visualização de imagem ou vídeo */}
      <AnimatePresence>
        {(previewImage || previewVideo) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => {
              setPreviewImage(null);
              setPreviewVideo(null);
            }}
            data-crm-chat-widget
            aria-live="polite"
            className="fixed inset-0 z-[10060] pointer-events-auto flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm cursor-zoom-out"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-2xl border border-white/20 bg-black/60 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-label="Fechar visualização"
                onClick={() => {
                  setPreviewImage(null);
                  setPreviewVideo(null);
                }}
                className="absolute right-3 top-3 z-10 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/90 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
              {previewVideo ? (
                <video
                  src={previewVideo}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[85vh] max-w-[85vw] object-contain"
                />
              ) : (
                <img
                  src={previewImage!}
                  alt="Visualização ampliada"
                  className="max-h-[85vh] max-w-[85vw] object-contain"
                />
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className={`fixed md:bottom-0 z-[10050] pointer-events-auto flex flex-col items-end ${
          isDragging ? "select-none" : ""
        }`}
          style={{
            right: isMobile ? "12px" : `${rightOffset}px`,
            bottom: isMobile
              ? isAppShellPath(location.pathname)
                ? "calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 58px)"
                : "calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 12px)"
              : undefined,
            touchAction: "none",
          }}
          data-crm-chat-widget
          aria-live="polite"
        >
          {/* Janela Flutuante do Chat */}
          <AnimatePresence>
            {open && (
              <motion.section
                id="crm-chat-window"
                tabIndex={-1}
                aria-label="Conversas no CRM"
                initial={{ opacity: 0, y: 20, scale: 0.97, x: isMobile ? 0 : popupShiftX }}
                animate={{ opacity: 1, y: 0, scale: 1, x: isMobile ? 0 : popupShiftX }}
                exit={{ opacity: 0, y: 20, scale: 0.97, x: isMobile ? 0 : popupShiftX }}
                transition={{
                  duration: 0.22,
                  ease: [0.16, 1, 0.3, 1],
                  x: { duration: isDragging ? 0 : 0.15 },
                }}
                className="mb-2 flex h-[520px] md:h-[560px] max-h-[calc(100dvh-7.5rem)] md:max-h-[calc(100vh-5.5rem)] w-[calc(100vw-1.5rem)] sm:w-[400px] max-w-[calc(100vw-1.5rem)] md:max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-border/80 bg-card/98 shadow-2xl backdrop-blur-xl ring-1 ring-black/5 dark:ring-white/5 outline-none"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {selected ? (
                    // ══════════════════════════════════════════════════════════════
                    // TELA DA CONVERSA SELECIONADA (THREAD)
                    // ══════════════════════════════════════════════════════════════
                    <motion.div
                      key="thread-view"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 20 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                      className="flex h-full w-full flex-col"
                    >
                      {/* Cabeçalho da Conversa */}
                      <header
                        onPointerDown={startDrag}
                        className="flex h-14 shrink-0 items-center justify-between border-b border-border/70 bg-card/95 px-3 backdrop-blur-md cursor-grab active:cursor-grabbing select-none"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <SystemTooltip content="Voltar para a lista">
                            <button
                              type="button"
                              onClick={() => {
                                setResolvingThread(null);
                                setView("list");
                              }}
                              aria-label="Voltar às conversas"
                              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                            >
                              <ArrowLeft className="h-4 w-4" />
                            </button>
                          </SystemTooltip>

                          {selected.id === "valentina" ? (
                            <div className="relative shrink-0 select-none">
                              <AiAvatar
                                tenantId={tenant}
                                className="h-9 w-9 rounded-full border border-primary/40 shadow-xs"
                              />
                              <span className="absolute -bottom-0.5 -right-0.5 flex h-3 w-3 items-center justify-center rounded-full border border-card bg-primary">
                                <span className="h-1.5 w-1.5 rounded-full bg-white" />
                              </span>
                            </div>
                          ) : (
                            <CustomerAvatar
                              avatar={selected.avatar}
                              name={selected.name}
                              initials={selected.initials}
                              initialsBg={selected.initialsBg}
                              channel={selected.channel}
                              size="md"
                            />
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-bold text-foreground flex items-center gap-1.5">
                              {selected.id === "valentina" ? (
                                <>
                                  <span className="text-primary">{aiPersona.name}</span>
                                  <span className="px-1.5 py-0.2 rounded bg-primary text-primary-foreground text-[8px] font-black uppercase tracking-wider">
                                    IA
                                  </span>
                                </>
                              ) : (
                                <SystemTooltip content="Clique para copiar o nome do cliente">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (selected.name) {
                                        void navigator.clipboard?.writeText(selected.name);
                                        toast.success("Nome copiado!");
                                      }
                                    }}
                                    className="truncate text-left hover:text-primary transition-colors cursor-pointer"
                                  >
                                    {selected.name}
                                  </button>
                                </SystemTooltip>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-medium">
                              <span
                                className={`h-1.5 w-1.5 rounded-full animate-pulse ${
                                  selected.id === "valentina" ? "bg-primary" : "bg-emerald-500"
                                }`}
                              />
                              {selected.id !== "valentina" && selected.phone ? (
                                <SystemTooltip content="Clique para copiar o telefone">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void navigator.clipboard?.writeText(selected.phone);
                                      toast.success("Telefone copiado!");
                                    }}
                                    className="truncate text-left hover:text-foreground transition-colors cursor-pointer"
                                  >
                                    {selected.id === "__resolving__"
                                      ? `${selected.phone} · Preparando atendimento...`
                                      : `${selected.phone} · Em atendimento`}
                                  </button>
                                </SystemTooltip>
                              ) : (
                                <span
                                  className={`truncate ${
                                    selected.id === "valentina" && isValentinaTyping
                                      ? "text-primary font-semibold"
                                      : ""
                                  }`}
                                >
                                  {selected.id === "valentina"
                                    ? isValentinaTyping
                                      ? "Assistente Inteligente · Pensando..."
                                      : "Assistente Inteligente · Online"
                                    : selected.id === "__resolving__"
                                      ? "WhatsApp · Preparando atendimento..."
                                      : "WhatsApp · Em atendimento"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                      <div className="flex items-center gap-1">
                        {selected.id === "valentina" ? (
                          <SystemTooltip content={`Resetar ${aiPersona.name} (arquivar para anteriores)`}>
                            <button
                              type="button"
                              onClick={() => {
                                setShowOlderValentinaDays(false);
                                setShowValOlderPrompt(false);
                                void resetValentinaChat();
                              }}
                              aria-label={`Resetar ${aiPersona.name}`}
                              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                            >
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          </SystemTooltip>
                        ) : (
                          <>
                            {selected.id !== "__resolving__" &&
                              selected.channel === "whatsapp" &&
                              (sessionRole === "admin" ||
                                selected.operatorId === currentOperatorId ||
                                !selected.operatorId ||
                                selected.queue === "finalizados") && (
                                <WhatsappNumberPicker
                                  key={selected.id}
                                  compact
                                  conversationId={selected.id}
                                  version={selected.version ?? 1}
                                  connectionId={selected.whatsappConnectionId}
                                  onPrepared={async (id) => {
                                    await refreshConversations(id);
                                    setOpenedChatIds((prev) =>
                                      prev.includes(id) ? prev : [...prev, id],
                                    );
                                    setSelectedChatId(id);
                                  }}
                                />
                              )}
                            <SystemTooltip
                              content={
                                showSystemInfo
                                  ? "Ocultar informações do sistema"
                                  : "Mostrar informações do sistema"
                              }
                            >
                              <button
                                type="button"
                                onClick={() => setShowSystemInfo((v) => !v)}
                                aria-pressed={showSystemInfo}
                                aria-label={
                                  showSystemInfo
                                    ? "Ocultar informações do sistema"
                                    : "Mostrar informações do sistema"
                                }
                                className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
                                  showSystemInfo
                                    ? "bg-primary/15 text-primary"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                <CircleHelp className="h-4 w-4" />
                              </button>
                            </SystemTooltip>
                          </>
                        )}
                        <SystemTooltip content="Abrir no Chat completo">
                          <AppNavLink
                            href={fullChatHref}
                            onNavigate={openFullChat}
                            aria-label="Abrir no Chat"
                            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer inline-flex items-center justify-center"
                          >
                            <Maximize2 className="h-4 w-4" />
                          </AppNavLink>
                        </SystemTooltip>

                        <SystemTooltip content="Minimizar">
                          <button
                            type="button"
                            onClick={() => setOpen(false)}
                            data-tour="mini.controls" aria-label="Minimizar chat"
                            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                        </SystemTooltip>
                      </div>
                    </header>

                    {/* Corpo da Thread (Mensagens + Composer + Seletor Interno de Templates) */}
                    <div
                      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
                      onDragOver={(e) => {
                        if (
                          !hasDraggedFiles(e.dataTransfer) ||
                          !canSendInternalNotes ||
                          !selected?.id ||
                          selected.id === "valentina" ||
                          selected.id === "__resolving__"
                        ) {
                          return;
                        }
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "copy";
                      }}
                      onDrop={(e) => {
                        if (
                          !hasDraggedFiles(e.dataTransfer) ||
                          !canSendInternalNotes ||
                          !selected?.id ||
                          selected.id === "valentina" ||
                          selected.id === "__resolving__"
                        ) {
                          return;
                        }
                        e.preventDefault();
                        const dropped = Array.from(e.dataTransfer.files || []);
                        if (dropped.length > 0) {
                          enqueueInlineNoteFiles(selected.id, dropped);
                          setShowMetaTemplateModal(false);
                          setShowMiniNoteComposer(true);
                        }
                      }}
                    >
                      <AnimatePresence>
                        {showMetaTemplateModal && selected.id !== "valentina" && selected.id !== "__resolving__" && (
                          <MiniChatTemplateSelector
                            templates={metaTemplates}
                            customGroups={metaTemplateCustomGroups}
                            customerName={selected.name || "Cliente"}
                            operatorName={operatorProfile?.name || "Atendente"}
                            loading={metaTemplatesLoading}
                            onClose={() => setShowMetaTemplateModal(false)}
                            onSend={handleSendMetaTemplate}
                          />
                        )}
                      </AnimatePresence>

                      {/* Área de Mensagens com Balões Refinados */}
                      <div
                        ref={threadScrollContainerRef}
                        onScroll={handleThreadScroll}
                        onWheel={handleThreadWheel}
                        onLoadCapture={handleThreadMediaLoad}
                        className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-background/85 px-3 py-3.5 text-xs scrollbar-thin"
                      >
                        <AnimatePresence>
                          {selected.id === "valentina" &&
                            !showOlderValentinaDays &&
                            (showValOlderPrompt || loadingOlderValentina) && (
                              <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -10 }}
                                transition={{ duration: 0.16 }}
                                className="mb-2 flex justify-center sticky top-1 z-20"
                              >
                                <button
                                  type="button"
                                  onClick={handleLoadOlderValentina}
                                  disabled={loadingOlderValentina}
                                  className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-card/95 backdrop-blur-md px-3.5 py-1 text-[11px] font-semibold text-primary shadow-card hover:bg-primary hover:text-primary-foreground transition cursor-pointer disabled:opacity-60"
                                >
                                  {loadingOlderValentina ? (
                                    <>
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                      <span>Carregando anteriores...</span>
                                    </>
                                  ) : (
                                    <>
                                      <RotateCcw className="h-3 w-3" />
                                      <span>Ver anteriores</span>
                                    </>
                                  )}
                                </button>
                              </motion.div>
                            )}
                        </AnimatePresence>

                        {selected.id === "valentina" && showOlderValentinaDays && (
                          <div className="mb-2 flex justify-center">
                            <button
                              type="button"
                              onClick={() => {
                                setShowOlderValentinaDays(false);
                                setShowValOlderPrompt(false);
                                requestAnimationFrame(() => scrollThreadToBottom(true));
                              }}
                              className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                            >
                              <Clock className="h-2.5 w-2.5" />
                              <span>Ocultar anteriores</span>
                            </button>
                          </div>
                        )}

                        {selected.id === "__resolving__" ? (
                          <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
                            <Loader2 className="h-6 w-6 animate-spin text-primary mb-2" />
                            <p className="text-xs font-semibold text-foreground">
                              Abrindo conversa de {selected.name}...
                            </p>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              Sincronizando histórico do atendimento.
                            </p>
                          </div>
                        ) : threadMessages.length === 0 ? (
                          <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
                            <div className="grid h-10 w-10 place-items-center rounded-full bg-muted/80 mb-2 border border-border/50">
                              <MessageCircle className="h-5 w-5 text-muted-foreground/60" />
                            </div>
                            <p className="text-xs font-semibold text-foreground">Início da conversa</p>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              Nenhuma mensagem registrada nesta conversa.
                            </p>
                          </div>
                        ) : (() => {
                          const visibleThread = showSystemInfo
                            ? threadMessages
                            : threadMessages.filter(
                                (m: any) => !(m.author === "Sistema" || m.senderType === "system"),
                              );
                          const channelBoundaries = computeChannelBoundaryMarkers(visibleThread, {
                            id: selected.id,
                            channel: selected.channel,
                          });
                          return visibleThread.map((message: any, i: number) => {
                            const msgId = String(message.id || `mini-msg-${i}`);
                            const isMe = message.side === "out";
                            const isSystem =
                              message.author === "Sistema" || message.senderType === "system";
                            const boundary = channelBoundaries[i];
                            const prevBoundary = i > 0 ? channelBoundaries[i - 1] : null;
                            const prevReal = i > 0 ? visibleThread[i - 1] : null;
                            const isFirstInSiteRun =
                              Boolean(boundary?.isSiteOriginInWhatsapp) &&
                              (!prevBoundary?.isSiteOriginInWhatsapp || prevReal?.side !== message.side);

                            // Mensagem de Sistema (oculta por padrão quando o botão ? está desativado, agrupada quando em sequência)
                            if (isSystem) {
                              const prevMsg = i > 0 ? visibleThread[i - 1] : null;
                              const prevIsSystem = Boolean(
                                prevMsg &&
                                  (prevMsg.author === "Sistema" || prevMsg.senderType === "system"),
                              );
                              if (prevIsSystem) {
                                return null;
                              }

                              const systemGroup: Array<{ id: string; text: string; time: string }> =
                                [];
                              let systemAfterDivider = boundary?.afterDivider ?? null;
                              for (let j = i; j < visibleThread.length; j++) {
                                const cand = visibleThread[j];
                                if (
                                  !cand ||
                                  (cand.author !== "Sistema" && cand.senderType !== "system")
                                ) {
                                  break;
                                }
                                if (channelBoundaries[j]?.afterDivider) {
                                  systemAfterDivider = channelBoundaries[j].afterDivider;
                                }
                                systemGroup.push({
                                  id: cand.id || `mini-sys-${j}`,
                                  text: cand.text,
                                  time: cand.time,
                                });
                              }

                              return (
                                <React.Fragment key={message.id || i}>
                                  <SystemAnnotationBubble
                                    text={message.text}
                                    time={message.time}
                                    items={systemGroup}
                                  />
                                  {systemAfterDivider && (
                                    <ChannelTransitionDivider kind={systemAfterDivider} compact />
                                  )}
                                </React.Fragment>
                              );
                            }

                            // Nota Interna / Orientação da Supervisão
                            if (message.isInternalNote) {
                              const isSupervisorWhisper = Boolean(
                                message.isSupervisorWhisper ||
                                  (message.metaDetails as any)?.supervisorWhisper ||
                                  /\(Supervisão\)/i.test(message.author || "")
                              );
                              return (
                                <div key={message.id || i} className="flex justify-center my-1 w-full">
                                  <div
                                    className={`w-full max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs shadow-xs ${
                                      isSupervisorWhisper
                                        ? "border-2 border-primary/40 bg-primary/12 text-foreground"
                                        : "border border-amber-500/25 bg-amber-500/10 dark:bg-amber-950/40 dark:border-amber-500/30 text-amber-950 dark:text-amber-100"
                                    }`}
                                  >
                                    <div
                                      className={`flex items-center justify-between gap-1.5 text-[10px] font-bold uppercase tracking-wider mb-1 ${
                                        isSupervisorWhisper
                                          ? "text-primary"
                                          : "text-amber-700 dark:text-amber-400"
                                      }`}
                                    >
                                      <span className="flex items-center gap-1.5">
                                        <Lock className="h-3 w-3 shrink-0" />
                                        {isSupervisorWhisper
                                          ? `Orientação da Supervisão (${message.author || "Supervisão"})`
                                          : message.author
                                            ? `Anotação interna — ${message.author}`
                                            : "Nota interna"}
                                      </span>
                                      <span>{message.time}</span>
                                    </div>
                                    <div
                                      onContextMenu={(e) => handleMessageContextMenu(e, msgId, message)}
                                      className="leading-relaxed font-medium"
                                    >
                                      <MiniMediaRenderer
                                        text={message.text}
                                        isMe={false}
                                        onImageClick={(url) => setPreviewImage(url)}
                                        transcription={message.mediaInterpretation}
                                        messageRowId={message.id}
                                      />
                                    </div>
                                  </div>
                                </div>
                              );
                            }

                            const quotedTarget = message.quotedMessageId
                              ? threadMessages.find((m: any) => m.id === message.quotedMessageId)
                              : null;
                            const resolvedQuotedContent =
                              (message.quotedMessageContent &&
                              !message.quotedMessageContent.startsWith("[LOCAL_MEDIA:")
                                ? message.quotedMessageContent
                                : quotedTarget?.text || message.quotedMessageContent) || null;
                            const resolvedQuotedSender =
                              message.quotedMessageSender ||
                              (quotedTarget
                                ? quotedTarget.side === "out"
                                  ? "Você"
                                  : quotedTarget.author || selected.name
                                : "Mensagem");

                            // Mensagem do Operador (Enviada / Eu)
                            if (isMe) {
                              const liveStatus = messageStatusOverrides[message.id];
                              const effectiveStatus = liveStatus?.status || message.status;
                              const effectiveError = liveStatus?.error ?? message.errorMessage;
                              const collapsedNotice =
                                effectiveStatus === "failed" &&
                                (isMetaUndeliverableError(effectiveError) ||
                                  isMetaExperimentError(effectiveError))
                                  ? visibleThread.slice(i + 1).some((later: any) => {
                                      if (
                                        later.isInternalNote ||
                                        later.author === "Sistema" ||
                                        later.senderType === "system" ||
                                        later.isWarning
                                      ) {
                                        return false;
                                      }
                                      if (later.side === "in") return true;
                                      const laterOv = messageStatusOverrides[later.id];
                                      const laterSt = laterOv?.status || later.status;
                                      const laterErr = laterOv?.error ?? later.errorMessage;
                                      if (["accepted", "delivered", "read"].includes(laterSt || "")) {
                                        return true;
                                      }
                                      if (laterSt === "failed") {
                                        if (
                                          isMetaUndeliverableError(effectiveError) &&
                                          isMetaUndeliverableError(laterErr)
                                        ) {
                                          return true;
                                        }
                                        if (
                                          isMetaExperimentError(effectiveError) &&
                                          isMetaExperimentError(laterErr)
                                        ) {
                                          return true;
                                        }
                                      }
                                      return false;
                                    })
                                  : false;

                              return (
                                <React.Fragment key={message.id || i}>
                                  {boundary?.beforeDivider && (
                                    <ChannelTransitionDivider kind={boundary.beforeDivider} compact />
                                  )}
                                  <div className="flex flex-col items-end w-full group">
                                    {isFirstInSiteRun && <SiteOriginTag side="out" compact className="mb-1" />}
                                    <div
                                      onContextMenu={(e) => handleMessageContextMenu(e, msgId, message)}
                                      className="max-w-[85%] rounded-2xl rounded-br-xs bg-primary px-3.5 py-2.5 text-primary-foreground shadow-sm text-xs leading-relaxed select-text"
                                    >
                                    {resolvedQuotedContent && (
                                      <QuotedMessagePreview
                                        sender={resolvedQuotedSender}
                                        content={resolvedQuotedContent}
                                        variant="outgoing"
                                        className="mb-1.5"
                                      />
                                    )}
                                    <MiniMediaRenderer
                                      text={message.text}
                                      isMe={true}
                                      onImageClick={(url) => setPreviewImage(url)}
                                      transcription={message.mediaInterpretation}
                                      messageRowId={message.id}
                                    />
                                    <div className="mt-1 flex items-center justify-end gap-1 text-[9.5px] text-primary-foreground/75 font-medium select-none">
                                      <span>{message.time}</span>
                                      {effectiveStatus === "failed" ? (
                                        <AlertCircle className="h-3 w-3 text-primary-foreground/95 inline" />
                                      ) : (
                                        <CheckCheck className="h-3 w-3 text-primary-foreground/90 inline" />
                                      )}
                                    </div>
                                  </div>

                                  {expandedMsgId === msgId && (
                                    <span className="mr-1 mt-1 block text-[10px] text-muted-foreground font-medium animate-in fade-in slide-in-from-top-1 duration-150">
                                      {boundary?.isSiteOriginInWhatsapp ? "Via Site · " : ""}
                                      {resolveMessageInfoAuthor({
                                        author: message.author,
                                        isMe: true,
                                        operatorName: operatorProfile?.name,
                                        chatName: selected.name,
                                      })}{" "}
                                      · {message.time}
                                    </span>
                                  )}

                                  {["failed", "unknown", "uncertain", "pending"].includes(
                                    effectiveStatus || "",
                                  ) && (
                                    <div className="w-full flex justify-end">
                                      {effectiveStatus === "failed" &&
                                      isMetaUndeliverableError(effectiveError) ? (
                                        <MetaUndeliverableNoticeCard
                                          customerName={selected.name}
                                          customerPhone={selected.phone}
                                          customerEmail={selected.email}
                                          collapsedByDefault={collapsedNotice}
                                          compact
                                        />
                                      ) : effectiveStatus === "failed" &&
                                        isMetaExperimentError(effectiveError) ? (
                                        <MetaExperimentFallbackCard
                                          error={effectiveError}
                                          failedMessageText={message.text}
                                          customerName={selected.name}
                                          operatorName={
                                            operatorProfile?.name || message.author || "Atendente"
                                          }
                                          tenantId={tenant || "tecfag"}
                                          templates={metaTemplates}
                                          loadingTemplates={metaTemplatesLoading}
                                          resolvedByLaterMessage={collapsedNotice}
                                          onSendTemplate={handleSendMetaTemplate}
                                          onOpenAllTemplates={() => {
                                            setShowMetaTemplateModal(true);
                                            if (metaTemplates.length === 0 && !metaTemplatesLoading) {
                                              void loadMetaTemplates(selected.id);
                                            }
                                          }}
                                          compact
                                        />
                                      ) : (
                                        <MetaGenericDeliveryStatusBar
                                          status={effectiveStatus || "failed"}
                                          error={effectiveError}
                                          phone={selected.phone}
                                        />
                                      )}
                                    </div>
                                  )}
                                  </div>
                                  {boundary?.afterDivider && (
                                    <ChannelTransitionDivider kind={boundary.afterDivider} compact />
                                  )}
                                </React.Fragment>
                              );
                            }

                            const isStandaloneVtexMessage = Boolean(
                              message.vtexProductPreview &&
                                !message.isWarning &&
                                (!message.text?.trim() ||
                                  /^Segue\s+abaixo\s+o\s+link\s+direto\s+e\s+a\s+pr[eé]via\s+oficial\s+da\s+/i.test(
                                    message.text.trim()
                                  ))
                            );
                            if (isStandaloneVtexMessage && message.vtexProductPreview) {
                              return (
                                <div key={message.id || i} className="flex items-end gap-2 w-full min-w-0 group mt-2">
                                  {selected.id === "valentina" ? (
                                    <AiAvatar
                                      tenantId={tenant}
                                      className="h-6 w-6 shrink-0 rounded-full border border-border/80 shadow-xs mb-1"
                                    />
                                  ) : (
                                    <CustomerAvatar
                                      avatar={selected.avatar}
                                      name={selected.name}
                                      initials={selected.initials}
                                      initialsBg={selected.initialsBg}
                                      channel={selected.channel}
                                      size="xs"
                                      showChannel={false}
                                      className="mb-1"
                                    />
                                  )}
                                  <div
                                    onContextMenu={(e) => handleMessageContextMenu(e, msgId, message)}
                                    className="min-w-0 max-w-[90%]"
                                  >
                                    <VtexProductPreviewCard
                                      preview={message.vtexProductPreview}
                                      previews={message.vtexProductPreviews}
                                      onMediaClick={(_type, url) => setPreviewImage(url)}
                                      compact
                                      standalone
                                    />
                                    {expandedMsgId === msgId && (
                                      <span className="ml-1 mt-1 block text-[10px] text-muted-foreground font-medium animate-in fade-in slide-in-from-top-1 duration-150">
                                        {resolveMessageInfoAuthor({
                                          author: message.author,
                                          isMe: false,
                                          operatorName: operatorProfile?.name,
                                          chatName: selected.name,
                                        })}{" "}
                                        · {message.time}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            }

                            // Mensagem do Cliente / Assistente IA (Recebida) com Foto ao Lado
                            return (
                              <React.Fragment key={message.id || i}>
                                {boundary?.beforeDivider && (
                                  <ChannelTransitionDivider kind={boundary.beforeDivider} compact />
                                )}
                                <div className="flex flex-col items-start w-full min-w-0">
                                  {isFirstInSiteRun && <SiteOriginTag side="in" compact className="mb-1 ml-8" />}
                                  <div className="flex items-end gap-2 w-full min-w-0 group">
                                {selected.id === "valentina" ? (
                                  <AiAvatar
                                    tenantId={tenant}
                                    className="h-6 w-6 shrink-0 rounded-full border border-border/80 shadow-xs mb-1"
                                  />
                                ) : (
                                  <CustomerAvatar
                                    avatar={selected.avatar}
                                    name={selected.name}
                                    initials={selected.initials}
                                    initialsBg={selected.initialsBg}
                                    channel={selected.channel}
                                    size="xs"
                                    showChannel={false}
                                    className="mb-1"
                                  />
                                )}
                                <div
                                  onContextMenu={(e) => handleMessageContextMenu(e, msgId, message)}
                                  className={`rounded-2xl rounded-bl-xs min-w-0 overflow-hidden break-words ${
                                    message.isWarning
                                      ? `w-full max-w-[90%] border border-border/80 border-l-4 ${
                                          message.warningType === "whisper"
                                            ? message.warningMetadata?.priority === "urgente"
                                              ? "border-l-rose-500"
                                              : message.warningMetadata?.priority === "alta"
                                                ? "border-l-amber-500"
                                                : "border-l-primary"
                                            : message.warningType === "delay"
                                            ? "border-l-amber-500"
                                            : message.warningType === "overload"
                                            ? "border-l-violet-500"
                                            : "border-l-primary"
                                        } bg-card text-foreground text-[11px]`
                                      : boundary?.isSiteOriginInWhatsapp
                                      ? "max-w-[85%] border border-border/80 border-l-2 border-l-muted-foreground/55 bg-card text-foreground text-xs"
                                      : "max-w-[85%] border border-border/80 bg-card text-foreground text-xs"
                                  } px-3.5 py-2.5 shadow-xs leading-relaxed select-text`}
                                >
                                  {message.isWarning && (
                                    <div
                                      className={`flex items-center justify-between gap-1.5 flex-wrap text-[9px] font-black uppercase tracking-wider mb-1.5 select-none ${
                                        message.warningType === "whisper"
                                          ? message.warningMetadata?.priority === "urgente"
                                            ? "text-rose-600 dark:text-rose-400"
                                            : message.warningMetadata?.priority === "alta"
                                              ? "text-amber-600 dark:text-amber-400"
                                              : "text-primary"
                                          : message.warningType === "delay"
                                          ? "text-amber-600 dark:text-amber-400"
                                          : message.warningType === "overload"
                                          ? "text-violet-600 dark:text-violet-400"
                                          : "text-primary"
                                      }`}
                                    >
                                      <div className="flex items-center gap-1.5">
                                        {message.warningType === "whisper" ? (
                                          <Megaphone className="h-3 w-3 shrink-0" />
                                        ) : message.warningType === "delay" ? (
                                          <Clock className="h-3 w-3 shrink-0" />
                                        ) : message.warningType === "new_lead" ? (
                                          <UserCheck className="h-3 w-3 shrink-0" />
                                        ) : message.warningType === "overload" ? (
                                          <Users className="h-3 w-3 shrink-0" />
                                        ) : (
                                          <AlertCircle className="h-3 w-3 shrink-0" />
                                        )}
                                        <span>
                                          {message.warningType === "whisper"
                                            ? message.warningMetadata?.asAiOnly
                                              ? `Lembrete · ${aiPersona.name}`
                                              : `Orientação · ${message.warningMetadata?.senderName || "Gestão Comercial"}`
                                            : message.warningType === "delay"
                                            ? `Alerta de SLA · ${aiPersona.name}`
                                            : message.warningType === "new_lead"
                                            ? `Novo Lead · ${aiPersona.name}`
                                            : message.warningType === "overload"
                                            ? `Atendimentos Ativos · ${aiPersona.name}`
                                            : `Aviso de ${aiPersona.name}`}
                                        </span>
                                      </div>
                                      {message.warningType === "whisper" &&
                                        message.warningMetadata?.priority &&
                                        message.warningMetadata.priority !== "normal" && (
                                          <span
                                            className={`px-1.5 py-0.5 rounded-md text-[8px] font-black uppercase border ${
                                              message.warningMetadata.priority === "urgente"
                                                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30"
                                                : "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                                            }`}
                                          >
                                            {message.warningMetadata.priority}
                                          </span>
                                        )}
                                    </div>
                                  )}

                                  {selected.id === "valentina" && message.thoughtTrace && (
                                    <AgenticThoughtTrace
                                      trace={message.thoughtTrace}
                                      mode="completed"
                                      compact
                                    />
                                  )}

                                  {resolvedQuotedContent && (
                                    <QuotedMessagePreview
                                      sender={resolvedQuotedSender}
                                      content={resolvedQuotedContent}
                                      variant="incoming"
                                      className="mb-1.5"
                                    />
                                  )}
                                  {(() => {
                                    const unsupportedInfo =
                                      !message.isWarning && selected.id !== "valentina"
                                        ? analyzeMetaUnsupportedMessage(message.text, message.metaDetails)
                                        : null;
                                    if (unsupportedInfo) {
                                      const canInsertInMiniChat =
                                        !metaRestricted &&
                                        selected.queue === "meus" &&
                                        selected.operatorId === currentOperatorId;
                                      return (
                                        <MetaUnsupportedNoticeCard
                                          info={unsupportedInfo}
                                          compact
                                          onUseSuggestedReply={
                                            canInsertInMiniChat
                                              ? (replyText) => {
                                                  setDraft(replyText);
                                                  requestAnimationFrame(() =>
                                                    textareaRef.current?.focus(),
                                                  );
                                                }
                                              : undefined
                                          }
                                        />
                                      );
                                    }
                                    return (
                                      <MiniMediaRenderer
                                        text={
                                          message.isWarning ||
                                          message.sender === "valentina" ||
                                          selected.id === "valentina"
                                            ? stripNotificationEmojis(message.text)
                                            : message.text
                                        }
                                        isMe={false}
                                        onImageClick={(url) => setPreviewImage(url)}
                                        transcription={message.mediaInterpretation}
                                        messageRowId={message.id}
                                      />
                                    );
                                  })()}

                                  {/* Card interativo: Atraso de Resposta (SLA) */}
                                  {message.isWarning &&
                                    message.warningType === "delay" &&
                                    message.warningMetadata && (
                                      <div
                                        className="mt-2.5 p-2.5 rounded-xl bg-card border border-border/80 shadow-2xs flex flex-col gap-2 cursor-default text-xs"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <div className="text-[11px] font-bold text-foreground">
                                          Cliente:{" "}
                                          <span className="text-primary font-black">
                                            {message.warningMetadata.clientName}
                                          </span>
                                        </div>
                                        {(message.warningMetadata.lastMessage ||
                                          message.warningMetadata.lastMessageMedia) && (
                                          <CitedMessageMediaPreview
                                            lastMessage={message.warningMetadata.lastMessage}
                                            lastMessageMedia={
                                              message.warningMetadata.lastMessageMedia
                                            }
                                            clientName={message.warningMetadata.clientName}
                                            onMediaClick={(type, url) => {
                                              if (type === "video") {
                                                setPreviewVideo(url);
                                              } else {
                                                setPreviewImage(url);
                                              }
                                            }}
                                          />
                                        )}
                                        {(message.warningMetadata.clientId ||
                                          message.warningMetadata.clientName) && (
                                          <AppNavLink
                                            href={buildChatRoutePath(message.warningMetadata.clientId)}
                                            onNavigate={() =>
                                              handleOpenWarningChat(
                                                message.warningMetadata.clientId,
                                                message.warningMetadata.clientName,
                                              )
                                            }
                                            className="mt-0.5 flex items-center justify-center gap-1.5 w-full py-1.5 px-3 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[10px] font-bold shadow-soft transition cursor-pointer border-none"
                                          >
                                            <span>Abrir Conversa</span>
                                            <ArrowRight className="h-3 w-3" />
                                          </AppNavLink>
                                        )}
                                      </div>
                                    )}

                                  {/* Card interativo: Novo Cliente (Lead) */}
                                  {message.isWarning &&
                                    message.warningType === "new_lead" &&
                                    message.warningMetadata && (
                                      <div
                                        className="mt-2.5 p-2.5 rounded-xl bg-card border border-border/80 shadow-2xs flex flex-col gap-2 cursor-default text-xs"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <div className="text-[11px] font-bold text-foreground flex items-center justify-between gap-2">
                                          <span>
                                            Cliente:{" "}
                                            <span className="text-primary font-black">
                                              {message.warningMetadata.clientName}
                                            </span>
                                          </span>
                                          {message.warningMetadata.temperature && (
                                            <span
                                              className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-wider ${
                                                message.warningMetadata.temperature === "quente"
                                                  ? "bg-red-500/10 text-red-500 border border-red-500/25"
                                                  : message.warningMetadata.temperature === "morno"
                                                    ? "bg-amber-500/10 text-amber-500 border border-amber-500/25"
                                                    : "bg-blue-500/10 text-blue-500 border border-blue-500/25"
                                              }`}
                                            >
                                              {message.warningMetadata.temperature}
                                            </span>
                                          )}
                                        </div>
                                        {message.warningMetadata.interest && (
                                          <div className="text-[10px] text-muted-foreground flex flex-col gap-0.5 bg-muted/40 p-2 rounded-lg">
                                            <span className="font-semibold text-[8px] uppercase tracking-wider text-muted-foreground">
                                              Resumo / Interesse:
                                            </span>
                                            <span>{message.warningMetadata.interest}</span>
                                          </div>
                                        )}
                                        <div className="text-[10px] text-foreground flex items-center justify-between gap-2 bg-primary/8 border border-primary/20 px-2.5 py-1.5 rounded-lg">
                                          <span className="font-bold">
                                            Tarefa:{" "}
                                            <span className="text-primary">
                                              {message.warningMetadata.taskTitle || "Responder o contato"}
                                            </span>
                                          </span>
                                          <span className="text-[8.5px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                                            Pendente
                                          </span>
                                        </div>
                                        <div className="mt-0.5 flex items-center gap-1.5">
                                          {(message.warningMetadata.clientId ||
                                            message.warningMetadata.clientName) && (
                                            <AppNavLink
                                              href={buildChatRoutePath(message.warningMetadata.clientId)}
                                              onNavigate={() =>
                                                handleOpenWarningChat(
                                                  message.warningMetadata!.clientId,
                                                  message.warningMetadata!.clientName,
                                                )
                                              }
                                              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[10px] font-bold shadow-soft transition cursor-pointer border-none"
                                            >
                                              <span>Abrir Atendimento</span>
                                              <ArrowRight className="h-3 w-3" />
                                            </AppNavLink>
                                          )}
                                          {message.warningMetadata.dealId && (
                                            <AppNavLink
                                              href={buildDealRoutePath(message.warningMetadata.dealId, { from: "crm" })}
                                              onNavigate={() =>
                                                handleOpenCrmDeal(message.warningMetadata!.dealId!)
                                              }
                                              className="flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-muted hover:bg-muted/80 text-foreground text-[10px] font-bold border border-border/80 transition cursor-pointer"
                                            >
                                              <Briefcase className="h-3 w-3 text-primary" />
                                              <span>Ver Negociação</span>
                                            </AppNavLink>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                  {/* Card interativo: Sussurro / Cobrança da Gestão */}
                                  {message.isWarning && message.warningType === "whisper" && (
                                    <div
                                      className="mt-2 p-2.5 rounded-xl bg-muted/35 border border-border/80 flex flex-col gap-1.5 text-xs"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {message.warningMetadata?.dealTitle && (
                                        <div className="flex items-center gap-1.5 text-[10.5px] font-bold text-foreground">
                                          <Briefcase className="h-3 w-3 text-primary shrink-0" />
                                          <span className="truncate">{message.warningMetadata.dealTitle}</span>
                                        </div>
                                      )}
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        {message.warningMetadata?.clientId && (
                                          <AppNavLink
                                            href={buildChatRoutePath(message.warningMetadata.clientId)}
                                            onNavigate={() => {
                                              setSelectedChatId(message.warningMetadata!.clientId);
                                              markAsRead(message.warningMetadata!.clientId);
                                            }}
                                            className="flex-1 min-w-[100px] flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[10px] font-bold transition cursor-pointer"
                                          >
                                            <span>Abrir Conversa</span>
                                            <ArrowRight className="h-3 w-3" />
                                          </AppNavLink>
                                        )}
                                        {message.warningMetadata?.dealId && (
                                          <AppNavLink
                                            href={buildDealRoutePath(message.warningMetadata.dealId, { from: "crm" })}
                                            onNavigate={() =>
                                              navigate({
                                                to: "/crm/deals/$dealId",
                                                params: { dealId: message.warningMetadata!.dealId! },
                                                search: { from: "crm" },
                                              })
                                            }
                                            className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-card hover:bg-muted text-foreground text-[10px] font-bold border border-border/80 transition cursor-pointer"
                                          >
                                            <Briefcase className="h-3 w-3 text-primary" />
                                            <span>Ver Lead</span>
                                          </AppNavLink>
                                        )}
                                        {message.warningMetadata?.acknowledgedAt ? (
                                          <span className="inline-flex items-center gap-1 py-1 px-2 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                                            <CheckCircle2 className="h-3 w-3" />
                                            <span>Ciente</span>
                                          </span>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void acknowledgeWhisper(
                                                message.warningMetadata?.whisperId || message.id,
                                              )
                                            }
                                            className="inline-flex items-center gap-1 py-1.5 px-2.5 rounded-lg bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 text-[10px] font-extrabold transition cursor-pointer"
                                          >
                                            <CheckCircle2 className="h-3 w-3" />
                                            <span>Ciente</span>
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {/* Card interativo: Preview Oficial de Máquina na Loja VTEX */}
                                  {message.vtexProductPreview && (
                                    <VtexProductPreviewCard
                                      preview={message.vtexProductPreview}
                                      previews={message.vtexProductPreviews}
                                      compact
                                    />
                                  )}

                                  {/* Cards interativos unificados e sem duplicidade (CRM / VigosPhone / Conversas) */}
                                  {(() => {
                                    const dealsList = message.relatedDeals || [];
                                    const dealIdsSet = new Set(
                                      dealsList.map((d) => d.dealId).filter(Boolean)
                                    );
                                    const dealConvIdsSet = new Set(
                                      dealsList
                                        .map((d) => d.conversationId)
                                        .filter(Boolean) as string[]
                                    );
                                    const dealPhonesSet = new Set(
                                      dealsList
                                        .map((d) =>
                                          (d.contactPhone || "").replace(/\D/g, "").slice(-8)
                                        )
                                        .filter((p) => p.length >= 8)
                                    );
                                    const dealNamesSet = new Set(
                                      dealsList
                                        .flatMap((d) => [d.accountName, d.company, d.contactName])
                                        .map((n) => (n || "").trim().toLowerCase())
                                        .filter((n) => n.length >= 3)
                                    );

                                    const dedupedCalls = (message.relatedCalls || []).filter(
                                      (c) => {
                                        if (c.dealId && dealIdsSet.has(c.dealId)) return false;
                                        if (
                                          c.conversationId &&
                                          dealConvIdsSet.has(c.conversationId)
                                        ) {
                                          return false;
                                        }
                                        const phoneKey = (c.phone || "")
                                          .replace(/\D/g, "")
                                          .slice(-8);
                                        if (phoneKey.length >= 8 && dealPhonesSet.has(phoneKey)) {
                                          return false;
                                        }
                                        const nameKey = (c.clientName || "").trim().toLowerCase();
                                        if (nameKey.length >= 3 && dealNamesSet.has(nameKey)) {
                                          return false;
                                        }
                                        return true;
                                      }
                                    );

                                    const callConvIdsSet = new Set(
                                      dedupedCalls
                                        .map((c) => c.conversationId)
                                        .filter(Boolean) as string[]
                                    );
                                    const callPhonesSet = new Set(
                                      dedupedCalls
                                        .map((c) => (c.phone || "").replace(/\D/g, "").slice(-8))
                                        .filter((p) => p.length >= 8)
                                    );
                                    const callNamesSet = new Set(
                                      dedupedCalls
                                        .map((c) => (c.clientName || "").trim().toLowerCase())
                                        .filter((n) => n.length >= 3)
                                    );

                                    const rawConvList =
                                      message.warningType === "overload" &&
                                      message.warningMetadata?.conversations?.length
                                        ? message.warningMetadata.conversations
                                        : message.relatedConversations?.length
                                          ? message.relatedConversations
                                          : null;

                                    const dedupedConvs =
                                      rawConvList && message.warningType !== "overload"
                                        ? rawConvList.filter((conv: any) => {
                                            if (
                                              conv.clientId &&
                                              (dealConvIdsSet.has(conv.clientId) ||
                                                callConvIdsSet.has(conv.clientId))
                                            ) {
                                              return false;
                                            }
                                            const phoneKey = (conv.clientPhone || "")
                                              .replace(/\D/g, "")
                                              .slice(-8);
                                            if (
                                              phoneKey.length >= 8 &&
                                              (dealPhonesSet.has(phoneKey) ||
                                                callPhonesSet.has(phoneKey))
                                            ) {
                                              return false;
                                            }
                                            const nameKey = (conv.clientName || "")
                                              .trim()
                                              .toLowerCase();
                                            if (
                                              nameKey.length >= 3 &&
                                              (dealNamesSet.has(nameKey) ||
                                                callNamesSet.has(nameKey))
                                            ) {
                                              return false;
                                            }
                                            return true;
                                          })
                                        : rawConvList;

                                    return (
                                      <>
                                        {/* 1. Balão/Card interativo: Ligação Direta via VigosPhone */}
                                        {dedupedCalls.length > 0 && (
                                          <div
                                            className="mt-2.5 p-2 rounded-xl bg-emerald-500/10 dark:bg-emerald-950/35 border border-emerald-500/35 shadow-2xs flex flex-col gap-1.5 cursor-default text-xs min-w-0 max-w-full overflow-hidden"
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            <div className="text-[9.5px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center justify-between gap-2 min-w-0">
                                              <span className="flex items-center gap-1 min-w-0 truncate">
                                                <PhoneCall className="h-3 w-3 shrink-0" />
                                                <span className="truncate">
                                                  {dedupedCalls.length === 1
                                                    ? "Discagem Direta • VigosPhone"
                                                    : `Discagem Direta • VigosPhone (${dedupedCalls.length})`}
                                                </span>
                                              </span>
                                              <span className="text-[9px] font-semibold shrink-0">
                                                Clique para ligar
                                              </span>
                                            </div>
                                            <div className="flex flex-col gap-1.5 min-w-0 max-w-full overflow-x-hidden">
                                              {dedupedCalls.map((callItem) => (
                                                <a
                                                  key={callItem.id || callItem.phone}
                                                  href={getVigosPhoneLink(callItem.phone)}
                                                  onClick={() =>
                                                    handleVigosCallClick(
                                                      callItem.clientName,
                                                      callItem.conversationId
                                                    )
                                                  }
                                                  className="group/call p-2 rounded-lg bg-card/95 hover:bg-emerald-500/15 border border-emerald-500/30 hover:border-emerald-500/60 flex items-center justify-between gap-2 min-w-0 max-w-full overflow-hidden transition cursor-pointer no-underline"
                                                >
                                                  <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                                    <div className="relative grid h-8 w-8 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 group-hover/call:bg-emerald-500 group-hover/call:text-white transition">
                                                      <PhoneCall className="h-3.5 w-3.5" />
                                                    </div>
                                                    <div className="min-w-0 flex-1 flex flex-col gap-0.5 overflow-hidden">
                                                      <div className="flex items-center gap-1.5 min-w-0 max-w-full overflow-hidden">
                                                        <span className="text-[11px] font-bold text-foreground min-w-0 flex-1 truncate">
                                                          {callItem.clientName}
                                                        </span>
                                                        {callItem.company &&
                                                          callItem.company !==
                                                            callItem.clientName && (
                                                            <span className="text-[9px] text-muted-foreground shrink-0 max-w-[40%] truncate">
                                                              • {callItem.company}
                                                            </span>
                                                          )}
                                                      </div>
                                                      <div className="text-[10.5px] font-mono font-bold text-emerald-600 dark:text-emerald-400 truncate">
                                                        {formatDisplayPhone(callItem.phone)}
                                                      </div>
                                                      {(callItem.dealTitle || callItem.reason) && (
                                                        <div className="text-[9px] text-muted-foreground truncate">
                                                          {callItem.dealTitle
                                                            ? `${callItem.dealTitle}${callItem.dealValueFormatted ? ` • ${callItem.dealValueFormatted}` : ""}`
                                                            : callItem.reason}
                                                        </div>
                                                      )}
                                                    </div>
                                                  </div>
                                                  <div className="shrink-0 flex items-center gap-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 group-hover/call:bg-emerald-500 text-white text-[10px] font-bold shadow-soft transition">
                                                    <PhoneCall className="h-3 w-3" />
                                                    <span>Ligar</span>
                                                  </div>
                                                </a>
                                              ))}
                                            </div>
                                          </div>
                                        )}

                                        {/* 2. Card interativo unificado: Negociações do CRM */}
                                        {dealsList.length > 0 && (
                                          <div
                                            className="mt-2.5 p-2 rounded-xl bg-card/95 border border-border/80 shadow-2xs flex flex-col gap-1.5 cursor-default text-xs min-w-0 max-w-full overflow-hidden"
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            <div className="text-[9.5px] font-extrabold uppercase tracking-wider text-muted-foreground flex items-center justify-between gap-2 min-w-0">
                                              <span className="flex items-center gap-1 min-w-0 truncate">
                                                <Briefcase className="h-3 w-3 text-primary shrink-0" />
                                                <span className="truncate">{`Negociações do CRM (${dealsList.length})`}</span>
                                              </span>
                                              <span className="text-[9px] font-semibold text-primary shrink-0">
                                                Ações rápidas
                                              </span>
                                            </div>
                                            <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto overflow-x-hidden pr-0.5 scrollbar-thin min-w-0 max-w-full">
                                              {dealsList.map((deal) => {
                                                const formattedVal =
                                                  deal.valueFormatted ||
                                                  (deal.value != null && Number(deal.value) > 0
                                                    ? Number(deal.value).toLocaleString("pt-BR", {
                                                        style: "currency",
                                                        currency: "BRL",
                                                      })
                                                    : null);
                                                const stageText =
                                                  deal.stageLabel ||
                                                  [deal.pipelineName, deal.stageName]
                                                    .filter(Boolean)
                                                    .join(" › ") ||
                                                  null;
                                                const companyText =
                                                  deal.company || deal.accountName || null;

                                                return (
                                                  <div
                                                    key={deal.dealId}
                                                    className="p-2 rounded-lg bg-muted/40 hover:bg-muted/70 border border-border/60 flex items-center justify-between gap-2 min-w-0 max-w-full overflow-hidden transition"
                                                  >
                                                    <div className="min-w-0 flex-1 flex flex-col gap-0.5 overflow-hidden">
                                                      <div className="flex items-center gap-1.5 min-w-0 max-w-full overflow-hidden">
                                                        <span className="text-[11px] font-bold text-foreground min-w-0 flex-1 truncate">
                                                          {deal.title}
                                                        </span>
                                                        {formattedVal && (
                                                          <span className="shrink-0 px-1.5 py-0.2 rounded-full text-[8.5px] font-bold bg-primary/15 text-primary border border-primary/30">
                                                            {formattedVal}
                                                          </span>
                                                        )}
                                                      </div>
                                                      <div className="text-[9.5px] font-semibold text-muted-foreground truncate">
                                                        {[
                                                          stageText,
                                                          companyText &&
                                                          companyText !== "Sem empresa"
                                                            ? companyText
                                                            : null,
                                                          deal.contactName &&
                                                          deal.contactName !== companyText
                                                            ? deal.contactName
                                                            : null,
                                                          deal.daysIdle && deal.daysIdle >= 3
                                                            ? `Parada há ${deal.daysIdle}d`
                                                            : null,
                                                        ]
                                                          .filter(Boolean)
                                                          .join(" • ")}
                                                      </div>
                                                      {deal.contactPhone ? (
                                                        <div className="text-[9.5px] font-mono font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 min-w-0 truncate">
                                                          <PhoneCall className="h-2.5 w-2.5 shrink-0" />
                                                          <span className="truncate">{formatDisplayPhone(deal.contactPhone)}</span>
                                                        </div>
                                                      ) : (
                                                        <div className="text-[9px] text-muted-foreground/80 italic truncate">
                                                          Sem telefone vinculado no card
                                                        </div>
                                                      )}
                                                      {deal.lastActivitySummary && (
                                                        <div className="text-[9.5px] text-muted-foreground truncate italic">
                                                          "{deal.lastActivitySummary}"
                                                        </div>
                                                      )}
                                                    </div>
                                                    <div className="shrink-0 flex items-center gap-1">
                                                      {deal.contactPhone && (
                                                        <SystemTooltip
                                                          content={`Ligar para ${formatDisplayPhone(deal.contactPhone)} via VigosPhone`}
                                                        >
                                                          <a
                                                            href={getVigosPhoneLink(
                                                              deal.contactPhone
                                                            )}
                                                            onClick={() =>
                                                              handleVigosCallClick(
                                                                deal.contactName ||
                                                                  deal.company ||
                                                                  deal.title,
                                                                deal.conversationId
                                                              )
                                                            }
                                                            className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-500/15 hover:bg-emerald-600 text-emerald-600 dark:text-emerald-400 hover:text-white border border-emerald-500/30 transition cursor-pointer"
                                                          >
                                                            <PhoneCall className="h-3.5 w-3.5" />
                                                          </a>
                                                        </SystemTooltip>
                                                      )}
                                                      {deal.conversationId && (
                                                        <SystemTooltip content="Abrir conversa no WhatsApp">
                                                          <AppNavLink
                                                            href={buildChatRoutePath(deal.conversationId)}
                                                            onNavigate={() =>
                                                              handleOpenWarningChat(
                                                                deal.conversationId!,
                                                                deal.contactName ||
                                                                  deal.accountName ||
                                                                  deal.title
                                                              )
                                                            }
                                                            className="grid h-7 w-7 place-items-center rounded-lg bg-primary/12 hover:bg-primary text-primary hover:text-primary-foreground border border-primary/25 transition cursor-pointer"
                                                          >
                                                            <MessageSquare className="h-3.5 w-3.5" />
                                                          </AppNavLink>
                                                        </SystemTooltip>
                                                      )}
                                                      <AppNavLink
                                                        href={buildDealRoutePath(deal.dealId, { from: "crm" })}
                                                        onNavigate={() =>
                                                          handleOpenCrmDeal(deal.dealId)
                                                        }
                                                        className="shrink-0 flex items-center gap-1 py-1.5 px-2.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[10px] font-bold shadow-soft transition cursor-pointer border-none"
                                                      >
                                                        <span>Abrir CRM</span>
                                                        <ArrowRight className="h-3 w-3" />
                                                      </AppNavLink>
                                                    </div>
                                                  </div>
                                                );
                                              })}
                                            </div>
                                          </div>
                                        )}

                                        {/* 3. Card interativo: Lista de Conversas Citadas */}
                                        {dedupedConvs && dedupedConvs.length > 0 && (
                                          <div
                                            className="mt-2.5 p-2 rounded-xl bg-card/95 border border-border/80 shadow-2xs flex flex-col gap-1.5 cursor-default text-xs min-w-0 max-w-full overflow-hidden"
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            <div className="text-[9.5px] font-extrabold uppercase tracking-wider text-muted-foreground flex items-center justify-between gap-2 min-w-0">
                                              <span className="truncate">
                                                {message.warningType === "overload"
                                                  ? `Atendimentos Ativos (${dedupedConvs.length})`
                                                  : `Conversas Citadas (${dedupedConvs.length})`}
                                              </span>
                                              <span className="text-[9px] font-semibold text-primary shrink-0">
                                                Clique para abrir
                                              </span>
                                            </div>
                                            <div className="flex flex-col gap-1.5 max-h-52 overflow-y-auto overflow-x-hidden pr-0.5 scrollbar-thin min-w-0 max-w-full">
                                              {dedupedConvs.map((conv: any) => (
                                                <div
                                                  key={conv.clientId || conv.clientName}
                                                  className="p-2 rounded-lg bg-muted/40 hover:bg-muted/70 border border-border/60 flex items-center justify-between gap-2 min-w-0 max-w-full overflow-hidden transition"
                                                >
                                                  <div className="min-w-0 flex-1 flex flex-col gap-0.5 overflow-hidden">
                                                    <div className="flex items-center gap-1.5 min-w-0 max-w-full overflow-hidden">
                                                      <span className="text-[11px] font-bold text-foreground min-w-0 flex-1 truncate">
                                                        {conv.clientName}
                                                      </span>
                                                      {conv.company && (
                                                        <span className="text-[9px] text-muted-foreground shrink-0 max-w-[35%] truncate">
                                                          • {conv.company}
                                                        </span>
                                                      )}
                                                      {conv.isWaiting && (
                                                        <span className="shrink-0 px-1.5 py-0.2 rounded-full text-[8px] font-bold bg-amber-500/15 text-amber-500 border border-amber-500/30">
                                                          {conv.waitMinutes && conv.waitMinutes > 0
                                                            ? `Aguardando há ${conv.waitMinutes}min`
                                                            : "Aguardando resposta"}
                                                        </span>
                                                      )}
                                                    </div>
                                                    {(conv.dealTitle || conv.funnelName) && (
                                                      <div className="text-[9px] font-semibold text-primary/90 truncate">
                                                        {[conv.funnelName, conv.dealTitle]
                                                          .filter(Boolean)
                                                          .join(" • ")}
                                                      </div>
                                                    )}
                                                    {(conv.lastMessage || conv.lastMessageMedia) && (
                                                      <CitedMessageMediaPreview
                                                        lastMessage={conv.lastMessage}
                                                        lastMessageMedia={conv.lastMessageMedia}
                                                        clientName={conv.clientName}
                                                        compact
                                                        onMediaClick={(type, url) => {
                                                          if (type === "video") {
                                                            setPreviewVideo(url);
                                                          } else {
                                                            setPreviewImage(url);
                                                          }
                                                        }}
                                                      />
                                                    )}
                                                  </div>
                                                  {(conv.clientId || conv.clientName) && (
                                                    <AppNavLink
                                                      href={buildChatRoutePath(conv.clientId)}
                                                      onNavigate={() =>
                                                        handleOpenWarningChat(
                                                          conv.clientId,
                                                          conv.clientName
                                                        )
                                                      }
                                                      className="shrink-0 flex items-center gap-1 py-1.5 px-2.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[10px] font-bold shadow-soft transition cursor-pointer border-none"
                                                    >
                                                      <span>Abrir</span>
                                                      <ArrowRight className="h-3 w-3" />
                                                    </AppNavLink>
                                                  )}
                                                </div>
                                              ))}
                                            </div>
                                          </div>
                                        )}
                                      </>
                                    );
                                  })()}

                                  {message.id === "val_welcome" && (
                                    <div
                                      className="mt-2.5 flex flex-wrap gap-1.5"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {(Array.isArray(message.welcomeSuggestions) &&
                                      message.welcomeSuggestions.length > 0
                                        ? message.welcomeSuggestions
                                        : [
                                            "Quais minhas prioridades agora?",
                                            "Quais tarefas e ligações tenho hoje?",
                                            "Tenho clientes esperando resposta?",
                                            "Como estão minhas metas do mês?",
                                          ]
                                      ).map((suggestion, sIdx) => (
                                        <button
                                          key={`${suggestion}-${sIdx}`}
                                          type="button"
                                          onClick={() => void sendMessage(suggestion)}
                                          className="px-2.5 py-1 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 text-[10.5px] font-semibold transition cursor-pointer text-left"
                                        >
                                          {suggestion}
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  <div className="mt-1 flex items-center justify-end gap-1.5 text-[9.5px] text-muted-foreground font-medium select-none">
                                    <span>{message.time}</span>
                                  </div>
                                </div>
                                {(() => {
                                  if (
                                    selected.id !== "valentina" ||
                                    message.isWarning ||
                                    message.id === "val_welcome"
                                  ) {
                                    return null;
                                  }
                                  const nextMsg =
                                    i < visibleThread.length - 1 ? visibleThread[i + 1] : null;
                                  const isLinkedToNext = Boolean(
                                    nextMsg &&
                                      nextMsg.side !== "out" &&
                                      !nextMsg.isInternalNote &&
                                      nextMsg.sender !== "system" &&
                                      nextMsg.author !== "Sistema" &&
                                      !nextMsg.isWarning &&
                                      nextMsg.id !== "val_welcome"
                                  );
                                  if (isLinkedToNext) return null;

                                  const seenIds = new Set<string>();
                                  const mergedSources: any[] = [];
                                  let k = i;
                                  while (k >= 0) {
                                    const gm = visibleThread[k];
                                    if (
                                      !gm ||
                                      gm.side === "out" ||
                                      gm.isInternalNote ||
                                      gm.sender === "system" ||
                                      gm.author === "Sistema" ||
                                      gm.isWarning ||
                                      gm.id === "val_welcome"
                                    ) {
                                      break;
                                    }
                                    k--;
                                  }
                                  for (let idx = k + 1; idx <= i; idx++) {
                                    const gm = visibleThread[idx];
                                    if (Array.isArray(gm?.knowledgeSources)) {
                                      for (const src of gm.knowledgeSources) {
                                        const key = src.id || `${src.kind}:${src.title}`;
                                        if (!seenIds.has(key)) {
                                          seenIds.add(key);
                                          mergedSources.push(src);
                                        }
                                      }
                                    }
                                  }

                                  return (
                                    <div className="mb-1 shrink-0">
                                      <MessageKnowledgeSourceButton
                                        message={
                                          mergedSources.length > 0
                                            ? { ...message, knowledgeSources: mergedSources }
                                            : message
                                        }
                                        compact
                                      />
                                    </div>
                                  );
                                })()}
                                  </div>
                                  {expandedMsgId === msgId && (
                                    <span className="ml-8 mt-1 block text-[10px] text-muted-foreground font-medium animate-in fade-in slide-in-from-top-1 duration-150">
                                      {boundary?.isSiteOriginInWhatsapp ? "Via Site · " : ""}
                                      {resolveMessageInfoAuthor({
                                        author: message.author,
                                        isMe: false,
                                        operatorName: operatorProfile?.name,
                                        chatName: selected.name,
                                      })}{" "}
                                      · {message.time}
                                    </span>
                                  )}
                                </div>
                                {boundary?.afterDivider && (
                                  <ChannelTransitionDivider kind={boundary.afterDivider} compact />
                                )}
                              </React.Fragment>
                            );
                          });
                        })()}

                        {selected?.id === "valentina" &&
                          isValentinaTyping &&
                          valentinaThoughtTrace && (
                            <div className="flex items-start gap-2 w-full py-1">
                              <AiAvatar
                                tenantId={tenant}
                                className="h-6 w-6 shrink-0 rounded-full border border-border/80 shadow-xs mt-0.5"
                              />
                              <div className="flex-1 min-w-0">
                                <AgenticThoughtTrace
                                  trace={valentinaThoughtTrace}
                                  mode="live"
                                  compact
                                  onStepReveal={() => {
                                    if (shouldStickThreadToBottomRef.current) {
                                      scrollThreadToBottom(false);
                                    }
                                  }}
                                />
                              </div>
                            </div>
                          )}

                        <div ref={endRef} />
                      </div>

                      {/* Caixa de Composição (Composer) */}
                      <div className="shrink-0 border-t border-border/70 bg-card/95 p-2.5 backdrop-blur-md">
                        {metaRestricted && (
                          <div className="mb-2 rounded-xl border border-primary/20 bg-primary/5 dark:bg-primary/10 px-2.5 py-1.5 text-[11px] text-foreground">
                            {metaWindowOpen === null ? (
                              <div className="flex items-center gap-1.5 text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
                                <span>Verificando janela de atendimento de 24h...</span>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
                                  <Clock className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span className="truncate">Janela de 24h encerrada.</span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (selected) {
                                        setShowMiniNoteComposer(false);
                                        void loadMetaTemplates(selected.id);
                                        setShowMetaTemplateModal(true);
                                      }
                                    }}
                                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-2.5 py-1 text-xs font-bold text-primary-foreground shadow-xs hover:bg-primary/90 transition cursor-pointer shrink-0"
                                  >
                                    <LayoutTemplate className="h-3.5 w-3.5" />
                                    Enviar Template
                                  </button>
                                  {canSendInternalNotes &&
                                    selected?.id &&
                                    selected.id !== "valentina" &&
                                    selected.id !== "__resolving__" && (
                                      <button
                                        type="button"
                                        data-chat-annotation-trigger="mini-meta-24h-closed"
                                        onClick={() => {
                                          const next = !showMiniNoteComposer;
                                          if (next) setShowMetaTemplateModal(false);
                                          setShowMiniNoteComposer(next);
                                        }}
                                        className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold shadow-xs transition cursor-pointer shrink-0 ${
                                          showMiniNoteComposer
                                            ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                                            : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                                        }`}
                                      >
                                        <Lock className="h-3 w-3 text-amber-500" />
                                        <span>{showMiniNoteComposer ? "Fechar" : "Anotação"}</span>
                                      </button>
                                    )}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {showMiniNoteComposer &&
                          canSendInternalNotes &&
                          selected?.id &&
                          selected.id !== "valentina" &&
                          selected.id !== "__resolving__" && (
                            <div className="mb-2">
                              <InlineChatNoteComposer
                                conversationId={selected.id}
                                compact
                                onClose={() => setShowMiniNoteComposer(false)}
                              />
                            </div>
                          )}

                        {recordingState === "recording" ? (
                          /* Modo Gravação de Áudio Ativa */
                          <div className="flex items-center gap-2 rounded-xl border border-primary/40 bg-primary/5 px-2.5 py-1.5">
                            <SystemTooltip content="Cancelar gravação">
                              <button
                                type="button"
                                onClick={discardRecording}
                                aria-label="Cancelar gravação"
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition cursor-pointer"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </SystemTooltip>

                            <div className="flex flex-1 items-center gap-2 min-w-0 px-1">
                              <span className="h-2 w-2 shrink-0 rounded-full bg-red-500 animate-ping" />
                              <div className="flex items-center gap-[3px] shrink-0">
                                {[0.5, 0.9, 0.65, 1, 0.7, 1.1, 0.6, 0.85].map((h, i) => (
                                  <div
                                    key={i}
                                    className="w-[3px] rounded-full bg-primary animate-pulse"
                                    style={{
                                      height: `${h * 14}px`,
                                      animationDelay: `${i * 75}ms`,
                                      animationDuration: `${550 + i * 65}ms`,
                                    }}
                                  />
                                ))}
                              </div>
                              <span className="text-xs font-bold text-primary tabular-nums ml-1">
                                {fmtSec(recordingSeconds)}
                              </span>
                            </div>

                            <SystemTooltip content="Parar e ouvir áudio">
                              <button
                                type="button"
                                onClick={stopRecording}
                                aria-label="Parar gravação"
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 transition cursor-pointer"
                              >
                                <Square className="h-3.5 w-3.5 fill-current" />
                              </button>
                            </SystemTooltip>
                          </div>
                        ) : recordingState === "preview" && audioUrl ? (
                          /* Modo Pré-visualização de Áudio (Ouvir / Excluir / Enviar) */
                          <div className="flex items-center gap-2">
                            <SystemTooltip content="Excluir áudio">
                              <button
                                type="button"
                                onClick={discardRecording}
                                disabled={sending}
                                aria-label="Excluir áudio gravado"
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-background text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive transition cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </SystemTooltip>

                            <div className="flex-1 min-w-0 flex justify-center">
                              <MiniAudioBubble src={audioUrl} isMe={false} />
                            </div>

                            <SystemTooltip content="Enviar áudio">
                              <button
                                type="button"
                                onClick={() => void handleSendAudio()}
                                disabled={sending || metaRestricted}
                                aria-label="Enviar áudio"
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm transition hover:bg-primary/90 active:scale-95 disabled:opacity-40 cursor-pointer"
                              >
                                {sending ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <Send className="h-4 w-4" />
                                )}
                              </button>
                            </SystemTooltip>
                          </div>
                        ) : (
                          /* Modo Padrão (Digitação ou Botão de Microfone quando vazio) */
                          <div className="flex items-end gap-2">
                            {activeProvider === "meta" &&
                              selected?.channel === "whatsapp" &&
                              selected?.id !== "valentina" && (
                                <SystemTooltip content="Templates Meta Oficiais">
                                  <button
                                    type="button"
                                    data-tour="mini.templates"
                                    onClick={() => {
                                      if (!selected) return;
                                      if (!showMetaTemplateModal) {
                                        setShowMiniNoteComposer(false);
                                        void loadMetaTemplates(selected.id);
                                      }
                                      setShowMetaTemplateModal((prev) => !prev);
                                    }}
                                    aria-label="Abrir templates Meta"
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition cursor-pointer ${
                                      showMetaTemplateModal
                                        ? "border-primary/40 bg-primary/10 text-primary"
                                        : "border-border bg-background text-muted-foreground hover:border-primary/30 hover:bg-primary/5 hover:text-primary"
                                    }`}
                                  >
                                    <LayoutTemplate className="h-4 w-4" />
                                  </button>
                                </SystemTooltip>
                              )}
                            {canSendInternalNotes &&
                              selected?.id &&
                              selected.id !== "valentina" &&
                              selected.id !== "__resolving__" && (
                                <SystemTooltip content="Anotação interna (visível só para a equipe)">
                                  <button
                                    type="button"
                                    data-chat-annotation-trigger="mini-composer"
                                    onClick={() => {
                                      const next = !showMiniNoteComposer;
                                      if (next) setShowMetaTemplateModal(false);
                                      setShowMiniNoteComposer(next);
                                    }}
                                    aria-label="Anotação interna"
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition cursor-pointer ${
                                      showMiniNoteComposer
                                        ? "border-amber-500/60 bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                        : "border-border bg-background text-muted-foreground hover:border-amber-500/40 hover:bg-amber-500/5 hover:text-amber-600"
                                    }`}
                                  >
                                    <Lock className="h-4 w-4" />
                                  </button>
                                </SystemTooltip>
                              )}
                            <textarea data-tour="mini.thread"
                              ref={textareaRef}
                              value={draft}
                              onChange={handleTextareaInput}
                              onKeyDown={handleComposerKeyDown}
                              disabled={metaRestricted}
                              rows={1}
                              placeholder={
                                selected?.id === "valentina"
                                  ? `Pergunte algo para ${aiPersona.name}...`
                                  : "Digite uma mensagem (Enter para enviar)..."
                              }
                              aria-label="Mensagem para o cliente"
                              className="min-h-9 max-h-28 flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/20 disabled:opacity-50"
                            />
                            {!draft.trim() && selected?.id !== "valentina" ? (
                              <SystemTooltip content="Gravar áudio">
                                <button
                                  type="button"
                                  onClick={() => void startRecording()}
                                  disabled={sending || metaRestricted}
                                  data-tour="mini.audio" aria-label="Gravar áudio"
                                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm transition hover:bg-primary/90 active:scale-95 disabled:opacity-40 disabled:hover:bg-primary cursor-pointer"
                                >
                                  {sending ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Mic className="h-4 w-4" />
                                  )}
                                </button>
                              </SystemTooltip>
                            ) : (
                              <button
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                }}
                                onClick={() => void handleSend()}
                                disabled={!draft.trim() || sending || metaRestricted}
                                aria-label="Enviar mensagem"
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm transition hover:bg-primary/90 active:scale-95 disabled:opacity-40 disabled:hover:bg-primary cursor-pointer"
                              >
                                {sending ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <Send className="h-4 w-4" />
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                ) : (
                  // ══════════════════════════════════════════════════════════════
                  // TELA DE LISTA DE CONVERSAS (LIST VIEW)
                  // ══════════════════════════════════════════════════════════════
                  <motion.div
                    key="list-view"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -20 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="flex h-full w-full flex-col"
                  >
                    {/* Cabeçalho da Lista */}
                    <header
                      onPointerDown={startDrag}
                      className="flex h-14 shrink-0 items-center justify-between border-b border-border/70 bg-card/95 px-3.5 backdrop-blur-md cursor-grab active:cursor-grabbing select-none"
                    >
                      <div className="flex items-center gap-2">
                        <div className="grid h-7 w-7 place-items-center rounded-lg bg-primary/10 text-primary">
                          <MessageSquare className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-xs font-bold text-foreground">
                            Atendimentos no CRM
                          </div>
                          <div className="text-[10px] text-muted-foreground font-medium">
                            {assigned.length} {assigned.length === 1 ? "conversa ativa" : "conversas ativas"}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <SystemTooltip content="Abrir no Chat completo">
                          <AppNavLink
                            href={fullChatHref}
                            onNavigate={openFullChat}
                            aria-label="Abrir no Chat"
                            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer inline-flex items-center justify-center"
                          >
                            <Maximize2 className="h-4 w-4" />
                          </AppNavLink>
                        </SystemTooltip>

                        <SystemTooltip content="Minimizar">
                          <button
                            type="button"
                            onClick={() => setOpen(false)}
                            aria-label="Minimizar"
                            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                        </SystemTooltip>
                      </div>
                    </header>

                    {/* Barra de Busca com Botão de Limpar */}
                    <div className="border-b border-border/70 bg-muted/20 p-2.5">
                      <div className="relative flex items-center">
                        <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          placeholder="Buscar por cliente ou telefone..."
                          aria-label="Buscar conversa"
                          className="h-8 w-full rounded-lg border border-border bg-background/90 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/20"
                        />
                        {search && (
                          <button
                            type="button"
                            onClick={() => setSearch("")}
                            className="absolute right-2 p-0.5 text-muted-foreground hover:text-foreground"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Lista de Atendimentos */}
                    <div data-tour="mini.list" className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 scrollbar-thin">
                      {/* Fagner / Valentina Fixado no Topo */}
                      {showAiAssistant && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedChatId("valentina");
                            markAsRead("valentina");
                            setDraft("");
                            setView("thread");
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const x = Math.min(e.clientX, window.innerWidth - 220);
                            const y = Math.min(e.clientY, window.innerHeight - 200);
                            setContextMenu({ chatId: "valentina", x, y });
                          }}
                          className="group relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-muted/70 active:scale-[0.99] cursor-pointer mb-1 border border-primary/20 bg-primary/5"
                        >
                          <div className="relative shrink-0 select-none">
                            <AiAvatar
                              tenantId={tenant}
                              className="h-9 w-9 rounded-full border border-primary/40 shadow-xs"
                            />
                            {aiUnreadCount > 0 && (
                              <SystemTooltip
                                content={`${aiUnreadCount} ${aiUnreadCount === 1 ? "mensagem não lida" : "mensagens não lidas"}`}
                              >
                                <span
                                  className="absolute -top-1 -left-1 z-10 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border-2 border-card bg-primary px-1 text-[9px] font-black text-primary-foreground shadow-soft animate-in zoom-in-50"
                                >
                                  {aiUnreadCount > 99 ? "99+" : aiUnreadCount}
                                </span>
                              </SystemTooltip>
                            )}
                            <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-card bg-primary text-primary-foreground shadow-soft">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
                              <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-white"></span>
                            </span>
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-xs font-bold text-foreground group-hover:text-primary transition-colors flex items-center gap-1.5">
                                {aiPersona.name}
                                <span className="px-1.5 py-0.2 rounded bg-primary text-primary-foreground text-[8px] font-black uppercase tracking-wider">
                                  IA
                                </span>
                              </span>
                              <span className="shrink-0 text-[10px] text-muted-foreground font-medium">
                                {aiConversation?.lastMessageTime || "Agora"}
                              </span>
                            </div>

                            <div className="mt-0.5 flex items-center justify-between gap-2">
                              <span
                                className={`truncate text-[11px] ${
                                  isValentinaTyping
                                    ? "text-primary font-semibold animate-pulse"
                                    : aiUnreadCount > 0
                                      ? "text-foreground font-semibold"
                                      : "text-muted-foreground"
                                }`}
                              >
                                {isValentinaTyping
                                  ? "Pensando..."
                                  : aiConversation?.messages?.at(-1)?.text
                                    ? previewSnippet(aiConversation.messages.at(-1)!.text)
                                    : "Assistente virtual pronto para ajudar"}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="shrink-0 text-[10px] font-bold text-primary flex items-center gap-1">
                                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                                  {isValentinaTyping ? "Pensando" : "Online"}
                                </span>
                                {aiUnreadCount > 0 && (
                                  <span className="shrink-0 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-primary px-1 text-[9px] font-extrabold text-primary-foreground shadow-xs animate-in zoom-in-50">
                                    {aiUnreadCount > 99 ? "99+" : aiUnreadCount}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </button>
                      )}

                      {filtered.length === 0 && !showAiAssistant ? (
                        <div className="flex flex-col items-center justify-center py-12 px-4 text-center my-auto">
                          <div className="grid h-12 w-12 place-items-center rounded-2xl bg-muted/80 text-muted-foreground mb-3 border border-border/60">
                            <MessageSquareDashed className="h-6 w-6 text-muted-foreground/60" />
                          </div>
                          <div className="text-xs font-bold text-foreground">
                            {search ? "Nenhuma conversa encontrada" : "Sem atendimentos no momento"}
                          </div>
                          <p className="mt-1 text-[11px] text-muted-foreground leading-relaxed max-w-[240px]">
                            {search
                              ? `Nenhum resultado corresponde à busca "${search}".`
                              : "Você não possui nenhuma conversa atribuída na sua fila 'Meus' no momento."}
                          </p>
                          <AppNavLink
                            href="/chat"
                            onNavigate={openFullChat}
                            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 px-3 py-1.5 text-xs font-semibold text-primary transition-all cursor-pointer"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Abrir Chat completo
                          </AppNavLink>
                        </div>
                      ) : (
                        filtered.map((conversation) => {
                          const last = getConversationPreviewMessage(conversation.messages);
                          const lastReal = getConversationLastRealMessage(conversation.messages);
                          const isLastFromOperator =
                            classifyConversationMessageSender(lastReal) === "operator";
                          const previewPrefix = getConversationPreviewPrefix(last);
                          const isLastInternal = last?.isInternalNote;
                          const hasSupervisorAttention = hasActiveSupervisorAttention(
                            conversation,
                            currentOperatorId,
                          );
                          const attentionTooltip = hasSupervisorAttention
                            ? `Cobrança de ${conversation.supervisorAttention?.by || "Supervisão"}${
                                conversation.supervisorAttention?.message
                                  ? `: "${conversation.supervisorAttention.message.slice(0, 120)}${
                                      conversation.supervisorAttention.message.length > 120 ? "..." : ""
                                    }"`
                                  : ""
                              } · Expira ao enviar a 1ª mensagem ao cliente`
                            : "";

                          return (
                            <button
                              key={conversation.id}
                              type="button"
                              onClick={() => selectConversation(conversation)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const x = Math.min(e.clientX, window.innerWidth - 220);
                                const y = Math.min(e.clientY, window.innerHeight - 200);
                                setContextMenu({ chatId: conversation.id, x, y });
                              }}
                              className={`group relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition active:scale-[0.99] cursor-pointer ${
                                hasSupervisorAttention
                                  ? "bg-amber-500/[0.08] hover:bg-amber-500/[0.14] border border-amber-500/45 dark:bg-amber-400/[0.09] dark:border-amber-400/40"
                                  : "hover:bg-muted/70"
                              }`}
                            >
                              <div className="relative shrink-0">
                                <CustomerAvatar
                                  avatar={conversation.avatar}
                                  name={conversation.name}
                                  initials={conversation.initials}
                                  initialsBg={conversation.initialsBg}
                                  channel={conversation.channel}
                                  tone={isLastFromOperator ? "operator" : "default"}
                                  size="md"
                                />
                                {(conversation as any).pinned && (
                                  <span
                                    className={`absolute -top-1 -left-1 grid h-3.5 w-3.5 place-items-center rounded-full shadow-xs ${
                                      isLastFromOperator
                                        ? "bg-neutral-950 text-white dark:bg-black dark:text-neutral-100"
                                        : "bg-primary text-primary-foreground"
                                    }`}
                                  >
                                    <Pin className="h-2 w-2" />
                                  </span>
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="truncate text-xs font-bold text-foreground group-hover:text-primary transition-colors">
                                      {conversation.name}
                                    </span>
                                    {hasSupervisorAttention && (
                                      <SystemTooltip content={attentionTooltip}>
                                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500 text-neutral-950 dark:bg-amber-400 dark:text-neutral-950 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider">
                                          <AlertTriangle className="h-2.5 w-2.5 shrink-0 stroke-[2.75]" />
                                          <span>ATENÇÃO!</span>
                                        </span>
                                      </SystemTooltip>
                                    )}
                                  </div>
                                  <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground font-medium tabular-nums">
                                    {getConversationPreviewTime(conversation, last)}
                                  </span>
                                </div>

                                <div className="mt-0.5 flex items-center justify-between gap-2">
                                  <span className="truncate text-[11px] text-muted-foreground flex items-center gap-1">
                                    {isLastInternal ? (
                                      <span className="text-primary font-semibold shrink-0">
                                        [Nota]
                                      </span>
                                    ) : previewPrefix ? (
                                      <span
                                        className={`font-bold shrink-0 ${
                                          previewPrefix === "Você"
                                            ? "text-neutral-950 dark:text-neutral-100"
                                            : "text-primary"
                                        }`}
                                      >
                                        {previewPrefix}:
                                      </span>
                                    ) : null}
                                    <span className="truncate">
                                      {last ? previewSnippet(last.text) : "Sem mensagens"}
                                    </span>
                                  </span>

                                  {conversation.unreadCount > 0 && (
                                    <span className="shrink-0 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-primary px-1 text-[9px] font-extrabold text-primary-foreground shadow-xs animate-in zoom-in-50">
                                      {conversation.unreadCount > 99 ? "99+" : conversation.unreadCount}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    {/* Rodapé da Lista */}
                    <footer className="flex shrink-0 items-center justify-between border-t border-border/70 bg-card/90 px-3.5 py-2 backdrop-blur-sm">
                      <span className="text-[10px] text-muted-foreground font-medium">
                        {assigned.length} {assigned.length === 1 ? "conversa" : "conversas"}
                      </span>
                      <AppNavLink
                        href="/chat"
                        onNavigate={openFullChat}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                      >
                        Abrir Chat completo
                        <ExternalLink className="h-3 w-3" />
                      </AppNavLink>
                    </footer>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Botão Gatilho / Barra Inferior Dockada (Oculta no mobile quando a MobileBottomNav já está visível com a aba Chat) */}
        {(!isMobile || !isAppShellPath(location.pathname) || open) && (
          <SystemTooltip content="Clique para abrir/fechar · Arraste para mover para os lados">
            <motion.button
              ref={buttonRef}
              type="button"
              data-drag-trigger="true"
              onPointerDown={startDrag}
              onClick={() => {
                if (dragInfoRef.current.moved) return;
                setOpen((previous) => !previous);
              }}
              aria-expanded={open}
              aria-controls="crm-chat-window"
              aria-label={open ? "Recolher conversas" : "Abrir conversas"}
              whileHover={{ scale: isDragging ? 1 : 1.02 }}
              whileTap={{ scale: isDragging ? 1 : 0.98 }}
              className={`flex h-10 min-w-36 md:min-w-40 items-center justify-between gap-2 rounded-xl md:rounded-t-xl md:rounded-b-none border md:border-b-0 border-border/90 bg-card/95 hover:bg-card px-3 text-xs font-semibold text-foreground shadow-xl backdrop-blur-md transition-colors select-none ring-1 ring-black/5 dark:ring-white/5 ${
                isDragging ? "cursor-grabbing shadow-2xl ring-primary/40" : "cursor-grab"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span
                  className="hidden md:inline-flex text-muted-foreground/40 hover:text-muted-foreground/80 transition-colors p-0.5"
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </span>
              <span className="relative flex items-center justify-center">
                <MessageCircle className="h-4 w-4 text-primary" />
                {unread > 0 && (
                  <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-primary animate-ping" />
                )}
              </span>
              <span className="tracking-tight">Conversas</span>
            </span>

            <span className="flex items-center gap-1.5">
              {unread > 0 && (
                <span className="rounded-full bg-primary px-1.5 py-0.5 text-[9px] font-extrabold text-primary-foreground shadow-xs animate-in zoom-in-50">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
              <ChevronUp
                className={`h-4 w-4 text-muted-foreground transition-transform duration-200 ${
                  open ? "rotate-180" : ""
                }`}
              />
            </span>
          </motion.button>
          </SystemTooltip>
        )}
      </div>

      {/* Mini Pop-up de Menu de Contexto (botão direito) */}
      <AnimatePresence>
        {contextMenu && (() => {
          const chat = conversations.find((c) => c.id === contextMenu.chatId);
          if (!chat) return null;
          return (
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.1 }}
              data-crm-chat-widget
              aria-live="polite"
              data-tour="mini.context-menu"
              className="fixed z-[10060] pointer-events-auto min-w-[200px] rounded-xl bg-card border border-border shadow-2xl p-1 text-xs"
              style={{ top: contextMenu.y, left: contextMenu.x }}
              onClick={(e) => e.stopPropagation()}
            >
              {chat.id !== "valentina" && (
                <button
                  type="button"
                  onClick={() => {
                    pinChat(chat.id);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
                >
                  <Pin className="h-3.5 w-3.5 text-primary" />
                  {(chat as any).pinned ? "Desafixar Chat" : "Fixar Chat"}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  markAsUnread(chat.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
              >
                <BookOpen className="h-3.5 w-3.5 text-primary" />
                Marcar como não lido
              </button>
              {chat.id !== "valentina" && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setTransferTargetChat(chat);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
                  >
                    <Forward className="h-3.5 w-3.5 text-primary" />
                    Transferir atendimento
                  </button>
                  <div className="my-1 border-t border-border/60" />
                  <button
                    type="button"
                    onClick={() => {
                      archiveFromMiniChat(chat.id);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 transition cursor-pointer"
                  >
                    <Archive className="h-3.5 w-3.5 text-amber-500" />
                    Arquivar do mini chat
                  </button>
                </>
              )}
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {/* Menu de Contexto (botão direito) em mensagens e mídias no Mini Chat */}
      <MessageContextMenu
        menu={messageContextMenu}
        isExpanded={Boolean(messageContextMenu && expandedMsgId === messageContextMenu.messageId)}
        showInfoOption={messageContextMenu?.showInfoOption ?? true}
        downloadMedia={messageContextMenu?.downloadMedia ?? null}
        onToggleInfo={handleToggleMessageInfo}
        onDownloadMedia={(media) => void handleDownloadContextMedia(media)}
        onClose={handleCloseMessageContextMenu}
        insideMiniChat
      />

      {/* Modal de Transferência de Atendimento */}
      <Dialog
        open={!!transferTargetChat}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setTransferTargetChat(null);
            setTransferSearch("");
            setHighlightedTransferOpId(null);
            setTransferInitialMeta(null);
          }
        }}
      >
        <DialogContent
          data-crm-chat-widget
          onOpenAutoFocus={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (isEditableKeyboardTarget(e.target)) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = stepActiveItem({
                items: sortedTransferOperators,
                direction: e.key === "ArrowDown" ? 1 : -1,
                currentActiveId: highlightedTransferOpId,
              });
              if (next) {
                setHighlightedTransferOpId(next.id);
                setTransferInitialMeta(null);
                scrollTransferOpIntoView(next.id);
              }
              return;
            }
            if (e.key === "Enter" && highlightedTransferOpId) {
              const targetOp = sortedTransferOperators.find((op) => op.id === highlightedTransferOpId);
              if (targetOp) {
                e.preventDefault();
                void handleExecuteTransfer(targetOp.id);
              }
              return;
            }
            const initialKey = extractInitialKeyFromKeyboardEvent(e);
            if (initialKey) {
              e.preventDefault();
              handleCycleTransferInitial(initialKey);
            }
          }}
          className="z-[10060] pointer-events-auto max-w-md p-5 bg-card text-foreground border border-border shadow-2xl"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-bold">
              <Forward className="h-4 w-4 text-primary" />
              Transferir Atendimento
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Selecione o operador que assumirá a conversa com <strong className="text-foreground">{transferTargetChat?.name}</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-2 space-y-2.5">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={transferSearch}
                onChange={(e) => {
                  setTransferSearch(e.target.value);
                  setHighlightedTransferOpId(null);
                  setTransferInitialMeta(null);
                }}
                placeholder="Buscar operador por nome..."
                className="h-8.5 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary/60 focus:ring-1 focus:ring-primary/20"
              />
            </div>

            {sortedTransferOperators.length > 0 && (
              <OperatorInitialQuickBar
                initials={transferInitials}
                activeLetter={
                  highlightedTransferOpId
                    ? normalizeInitialLetter(
                        sortedTransferOperators.find((op) => op.id === highlightedTransferOpId)?.name,
                      )
                    : null
                }
                matchMeta={transferInitialMeta}
                onSelectLetter={handleCycleTransferInitial}
              />
            )}

            <div
              ref={transferListRef}
              className="max-h-60 overflow-y-auto space-y-1 pr-1 scrollbar-thin"
            >
              {sortedTransferOperators.map((op) => {
                const isHighlighted = op.id === highlightedTransferOpId;
                return (
                  <button
                    key={op.id}
                    type="button"
                    data-transfer-op-id={op.id}
                    onClick={() => handleExecuteTransfer(op.id)}
                    disabled={transferSubmitting}
                    className={`flex w-full items-center justify-between rounded-lg p-2 text-left transition cursor-pointer disabled:opacity-50 ${
                      isHighlighted
                        ? "bg-primary/15 ring-1 ring-primary/40 shadow-2xs"
                        : "hover:bg-muted/80"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <OperatorAvatarWithInitial
                        name={op.name}
                        avatar={op.avatar}
                        sizeClassName="h-7 w-7 text-[11px]"
                        highlighted={isHighlighted}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-foreground">{op.name}</div>
                        <div className="truncate text-[10px] text-muted-foreground">
                          {(op as any).role === "admin" ? "Administrador" : "Operador"}
                        </div>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold text-primary flex items-center gap-1">
                      {transferSubmitting ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : isHighlighted ? (
                        <>Enter &rarr;</>
                      ) : (
                        <>Transferir &rarr;</>
                      )}
                    </span>
                  </button>
                );
              })}
              {sortedTransferOperators.length === 0 && (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  Nenhum outro operador disponível para transferência.
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ChatTransferDealActionModal
        open={Boolean(pendingTransferIntent)}
        intent={pendingTransferIntent}
        onClose={() => setPendingTransferIntent(null)}
        onCompleted={() => {
          if (pendingTransferIntent && selectedChatId === pendingTransferIntent.conversationId) {
            setView("list");
            setSelectedChatId(null);
          }
          setPendingTransferIntent(null);
        }}
      />
    </>
  );
}
