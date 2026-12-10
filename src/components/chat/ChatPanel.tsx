import { useConversationDealRequirement, ConversationDealRequirement } from "@/components/crm/ConversationDealRequirement";
import { ConversationDealContext, ConversationDealTransferContext, useConversationDealContext } from "@/components/crm/ConversationDealContext";
import { cachedDealContext, fetchDealContext } from "@/lib/crm/conversation-deal-client";
import { getPermittedDealActions, resolveTransferTargetDeal } from "@/lib/crm/chat-transfer-deal-action";
import { ChatTransferDealActionModal, type PendingChatTransferIntent } from "./ChatTransferDealActionModal";
import {
  saveBrowserIntent,
  readBrowserIntents,
  removeBrowserIntent,
  type BrowserIntent,
} from "@/lib/browser-outbox";
import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import { MessageReactions } from "./MessageReactions";
import { MessageStatusTicks } from "./MessageStatusTicks";
import { MessageReactionPicker } from "./MessageReactionPicker";
import { useChat, getBrtTodayDateStr, extractBrtMessageDateStr, isValentinaMessageArchived } from "@/hooks/useChatState";
import { useWhatsappConnections, useContactWhatsappHistory, whatsappConnectionAction } from "@/hooks/useWhatsappConnections";
import { WhatsappNumberPicker } from "./WhatsappNumberPicker";
import type { Message } from "@/lib/mockData";
import { WhatsappLogo, InstagramLogo, MessengerLogo, SiteLogo } from "./ChatList";
import { isSiteConversationId } from "@/lib/livechat/site-channel-policy";
import { isConversationLookupReadOnly } from "@/lib/access-control/conversation-policy";
import {
  computeChannelBoundaryMarkers,
  isSiteOriginMessage,
} from "@/lib/chat/message-channel-origin";
import { EmojiPicker } from "./EmojiPicker";
import { QuickResponsesPopover } from "./QuickResponsesPopover";
import { MetaTemplateSelectModal, Meta24hInfoModal, type ApprovedMetaTemplate } from "./MetaTemplateSelectModal";
import {
  formatMetaErrorMessagePt,
  isMetaExperimentError,
  isMetaUndeliverableError,
} from "@/lib/whatsapp/meta-template-common";
import {
  extractPendingClientMessageId,
  isOptimisticPendingMessageId,
  reconcileOrRetryMessage,
} from "@/lib/whatsapp/reconcile-client";
import { analyzeMetaUnsupportedMessage } from "@/lib/whatsapp/meta-message-text";
import { isManualTransferReasonRequired } from "@/lib/crm/manual-transfer-reason";
import { motion, AnimatePresence } from "framer-motion";
import { ChatMessagesSkeleton } from "@/components/ui/SystemSkeletons";
import {
  Smile,
  Paperclip,
  Send,
  Lock,
  UserPlus,
  UserCheck,
  CheckCircle,
  CheckCircle2,
  RotateCcw,
  Bot,
  Loader2,
  Zap,
  Clock,
  ArrowRightLeft,
  ArrowRight,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Download,
  X,
  Image,
  Film,
  Music,
  File as FileIcon,
  Search,
  Mic,
  Square,
  Trash2,
  CornerUpLeft,
  Play,
  Phone,
  PhoneOff,
  PhoneCall,
  AlertCircle,
  AlertTriangle,
  Smartphone,
  MessageSquare,
  Star,
  Sparkles,
  Package,
  Bookmark,
  LayoutTemplate,
  CircleHelp,
  Pencil,
  Copy,
  Check,
  ListTodo,
  Eye,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ValentinaAssistantModal } from "./ValentinaAssistantModal";
import {
  acquireDeployReloadHold,
  releaseDeployReloadHold,
  useDeployReloadHold,
} from "@/lib/deploy-activity-guard";
import { clearChatDraft, readChatDraft, writeChatDraft } from "@/lib/chat-drafts";
import { ProductCatalogPicker } from "./ProductCatalogPicker";
import { InlineChatTaskComposer } from "./InlineChatTaskComposer";
import {
  enqueueInlineNoteFiles,
  extractFilesFromClipboard,
  hasDraggedFiles,
  InlineChatNoteComposer,
} from "./InlineChatNoteComposer";
import {
  OperatorInitialQuickBar,
  OperatorAvatarWithInitial,
  type OperatorInitialMatchMeta,
} from "./OperatorInitialQuickBar";
import {
  sortAlphabeticallyByName,
  getAvailableInitials,
  cycleItemByInitial,
  stepActiveItem,
  normalizeInitialLetter,
  isEditableKeyboardTarget,
  extractInitialKeyFromKeyboardEvent,
} from "@/lib/operator-initial-navigation";
import { MarkEvidenceModal } from "@/components/crm/MarkEvidenceModal";
import { AiAvatar } from "@/components/ui/AiAvatar";
import { ChatMessageBubble } from "./ChatMessageBubble";
import { MessageContextMenu } from "./MessageContextMenu";
import {
  downloadChatMedia,
  extractDownloadableMediaFromMessage,
  type DownloadableMediaDescriptor,
  type MessageContextMenuState,
} from "@/lib/chat/message-context-menu";
import { ZoomableImageModal } from "./ZoomableImageModal";
import { AgenticThoughtTrace } from "@/components/valentina/chat-blocks/AgenticThoughtTrace";
import { io as socketIO, type Socket } from "socket.io-client";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  SystemTooltip,
} from "@/components/ui/tooltip";
import { toast } from "sonner";
import { usePermissions } from "@/hooks/usePermissions";
import { getAiPersona } from "@/lib/ai-persona";
import { setRememberedTabForView } from "@/lib/app-routes";
import {
  resolveTemplateVariables,
  formatPhoneNumber,
  formatVigosPhoneNumber,
  getVigosPhoneLink,
} from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ContactPhoneTypeBadge } from "@/components/crm/ContactPhonesEditor";
import type { ContactPhoneItem } from "@/lib/contact-phone-types";
import {
  useAudioPlaybackRate,
  formatAudioPlaybackRate,
  applyAudioPlaybackRate,
} from "@/lib/audio-playback-rate";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

function appendUniqueFiles(previous: File[], incoming: File[]): File[] {
  const seen = new Set(previous.map((file) => `${file.name}:${file.size}:${file.lastModified}:${file.type}`));
  const result = [...previous];
  for (const file of incoming) {
    const key = `${file.name}:${file.size}:${file.lastModified}:${file.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(file);
  }
  return result;
}

// ── Formatação padronizada do título do áudio ───────────────────────────────
export function getAudioLabel(authorName?: string, isMe?: boolean, clientName?: string): string {
  const name = isMe
    ? authorName && authorName !== "Você"
      ? authorName
      : null
    : authorName || clientName || null;

  if (name) {
    return `Áudio de ${name}`;
  }
  return isMe ? "Áudio do operador" : "Áudio do cliente";
}

// ── Player de áudio customizado ────────────────────────────────────────────
function AudioBubble({
  src,
  fileName,
  isMe,
  transcription,
  messageId,
  mediaId,
}: {
  src: string;
  fileName: string;
  isMe?: boolean;
  transcription?: string | null;
  messageId?: string;
  mediaId?: string;
}) {
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [current, setCurrent] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const [openTranscript, setOpenTranscript] = React.useState(false);
  const [localTranscript, setLocalTranscript] = React.useState<string | null>(transcription || null);
  const [loadingTranscript, setLoadingTranscript] = React.useState(false);
  const { playbackRate, cyclePlaybackRate, syncAudioElement } = useAudioPlaybackRate(audioRef, src);

  React.useEffect(() => {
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
      console.warn("[AudioBubble] Falha ao buscar transcrição:", err);
    } finally {
      setLoadingTranscript(false);
    }
  };

  const toggle = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      syncAudioElement();
      a.play().catch((err) => console.warn("[AudioBubble] Play error:", err));
      setPlaying(true);
    }
  };

  const fmt = (s: number) => {
    if (!isFinite(s) || s < 0) return "0:00";
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  // Atualização robusta de duração (inclui blindagem do bug de Infinity do Chromium em OGG/WebM)
  const updateDuration = React.useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    applyAudioPlaybackRate(a, playbackRate);
    if (isFinite(a.duration) && a.duration > 0) {
      setDuration(a.duration);
    } else if (a.duration === Infinity) {
      const onSeeked = () => {
        a.removeEventListener("seeked", onSeeked);
        if (isFinite(a.currentTime) && a.currentTime > 0) {
          setDuration(a.currentTime);
        }
        a.currentTime = 0;
      };
      a.addEventListener("seeked", onSeeked, { once: true });
      a.currentTime = 1e101;
    }
  }, [playbackRate]);

  const handleTimeUpdate = () => {
    const a = audioRef.current;
    if (!a) return;
    const ct = a.currentTime || 0;
    setCurrent(ct);

    // Se duration ainda for 0 ou infinito durante a reprodução, tenta inferir
    if (duration <= 0 || !isFinite(duration)) {
      if (isFinite(a.duration) && a.duration > 0) {
        setDuration(a.duration);
      } else if (a.seekable && a.seekable.length > 0) {
        const seekEnd = a.seekable.end(a.seekable.length - 1);
        if (isFinite(seekEnd) && seekEnd > 0) {
          setDuration(seekEnd);
        }
      } else if (ct > duration) {
        setDuration(ct);
      }
    }
  };

  const handleEnded = () => {
    const a = audioRef.current;
    setPlaying(false);
    setCurrent(0);
    if (a && (duration <= 0 || !isFinite(duration)) && a.currentTime > 0) {
      setDuration(a.currentTime);
    }
  };

  const pct = duration > 0 && isFinite(duration)
    ? Math.min(100, Math.max(0, (current / duration) * 100))
    : 0;

  // Estilos invertidos: operador (isMe) usa container bg-primary com botão branco; cliente usa bg-card com botão bg-primary
  const containerClasses = isMe
    ? "flex flex-col rounded-2xl bg-primary text-primary-foreground border border-primary/20 shadow-md px-4 py-3 w-[280px] sm:w-[320px] max-w-full"
    : "flex flex-col rounded-2xl bg-card border border-border/80 shadow-soft px-4 py-3 w-[280px] sm:w-[320px] max-w-full";

  const buttonClasses = isMe
    ? "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-primary shadow-sm hover:bg-white/90 active:scale-95 transition cursor-pointer"
    : "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-soft hover:opacity-90 active:scale-95 transition cursor-pointer";

  const titleClasses = isMe
    ? "truncate text-xs font-bold text-white leading-none"
    : "truncate text-xs font-bold text-foreground leading-none";

  const trackClasses = isMe
    ? "relative h-1.5 w-full rounded-full bg-white/25 overflow-hidden"
    : "relative h-1.5 w-full rounded-full bg-muted overflow-hidden";

  const barClasses = isMe
    ? "absolute inset-y-0 left-0 rounded-full bg-white transition-all duration-100"
    : "absolute inset-y-0 left-0 rounded-full bg-primary transition-all duration-100";

  const timeClasses = isMe
    ? "flex justify-between text-[10px] text-white/80 font-medium tracking-tight"
    : "flex justify-between text-[10px] text-muted-foreground font-medium tracking-tight";

  const speedButtonClasses = isMe
    ? playbackRate > 1
      ? "inline-flex h-4.5 px-1.5 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold tracking-tight bg-white text-primary shadow-2xs hover:bg-white/90 active:scale-95 transition cursor-pointer tabular-nums"
      : "inline-flex h-4.5 px-1.5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tracking-tight bg-white/20 text-white hover:bg-white/30 active:scale-95 transition cursor-pointer tabular-nums"
    : playbackRate > 1
      ? "inline-flex h-4.5 px-1.5 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold tracking-tight bg-primary text-primary-foreground shadow-2xs hover:opacity-90 active:scale-95 transition cursor-pointer tabular-nums"
      : "inline-flex h-4.5 px-1.5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tracking-tight bg-muted text-muted-foreground hover:text-foreground hover:bg-muted/80 border border-border/80 active:scale-95 transition cursor-pointer tabular-nums";

  const isPendingLocal = Boolean(
    !localTranscript &&
      ((messageId && (messageId.startsWith("msg-") || messageId.startsWith("temp-"))) ||
        (!messageId && !mediaId)),
  );

  return (
    <div data-tour="message.audio" className={containerClasses}>
      <audio
        ref={audioRef}
        src={src}
        preload="auto"
        onPlay={() => syncAudioElement()}
        onLoadedMetadata={updateDuration}
        onDurationChange={updateDuration}
        onCanPlayThrough={updateDuration}
        onTimeUpdate={handleTimeUpdate}
        onEnded={handleEnded}
      />
      <div className="flex items-center gap-3 w-full">
        {/* Play / Pause */}
        <button
          type="button"
          onClick={toggle}
          className={buttonClasses}
          aria-label={playing ? "Pausar áudio" : "Tocar áudio"}
        >
          {playing ? (
            <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>

        <div className="flex flex-1 flex-col gap-1.5 min-w-0">
          {/* Nome do arquivo padronizado + seletor de velocidade + seta discreta para transcrição */}
          <div className="flex items-center justify-between gap-1.5">
            <p className={titleClasses}>{fileName}</p>
            <div className="flex items-center gap-1 shrink-0">
              <SystemTooltip
                content={`Velocidade ${formatAudioPlaybackRate(playbackRate)} (clique para alternar: 1x → 1.5x → 2.0x → 2.5x)`}
              >
                <button
                  type="button"
                  onClick={cyclePlaybackRate}
                  aria-label={`Velocidade de reprodução: ${formatAudioPlaybackRate(playbackRate)}`}
                  className={speedButtonClasses}
                >
                  {formatAudioPlaybackRate(playbackRate)}
                </button>
              </SystemTooltip>
              <SystemTooltip content={openTranscript ? "Ocultar transcrição" : "Ver transcrição"}>
                <button
                  type="button"
                  onClick={handleToggleTranscript}
                  aria-label={openTranscript ? "Ocultar transcrição" : "Ver transcrição"}
                  className={
                    isMe
                      ? "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-white/55 hover:text-white hover:bg-white/10 transition cursor-pointer"
                      : "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/55 hover:text-foreground hover:bg-muted/60 transition cursor-pointer"
                  }
                >
                  <ChevronDown
                    className={`h-3 w-3 transition-transform duration-200 ${openTranscript ? "rotate-180" : ""}`}
                  />
                </button>
              </SystemTooltip>
            </div>
          </div>

          {/* Barra de progresso */}
          <div className={trackClasses}>
            <div className={barClasses} style={{ width: `${pct}%` }} />
            <input
              type="range"
              aria-label="Progresso de reprodução do áudio"
              min={0}
              max={duration > 0 && isFinite(duration) ? duration : 1}
              step={0.05}
              value={current}
              onChange={(e) => {
                const v = Number(e.target.value);
                setCurrent(v);
                if (audioRef.current && isFinite(v)) {
                  audioRef.current.currentTime = v;
                }
              }}
              className="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
            />
          </div>

          {/* Tempo */}
          <div className={timeClasses}>
            <span>{fmt(current)}</span>
            <span>{fmt(duration)}</span>
          </div>
        </div>
      </div>

      {openTranscript && (
        <div
          className={
            isMe
              ? "mt-2 pt-2 border-t border-white/15 text-[11px] leading-relaxed text-white/90 select-text"
              : "mt-2 pt-2 border-t border-border/60 text-[11px] leading-relaxed text-foreground/85 select-text"
          }
        >
          {loadingTranscript || isPendingLocal ? (
            <span className="inline-flex items-center gap-1.5 opacity-75 italic">
              <Loader2 className="h-3 w-3 animate-spin shrink-0" />
              Transcrevendo áudio...
            </span>
          ) : localTranscript ? (
            <p className="whitespace-pre-wrap break-words">{localTranscript}</p>
          ) : (
            <span className="opacity-70 italic">Transcrição indisponível para este áudio.</span>
          )}
        </div>
      )}
    </div>
  );
}

// ── Card de documento ──────────────────────────────────────────────────────
function DocumentCard({ src, fileName }: { src: string; fileName: string }) {
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  const isExcel = ["xls", "xlsx", "csv"].includes(ext);
  const isWord = ["doc", "docx"].includes(ext);
  const isPdf = ext === "pdf";
  const isPpt = ["ppt", "pptx"].includes(ext);

  const iconBg = isPdf
    ? "bg-red-100 text-red-500"
    : isExcel
      ? "bg-emerald-100 text-emerald-600"
      : isWord
        ? "bg-blue-100 text-blue-600"
        : isPpt
          ? "bg-orange-100 text-orange-500"
          : "bg-muted text-muted-foreground";

  const typeLabel = isPdf
    ? "PDF"
    : isExcel
      ? "Planilha"
      : isWord
        ? "Word"
        : isPpt
          ? "Apresentação"
          : "Documento";

  const downloadHref = src.includes("/api/baileys/media")
    ? `${src}${src.includes("?") ? "&" : "?"}download=1&fileName=${encodeURIComponent(fileName)}`
    : src;

  return (
    <div data-tour="message.media" className="flex items-center gap-3 rounded-2xl bg-card border border-border shadow-soft px-4 py-3 min-w-[240px] max-w-xs">
      <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${iconBg}`}>
        <FileText className="h-5 w-5" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="truncate text-xs font-bold text-foreground">{fileName}</p>
        <p className="text-[10px] text-muted-foreground uppercase font-semibold tracking-wide mt-0.5">
          {typeLabel}
        </p>
      </div>
      <SystemTooltip content="Baixar documento">
        <a
          href={downloadHref}
          download={fileName}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Baixar ${fileName}`}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary hover:bg-primary/20 transition border border-primary/20"
        >
          <Download className="h-4 w-4" />
        </a>
      </SystemTooltip>
    </div>
  );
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

export function renderTextWithLinks(text: string, isMe?: boolean, isInternalNote?: boolean) {
  if (!text) return "";

  // Regular expression to match URLs starting with http://, https://, or www.
  const urlRegex = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi;

  const parts = text.split(urlRegex);
  if (parts.length === 1) {
    return renderInlineBoldSegments(text, "txt");
  }

  return parts.map((part, index) => {
    const isUrl = part.match(/^https?:\/\//i) || part.match(/^www\./i);
    if (isUrl) {
      let url = part;
      let trailing = "";

      const commonTrailing = url.match(/[.,?!;:()]+$/);
      if (commonTrailing) {
        const count = commonTrailing[0].length;
        url = url.slice(0, -count);
        trailing = commonTrailing[0];
      }

      let href = url;
      if (url.toLowerCase().startsWith("www.")) {
        href = `https://${url}`;
      }

      let linkClass = "underline font-semibold break-all transition-all";
      if (isMe) {
        linkClass += " text-white hover:text-white/80 decoration-white/70";
      } else if (isInternalNote) {
        linkClass += " text-amber-800 hover:text-amber-950 decoration-amber-800/70";
      } else {
        linkClass += " text-primary hover:opacity-85 decoration-primary/70";
      }

      return (
        <span key={index}>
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
        </span>
      );
    }

    return <React.Fragment key={index}>{renderInlineBoldSegments(part, `p-${index}`)}</React.Fragment>;
  });
}

export function renderMessageContent(
  text: string,
  onMediaClick?: (type: "image" | "video", url: string) => void,
  isMe?: boolean,
  onSaveSticker?: (messageId: string, url: string) => void,
  authorName?: string,
  clientName?: string,
  mediaInterpretation?: string | null,
  messageRowId?: string,
) {
  // Separar a tag de mídia da legenda (se enviada com a mídia)
  const normalizedMediaInput = text.replace(/\[SEND_IMAGE:([^\]]+)\]/gi, (_m, rawUrl: string) => {
    const trimmed = String(rawUrl || "").trim();
    const kfMatch = trimmed.match(/(kf-[a-z0-9-]+)(?:\.([a-z0-9]+))?/i);
    const resolvedUrl = kfMatch
      ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileId=${encodeURIComponent(kfMatch[1])}`
      : trimmed;
    const fName = kfMatch ? `${kfMatch[1]}.${kfMatch[2] || "png"}` : "equipamento.png";
    return `[LOCAL_MEDIA:image:${resolvedUrl}:${fName}]`;
  });
  const newlineIndex = normalizedMediaInput.indexOf("\n");
  const mediaTag = newlineIndex !== -1 ? normalizedMediaInput.slice(0, newlineIndex).trim() : normalizedMediaInput.trim();
  const captionText = newlineIndex !== -1 ? normalizedMediaInput.slice(newlineIndex + 1).trim() : "";

  const wrapMediaWithCaption = (mediaNode: React.ReactNode) => {
    if (!captionText) return mediaNode;
    return (
      <div className="flex flex-col gap-1.5 max-w-sm sm:max-w-md">
        {mediaNode}
        <p className="whitespace-pre-wrap text-sm leading-relaxed px-0.5 pt-0.5 font-medium select-text">
          {renderTextWithLinks(captionText, isMe)}
        </p>
      </div>
    );
  };

  // ── Preview local de mídia enviada (objectURL temporário) ─────────────────
  if (mediaTag.startsWith("[LOCAL_MEDIA:")) {
    // Formato: [LOCAL_MEDIA:type:blobUrl:filename]
    // blobUrl pode conter ':', então capturamos filename do final
    const rest = mediaTag.slice("[LOCAL_MEDIA:".length);
    const typeEnd = rest.indexOf(":");
    const type = rest.slice(0, typeEnd);
    const afterType = rest.slice(typeEnd + 1);
    // filename é tudo após o último ':', sem o ']' de fechamento
    const lastColon = afterType.lastIndexOf(":");
    const blobUrl = afterType.slice(0, lastColon);
    const fileName = afterType.slice(lastColon + 1).replace(/\]$/, "");
    const catalogFallbackUrl = fileName
      ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(fileName)}`
      : "";

    if (type === "image") {
      return wrapMediaWithCaption(
        <div
          data-tour="message.media"
          className="relative group w-full max-w-sm sm:max-w-md rounded-2xl overflow-hidden border border-border/80 bg-black/5 hover:opacity-95 transition cursor-pointer shadow-soft"
          onClick={(e) => {
            e.stopPropagation();
            const imgEl = e.currentTarget.querySelector("img");
            const activeSrc = imgEl?.src || blobUrl;
            if (onMediaClick) {
              onMediaClick("image", activeSrc);
            } else {
              window.open(activeSrc, "_blank");
            }
          }}
        >
          <img
            src={blobUrl}
            alt={fileName}
            className="max-h-72 sm:max-h-80 w-full object-contain rounded-2xl"
            onError={(e) => {
              if (catalogFallbackUrl && !e.currentTarget.dataset.fallbackTried) {
                e.currentTarget.dataset.fallbackTried = "1";
                e.currentTarget.src = catalogFallbackUrl;
              }
            }}
          />
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition rounded-2xl" />
        </div>
      );
    }

    if (type === "video") {
      return wrapMediaWithCaption(
        <div
          className="relative group w-full max-w-sm sm:max-w-md rounded-2xl overflow-hidden cursor-pointer bg-black/5 flex items-center justify-center border border-border shadow-soft"
          onClick={(e) => {
            e.stopPropagation();
            if (onMediaClick) {
              onMediaClick("video", blobUrl);
            }
          }}
        >
          <video
            src={blobUrl}
            className="max-h-72 sm:max-h-80 w-full object-contain rounded-2xl pointer-events-none"
          />
          <div className="absolute inset-0 flex items-center justify-center bg-black/10 group-hover:bg-black/25 transition">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-md backdrop-blur-xs transition group-hover:scale-105">
              <Play className="h-5 w-5 fill-slate-800 ml-0.5" />
            </div>
          </div>
        </div>
      );
    }

    if (type === "audio") {
      const audioTitle = getAudioLabel(authorName, isMe, clientName);
      return wrapMediaWithCaption(
        <AudioBubble
          src={blobUrl}
          fileName={audioTitle}
          isMe={isMe}
          transcription={mediaInterpretation}
          messageId={messageRowId}
        />,
      );
    }

    if (type === "sticker") {
      return wrapMediaWithCaption(
        <div className="relative w-44 h-44 sm:w-52 sm:h-52 group overflow-visible">
          <img
            src={blobUrl}
            alt={fileName || "Figurinha"}
            className="w-full h-full object-contain drop-shadow-sm hover:scale-105 transition-transform duration-200"
          />
        </div>
      );
    }

    // document
    return wrapMediaWithCaption(<DocumentCard src={blobUrl} fileName={fileName} />);
  }

  if (mediaTag.startsWith("[MEDIA:")) {
    const match = mediaTag.match(/^\[MEDIA:(image|video|audio|document|sticker)\]([^:]+)(?::(.+))?$/);
    if (match) {
      const [, type, messageId, extra] = match;
      const mediaUrl = `${BACKEND_URL}/api/baileys/media?messageId=${messageId}`;
      const catalogFallbackUrl = extra
        ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(extra)}`
        : "";

      if (type === "image") {
        return wrapMediaWithCaption(
          <div
            data-tour="message.media"
            className="relative group w-full max-w-sm sm:max-w-md rounded-2xl overflow-hidden border border-border/80 bg-black/5 hover:opacity-95 transition cursor-pointer shadow-soft"
            onClick={(e) => {
              e.stopPropagation();
              const imgEl = e.currentTarget.querySelector("img");
              const activeSrc = imgEl?.src || mediaUrl;
              if (onMediaClick) {
                onMediaClick("image", activeSrc);
              } else {
                window.open(activeSrc, "_blank");
              }
            }}
          >
            <img
              src={mediaUrl}
              alt={extra || "Imagem"}
              className="max-h-72 sm:max-h-80 w-full object-contain rounded-2xl"
              onError={(e) => {
                if (catalogFallbackUrl && !e.currentTarget.dataset.fallbackTried) {
                  e.currentTarget.dataset.fallbackTried = "1";
                  e.currentTarget.src = catalogFallbackUrl;
                }
              }}
            />
          </div>
        );
      }

      if (type === "video") {
        return wrapMediaWithCaption(
          <div
            className="relative group w-full max-w-sm sm:max-w-md rounded-2xl overflow-hidden border border-border/80 bg-black/5 cursor-pointer flex items-center justify-center shadow-soft"
            onClick={(e) => {
              e.stopPropagation();
              if (onMediaClick) {
                onMediaClick("video", mediaUrl);
              }
            }}
          >
            <video src={mediaUrl} className="max-h-72 sm:max-h-80 w-full object-contain pointer-events-none rounded-2xl" />
            <div className="absolute inset-0 flex items-center justify-center bg-black/10 group-hover:bg-black/25 transition">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-md backdrop-blur-xs transition group-hover:scale-105">
                <Play className="h-5 w-5 fill-slate-800 ml-0.5" />
              </div>
            </div>
          </div>
        );
      }

      if (type === "audio") {
        const audioTitle = getAudioLabel(authorName, isMe, clientName);
        return wrapMediaWithCaption(
          <AudioBubble
            src={mediaUrl}
            fileName={audioTitle}
            isMe={isMe}
            transcription={mediaInterpretation}
            messageId={messageRowId}
            mediaId={messageId}
          />,
        );
      }

      if (type === "document") {
        const fileName = extra || "documento";
        return wrapMediaWithCaption(<DocumentCard src={mediaUrl} fileName={fileName} />);
      }

      if (type === "sticker") {
        return wrapMediaWithCaption(
          <div className="relative w-44 h-44 sm:w-52 sm:h-52 group overflow-visible">
            <img
              src={mediaUrl}
              alt="Figurinha"
              className="w-full h-full object-contain drop-shadow-sm hover:scale-105 transition-transform duration-200"
              onError={(e) => {
                const target = e.currentTarget;
                target.style.display = "none";
                const fb = target.nextElementSibling as HTMLElement | null;
                if (fb) fb.style.display = "flex";
              }}
            />
            <div
              className="w-full h-full items-center justify-center text-muted-foreground hidden"
              aria-label="Figurinha"
            >
              <Sparkles className="h-10 w-10" />
            </div>
            {onSaveSticker && (
              <SystemTooltip content="Salvar figurinha">
                <button
                  type="button"
                  aria-label="Salvar figurinha"
                  onClick={() => onSaveSticker(messageId, mediaUrl)}
                  className="absolute -top-1 -right-1 opacity-0 group-hover:opacity-100 p-1.5 rounded-full bg-black/60 text-white hover:bg-black/80 hover:scale-110 transition-all duration-150 cursor-pointer shadow-md z-10"
                >
                  <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                </button>
              </SystemTooltip>
            )}
          </div>
        );
      }
    }
  }

  // Fallback inteligente para mensagens antigas com tag [Arquivo anexado: *.jpg]
  const legacyImgTagMatch = mediaTag.match(
    /^\[(?:Arquivo|Imagem)\s+(?:anexad[oa]|enviad[oa])[^:]*:\s*([^\]]+\.(?:jpe?g|png|webp|gif|bmp))\]$/i
  );
  if (legacyImgTagMatch) {
    const fileName = legacyImgTagMatch[1].trim();
    const catalogImgUrl = `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(fileName)}`;
    return wrapMediaWithCaption(
      <div
        className="relative group w-full max-w-sm sm:max-w-md rounded-2xl overflow-hidden border border-border/80 bg-black/5 hover:opacity-95 transition cursor-pointer shadow-soft"
        onClick={(e) => {
          e.stopPropagation();
          if (onMediaClick) {
            onMediaClick("image", catalogImgUrl);
          } else {
            window.open(catalogImgUrl, "_blank");
          }
        }}
      >
        <img
          src={catalogImgUrl}
          alt={fileName}
          className="max-h-72 sm:max-h-80 w-full object-contain rounded-2xl"
        />
        <div className="px-2.5 py-1.5 bg-black/40 text-white text-[10px] font-medium truncate">
          {fileName}
        </div>
      </div>
    );
  }

  // Fallback para texto plano
  return <p className="whitespace-pre-wrap">{renderTextWithLinks(text, isMe)}</p>;
}

/** Detecta se o texto contém apenas emojis (inclui modificadores e ZWJ sequences) */
export function isEmojiOnly(text: string): boolean {
  const stripped = text.replace(/[\u200D\uFE0F\u20E3]/g, "").trim();
  if (!stripped) return false;
  // Regex que cobre emoji base + modificadores
  const emojiRegex =
    /^(\p{Emoji_Presentation}|\p{Extended_Pictographic}|[\u{1F1E0}-\u{1F1FF}]|\u{1F3FB}-\u{1F3FF}|\u{1F466}-\u{1F469})+$/u;
  return emojiRegex.test(stripped);
}

export interface QuotedMediaInfo {
  isMedia: boolean;
  mediaType: "image" | "video" | "audio" | "document" | "sticker" | null;
  label: string;
  thumbnailUrl: string | null;
  fallbackThumbnailUrl: string | null;
  fileName: string | null;
}

export function parseQuotedMedia(content: string | null | undefined): QuotedMediaInfo {
  if (!content) {
    return {
      isMedia: false,
      mediaType: null,
      label: "",
      thumbnailUrl: null,
      fallbackThumbnailUrl: null,
      fileName: null,
    };
  }

  const newlineIndex = content.indexOf("\n");
  const mediaTag = newlineIndex !== -1 ? content.slice(0, newlineIndex).trim() : content.trim();
  const captionText = newlineIndex !== -1 ? content.slice(newlineIndex + 1).trim() : "";

  const getDefaultMediaLabel = (
    type: "image" | "video" | "audio" | "document" | "sticker",
    fileName?: string | null
  ) => {
    if (captionText) return captionText;
    if (type === "image") return "Foto";
    if (type === "video") return "Vídeo";
    if (type === "audio") return "Áudio";
    if (type === "sticker") return "Figurinha";
    return fileName || "Documento";
  };

  if (mediaTag.startsWith("[LOCAL_MEDIA:")) {
    const inner = mediaTag.slice("[LOCAL_MEDIA:".length).replace(/\]$/, "");
    const typeEnd = inner.indexOf(":");
    const rawType = (typeEnd !== -1 ? inner.slice(0, typeEnd) : inner).toLowerCase();
    const mediaType = (
      ["image", "video", "audio", "document", "sticker"].includes(rawType) ? rawType : "document"
    ) as "image" | "video" | "audio" | "document" | "sticker";

    const afterType = typeEnd !== -1 ? inner.slice(typeEnd + 1) : "";
    const lastColon = afterType.lastIndexOf(":");
    const rawUrl = lastColon !== -1 ? afterType.slice(0, lastColon).trim() : afterType.trim();
    const fileName = lastColon !== -1 ? afterType.slice(lastColon + 1).trim() : null;
    const catalogFallbackUrl = fileName
      ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(fileName)}`
      : null;

    const isVisual = mediaType === "image" || mediaType === "sticker";
    return {
      isMedia: true,
      mediaType,
      label: getDefaultMediaLabel(mediaType, fileName),
      thumbnailUrl: isVisual ? rawUrl || catalogFallbackUrl : null,
      fallbackThumbnailUrl: isVisual ? catalogFallbackUrl : null,
      fileName,
    };
  }

  if (mediaTag.startsWith("[MEDIA:")) {
    const match = mediaTag.match(
      /^\[MEDIA:(image|video|audio|document|sticker)\]([^:\]]*)(?::([^\]]+))?$/
    );
    if (match) {
      const [, rawType, rawMessageId, rawFileName] = match;
      const mediaType = rawType as "image" | "video" | "audio" | "document" | "sticker";
      const messageId = rawMessageId?.trim() || "";
      const fileName = rawFileName?.trim() || null;
      const mediaUrl = messageId
        ? `${BACKEND_URL}/api/baileys/media?messageId=${encodeURIComponent(messageId)}`
        : null;
      const catalogFallbackUrl = fileName
        ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(fileName)}`
        : null;

      const isVisual = mediaType === "image" || mediaType === "sticker";
      return {
        isMedia: true,
        mediaType,
        label: getDefaultMediaLabel(mediaType, fileName),
        thumbnailUrl: isVisual ? mediaUrl || catalogFallbackUrl : null,
        fallbackThumbnailUrl: isVisual ? catalogFallbackUrl : null,
        fileName,
      };
    }
  }

  if (mediaTag.startsWith("[MEDIA_URL:")) {
    const inner = mediaTag.slice("[MEDIA_URL:".length).replace(/\]$/, "");
    const typeEnd = inner.indexOf(":");
    const rawType = (typeEnd !== -1 ? inner.slice(0, typeEnd) : inner).toLowerCase();
    const mediaType = (
      ["image", "video", "audio", "document", "sticker"].includes(rawType) ? rawType : "document"
    ) as "image" | "video" | "audio" | "document" | "sticker";
    const afterType = typeEnd !== -1 ? inner.slice(typeEnd + 1) : "";
    const lastColon = afterType.lastIndexOf(":");
    const hasHttpAfterLastColon =
      lastColon !== -1 && /^\/\//.test(afterType.slice(lastColon + 1));
    const rawUrl =
      lastColon !== -1 && !hasHttpAfterLastColon
        ? afterType.slice(0, lastColon).trim()
        : afterType.trim();
    const fileName =
      lastColon !== -1 && !hasHttpAfterLastColon ? afterType.slice(lastColon + 1).trim() : null;
    const isVisual = mediaType === "image" || mediaType === "sticker";
    return {
      isMedia: true,
      mediaType,
      label: getDefaultMediaLabel(mediaType, fileName),
      thumbnailUrl: isVisual ? rawUrl : null,
      fallbackThumbnailUrl: null,
      fileName,
    };
  }

  const unsupportedPreview = analyzeMetaUnsupportedMessage(content);
  if (unsupportedPreview) {
    return {
      isMedia: false,
      mediaType: null,
      label: unsupportedPreview.previewLabel,
      thumbnailUrl: null,
      fallbackThumbnailUrl: null,
      fileName: null,
    };
  }

  return {
    isMedia: false,
    mediaType: null,
    label: content,
    thumbnailUrl: null,
    fallbackThumbnailUrl: null,
    fileName: null,
  };
}

export function getFriendlyQuotedContent(content: string | null | undefined): string {
  return parseQuotedMedia(content).label;
}

export interface QuotedMessagePreviewProps {
  sender: string;
  content: string | null | undefined;
  variant?: "outgoing" | "incoming" | "card" | "composer";
  onClick?: (e: React.MouseEvent) => void;
  className?: string;
}

export function QuotedMessagePreview({
  sender,
  content,
  variant = "incoming",
  onClick,
  className = "",
}: QuotedMessagePreviewProps) {
  const parsed = useMemo(() => parseQuotedMedia(content), [content]);
  const [thumbSrc, setThumbSrc] = useState<string | null>(parsed.thumbnailUrl);
  const [thumbHidden, setThumbHidden] = useState(false);

  useEffect(() => {
    setThumbSrc(parsed.thumbnailUrl);
    setThumbHidden(false);
  }, [parsed.thumbnailUrl]);

  const renderMediaIcon = () => {
    if (!parsed.isMedia) return null;
    const iconClass = "h-3.5 w-3.5 shrink-0 inline-block opacity-85";
    switch (parsed.mediaType) {
      case "image":
        return <Image className={iconClass} />;
      case "video":
        return <Film className={iconClass} />;
      case "audio":
        return <Mic className={iconClass} />;
      case "document":
        return <FileText className={iconClass} />;
      case "sticker":
        return <Sparkles className={iconClass} />;
      default:
        return null;
    }
  };

  if (variant === "composer") {
    return (
      <div className={`flex items-center justify-between gap-3 flex-1 min-w-0 ${className}`}>
        <div className="min-w-0 flex-1">
          <div className="font-bold text-primary mb-0.5 truncate">Respondendo a {sender}</div>
          <div className="truncate text-muted-foreground font-medium text-[11px] flex items-center gap-1.5">
            {renderMediaIcon()}
            <span className="truncate">{parsed.label}</span>
          </div>
        </div>
        {thumbSrc && !thumbHidden && (
          <div className="h-11 w-11 shrink-0 rounded-lg overflow-hidden border border-border/60 bg-black/5">
            <img
              src={thumbSrc}
              alt={parsed.label || "Miniatura"}
              className="h-full w-full object-cover"
              onError={() => {
                if (parsed.fallbackThumbnailUrl && thumbSrc !== parsed.fallbackThumbnailUrl) {
                  setThumbSrc(parsed.fallbackThumbnailUrl);
                } else {
                  setThumbHidden(true);
                }
              }}
            />
          </div>
        )}
      </div>
    );
  }

  const containerStyles =
    variant === "outgoing"
      ? "border-l-white/75 bg-black/15 hover:bg-black/25 text-white/95"
      : variant === "card"
        ? "border-l-primary bg-card/95 border border-border/80 hover:bg-card text-muted-foreground shadow-xs"
        : "border-l-primary bg-muted hover:bg-muted/80 text-muted-foreground";

  const senderStyles =
    variant === "outgoing" ? "text-white font-bold opacity-95" : "text-primary font-bold";

  return (
    <div
      onClick={onClick}
      className={`flex items-stretch justify-between gap-2.5 rounded-lg border-l-4 overflow-hidden select-none max-w-full cursor-pointer transition ${containerStyles} ${className}`}
    >
      <div className="flex flex-col justify-center min-w-0 flex-1 py-1.5 pl-2.5 pr-1">
        <div className={`text-[10px] leading-tight mb-0.5 truncate ${senderStyles}`}>
          {sender}
        </div>
        <div className="truncate font-medium text-[11px] flex items-center gap-1">
          {renderMediaIcon()}
          <span className="truncate">{parsed.label}</span>
        </div>
      </div>
      {thumbSrc && !thumbHidden && (
        <div className="h-12 w-12 shrink-0 overflow-hidden bg-black/10 self-center">
          <img
            src={thumbSrc}
            alt={parsed.label || "Foto citada"}
            className="h-full w-full object-cover"
            onError={() => {
              if (parsed.fallbackThumbnailUrl && thumbSrc !== parsed.fallbackThumbnailUrl) {
                setThumbSrc(parsed.fallbackThumbnailUrl);
              } else {
                setThumbHidden(true);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}

interface TransientChatPanelState {
  text: string;
  replyingTo: any;
  attachments: File[];
  msgMode: "client" | "internal" | "task";
  noteScope: "current" | "general";
  msgSearch: string;
  showMsgSearch: boolean;
  showSystemInfo?: boolean;
}

const transientChatPanelCache = new Map<string, TransientChatPanelState>();

export function ChatPanel({ embedded = false }: { embedded?: boolean }) {
  const {
    activeChat,
    conversations,
    activeQueue,
    setActiveQueue,
    activeProvider: tenantActiveProvider,
    sendMessage,
    dismissPendingMessage,
    captureChat,
    transferChat,
    finishChat,
    logSystemEvent,
    rightSidebarOpen,
    setRightSidebarOpen,
    tenant,
    sectors,
    operators,
    quickResponses,
    templates,
    createQuickResponse,
    updateQuickResponse,
    deleteQuickResponse,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    currentOperatorId,
    sessionRole,
    operatorProfile,
    currentGroup,
    selectedChatId,
    setSelectedChatId,
    hydratingChatId,
    setActiveView,
    markAsRead,
    refreshConversations,
    clientTypingStatus,
    messageStatusOverrides,
    operatorTypingStatus,
    isValentinaTyping,
    valentinaThoughtTrace,
    reloadValentinaHistory,
    valentinaResetAt,
    resetValentinaChat,
    acknowledgeWhisper,
    toggleReaction,
    syncConversationMessages,
    updateClientInfo,
    updateTags,
  } = useChat();

  const connectionsState = useWhatsappConnections(tenant);
  const activeProvider = connectionsState.connections.find(connection => connection.id === activeChat?.whatsappConnectionId)?.provider || tenantActiveProvider;
  const dedicatedConnection = connectionsState.dedicatedConnectionId
    ? connectionsState.connections.find((c) => c.id === connectionsState.dedicatedConnectionId) || null
    : null;
  const activePersonalConnection = activeChat?.whatsappConnectionId
    ? connectionsState.connections.find((c) => c.id === activeChat.whatsappConnectionId && !c.corporate) || null
    : null;
  const isDedicatedMetaBlocked = Boolean(
    connectionsState.isDedicatedBaileysUser &&
      connectionsState.dedicatedConnectionId &&
      activeChat &&
      activeChat.id !== "valentina" &&
      activeChat.channel === "whatsapp" &&
      !isSiteConversationId(activeChat.id) &&
      !activeChat.whatsappConnectionId,
  );
  const isActivePersonalDisconnected = Boolean(
    activePersonalConnection && activePersonalConnection.status !== "connected",
  );
  const [openingDedicatedFromMeta, setOpeningDedicatedFromMeta] = useState(false);
  const [showAllNumbers] = useState(true);
  const [choosingWhatsappNumber, setChoosingWhatsappNumber] = useState(false);
  const unifiedHistory = useContactWhatsappHistory(tenant, activeChat?.id, connectionsState.enabled && showAllNumbers && activeChat?.channel === "whatsapp" && !isSiteConversationId(activeChat.id) && activeChat.id !== "valentina");
  const openSourceConversation = async (id: string) => {
    await refreshConversations(id);
    setActiveQueue(
      permissions?.chat?.restrictToOwnChats === true || permissions?.chat?.canViewQueueAll === false
        ? "meus"
        : "todos",
    );
    setSelectedChatId(id);
  };

  const aiPersona = getAiPersona(tenant || "valem");

  const activeTyping = activeChat ? clientTypingStatus[activeChat.id] : null;
  const activeOperatorTyping = activeChat ? operatorTypingStatus[activeChat.id] : null;

  const {
    permissions,
    canCaptureChat,
    canTransferChat,
    canFinishChat,
    canOverrideChat,
    canSendInternalNotes,
    canEditClientInfo,
    canManageTags,
    canManageRdCrm,
    canChangeWalletOperator,
    canManageGlobalTemplates,
    canViewCrm,
    canCloseDeals,
    canEditDeals,
    canMoveStages,
  } = usePermissions();

  // ── Flags de permissão derivadas do grupo de acesso ──────────────────────
  const dealRequirement = useConversationDealRequirement(activeChat?.id);
  const dealContext = useConversationDealContext(activeChat?.id);
  const draftContextVersion = useRef<number | undefined>(undefined);
  const initialTransientState = activeChat?.id ? transientChatPanelCache.get(activeChat.id) : undefined;
  const [noteScope, setNoteScope] = useState<"current" | "general">(initialTransientState?.noteScope ?? "current");
  const isOwner = !!activeChat && activeChat.operatorId === currentOperatorId;
  const readPrincipal = useMemo(
    () => ({
      tenantId: tenant ?? "",
      operator: { id: currentOperatorId, role: sessionRole ?? undefined, groupId: currentGroup?.id ?? null },
      permissions,
      accessGroup: currentGroup,
    }),
    [tenant, currentOperatorId, sessionRole, permissions, currentGroup],
  );
  const isLookupReadOnly = useMemo(() => {
    if (!activeChat || activeChat.id === "valentina") return false;
    if (activeChat.lookupReadOnly) return true;
    return isConversationLookupReadOnly(readPrincipal, {
      id: activeChat.id,
      tenantId: tenant ?? "",
      operatorId: activeChat.operatorId ?? null,
      queueState: activeChat.queue,
      mainChannel: activeChat.channel,
      whatsappConnectionId: activeChat.whatsappConnectionId ?? null,
      connectionCanRead: Boolean(activeChat.whatsappConnectionId),
    });
  }, [activeChat, readPrincipal, tenant]);
  const canEditHeaderClientInfo = canEditClientInfo && !isLookupReadOnly;
  const [isDealHubMinimized, setIsDealHubMinimized] = useState(false);
  useEffect(() => {
    setIsDealHubMinimized(false);
  }, [activeChat?.id, dealRequirement.pending]);
  const isDealSelectionReadOnly = Boolean(
    !isLookupReadOnly &&
      activeChat &&
      activeChat.id !== "valentina" &&
      activeChat.queue !== "finalizados" &&
      dealRequirement.pending,
  );
  const isChatInteractionReadOnly = isLookupReadOnly || isDealSelectionReadOnly;
  const dealReadOnlyMessage = dealRequirement.currentRequired
    ? "Modo somente leitura: escolha a negociação atual para interagir com as mensagens."
    : "Modo somente leitura: vincule uma negociação para interagir com as mensagens.";
  const canCapture = canCaptureChat;
  const canTransfer = canTransferChat;
  const canFinish = canFinishChat;
  const canOverride = canOverrideChat;
  const ownerOperator = activeChat?.operatorId
    ? operators.find((o) => o.id === activeChat.operatorId)
    : null;

  const [isEditingHeaderName, setIsEditingHeaderName] = useState(false);
  const [headerNameDraft, setHeaderNameDraft] = useState("");
  const [savingHeaderName, setSavingHeaderName] = useState(false);
  const [copiedHeaderName, setCopiedHeaderName] = useState(false);
  const [headerPhonePopoverOpen, setHeaderPhonePopoverOpen] = useState(false);
  const [switchingHeaderPhoneId, setSwitchingHeaderPhoneId] = useState<string | null>(null);
  const headerNameInputRef = useRef<HTMLInputElement | null>(null);
  const copyHeaderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setIsEditingHeaderName(false);
    setCopiedHeaderName(false);
    setHeaderPhonePopoverOpen(false);
  }, [activeChat?.id]);

  const handleSwitchHeaderPhoneChat = async (phoneItem: ContactPhoneItem) => {
    const contactId = activeChat?.contactId;
    if (!contactId || !phoneItem.phone) return;
    const loadingKey = phoneItem.id || phoneItem.phone;
    setSwitchingHeaderPhoneId(loadingKey);
    try {
      const res = await fetch(`${BACKEND_URL}/api/contacts/${encodeURIComponent(contactId)}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          contactPhoneId: phoneItem.id || undefined,
          phone: phoneItem.phone,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Não foi possível abrir o atendimento deste número.");
      }
      setHeaderPhonePopoverOpen(false);
      if (data.conversationId) {
        await refreshConversations(data.conversationId);
        setActiveQueue(
          data.lookupReadOnly ||
            permissions?.chat?.restrictToOwnChats === true ||
            permissions?.chat?.canViewQueueAll === false
            ? "meus"
            : "todos",
        );
        setSelectedChatId(data.conversationId);
      }
    } catch (err: any) {
      toast.error(err?.message || "Erro ao alternar para o atendimento deste número.");
    } finally {
      setSwitchingHeaderPhoneId(null);
    }
  };

  useEffect(() => {
    return () => {
      if (copyHeaderTimerRef.current) clearTimeout(copyHeaderTimerRef.current);
    };
  }, []);

  const startHeaderNameEdit = () => {
    if (!canEditHeaderClientInfo || !activeChat || activeChat.id === "valentina") return;
    setHeaderNameDraft(activeChat.name || "");
    setIsEditingHeaderName(true);
    setTimeout(() => {
      headerNameInputRef.current?.focus();
      headerNameInputRef.current?.select();
    }, 10);
  };

  const handleSaveHeaderName = async () => {
    if (!activeChat || savingHeaderName) return;
    const trimmed = headerNameDraft.trim();
    if (!trimmed) {
      setIsEditingHeaderName(false);
      setHeaderNameDraft(activeChat.name || "");
      return;
    }
    if (trimmed === (activeChat.name || "").trim()) {
      setIsEditingHeaderName(false);
      return;
    }
    setSavingHeaderName(true);
    try {
      await updateClientInfo(activeChat.id, { name: trimmed });
      setIsEditingHeaderName(false);
      toast.success("Nome do contato atualizado.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível atualizar o nome do contato.");
    } finally {
      setSavingHeaderName(false);
    }
  };

  const handleCopyHeaderName = () => {
    const clean = (activeChat?.name || "").trim();
    if (!clean) return;
    navigator.clipboard
      ?.writeText(clean)
      .then(() => {
        setCopiedHeaderName(true);
        if (copyHeaderTimerRef.current) clearTimeout(copyHeaderTimerRef.current);
        copyHeaderTimerRef.current = setTimeout(() => setCopiedHeaderName(false), 1800);
        toast.success("Nome copiado!");
      })
      .catch(() => {
        toast.error("Não foi possível copiar o nome.");
      });
  };

  const [text, setText] = useState(
    () => initialTransientState?.text ?? readChatDraft(tenant, activeChat?.id),
  );
  const metaWindowCacheRef = useRef<Map<string, { open: boolean; expiresAt: string | null }>>(
    new Map(),
  );
  const [metaWindowState, setMetaWindowState] = useState<{
    chatId: string | null;
    window: { open: boolean; expiresAt: string | null } | null;
  }>({ chatId: null, window: null });
  const currentMetaChatIdRef = useRef<string | null>(null);
  const [metaTemplates, setMetaTemplates] = useState<ApprovedMetaTemplate[]>([]);
  const [metaTemplateCustomGroups, setMetaTemplateCustomGroups] = useState<string[]>([]);
  const [metaTemplatesStageFiltered, setMetaTemplatesStageFiltered] = useState(false);
  const [showMetaTemplateModal, setShowMetaTemplateModal] = useState(false);
  const [show24hInfoModal, setShow24hInfoModal] = useState(false);
  const [metaTemplatesLoading, setMetaTemplatesLoading] = useState(false);
  const [replyingTo, setReplyingTo] = useState<any>(initialTransientState?.replyingTo ?? null);
  const [reactingMsgId, setReactingMsgId] = useState<string | null>(null);

  const lastInboundClientMsgId = useMemo(() => {
    const msgs = activeChat?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && m.side === "in" && !m.isInternalNote && m.author !== "Sistema") {
        return m.id;
      }
    }
    return null;
  }, [activeChat?.messages]);

  const isAiChat = activeChat?.id === "valentina";
  const isSiteChat = Boolean(
    activeChat && (isSiteConversationId(activeChat.id) || activeChat.channel === "livechat"),
  );
  const isMetaWhatsappChat =
    !isAiChat && !isSiteChat && activeProvider === "meta" && activeChat?.channel === "whatsapp";
  const [openingWhatsappFromSite, setOpeningWhatsappFromSite] = useState(false);

  const handleOpenWhatsappFromSiteChat = async () => {
    if (!activeChat?.contactId || openingWhatsappFromSite) return;
    setOpeningWhatsappFromSite(true);
    try {
      const response = await fetch(
        `${BACKEND_URL}/api/contacts/${encodeURIComponent(activeChat.contactId)}/conversations`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            autoCapture: false,
            ...(dealContext.data?.currentDeal?.id ? { dealId: dealContext.data.currentDeal.id } : {}),
          }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "Não foi possível abrir a conversa de WhatsApp.");
      }
      if (result.conversationId) {
        await refreshConversations(result.conversationId);
        const targetQueue = result.readOnly
          ? result.queueState === "fila"
            ? "fila"
            : result.queueState === "automacao"
              ? "automacao"
              : "todos"
          : "meus";
        setActiveQueue(targetQueue);
        setSelectedChatId(result.conversationId);
      }
    } catch (error: any) {
      toast.error(error?.message || "Falha ao abrir atendimento no WhatsApp.");
    } finally {
      setOpeningWhatsappFromSite(false);
    }
  };

  const metaWindow =
    isMetaWhatsappChat && activeChat?.id
      ? metaWindowState.chatId === activeChat.id
        ? metaWindowState.window
        : (metaWindowCacheRef.current.get(activeChat.id) ?? null)
      : null;

  const [trainingStepId, setTrainingStepId] = useState<string | null>(null);
  const trainingStepIdRef = useRef<string | null>(null);
  trainingStepIdRef.current = trainingStepId;

  useEffect(() => {
    if (!isMetaWhatsappChat || !activeChat?.id) {
      setShowMetaTemplateModal(false);
      setMetaWindowState({ chatId: null, window: null });
      currentMetaChatIdRef.current = null;
      return;
    }
    const chatId = activeChat.id;
    // Apenas redefine o modal ao alternar para uma conversa diferente, preservando o cache da janela 24h
    if (currentMetaChatIdRef.current !== chatId) {
      currentMetaChatIdRef.current = chatId;
      if (!["chat.meta-search", "chat.meta-preview", "chat.meta-send"].includes(trainingStepIdRef.current || "")) {
        setShowMetaTemplateModal(false);
      }
      setMetaWindowState({
        chatId,
        window: metaWindowCacheRef.current.get(chatId) ?? null,
      });
    }
    let cancelled = false;
    const refresh = () =>
      fetch(
        `${BACKEND_URL}/api/whatsapp/meta-state?conversationId=${encodeURIComponent(chatId)}`,
        { credentials: "include", cache: "no-store" },
      )
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (!cancelled && data?.window) {
            metaWindowCacheRef.current.set(chatId, data.window);
            setMetaWindowState({ chatId, window: data.window });
          }
        })
        .catch(() => {});
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [isMetaWhatsappChat, activeChat?.id, lastInboundClientMsgId]);

  const ensureActiveDealBeforeOutbound = (): boolean => {
    if (!activeChat || activeChat.id === "valentina") return true;
    if (dealRequirement.pending) {
      toast.error(
        dealRequirement.currentRequired
          ? "Escolha a negociação atual deste atendimento antes de enviar mensagens ou templates."
          : "Vincule ou crie uma negociação no CRM antes de enviar mensagens ou templates.",
      );
      return false;
    }
    if (
      dealContext.data &&
      !dealContext.data.hasCurrentDeal &&
      !dealContext.data.gracePeriodActive
    ) {
      const hasEligibleDeal = dealContext.data.deals.some(
        (d) => (d.status === "open" || d.status === "paused") && d.isLinked !== false,
      );
      toast.error(
        hasEligibleDeal
          ? "Selecione a negociação deste atendimento antes de enviar mensagens ou templates."
          : "Vincule ou crie uma negociação no CRM antes de enviar mensagens ou templates.",
      );
      return false;
    }
    return true;
  };

  const loadMetaTemplates = async (overrideDealId?: string | null) => {
    if (!activeChat || !isMetaWhatsappChat) return;
    const chatId = activeChat.id;
    const activeDealId =
      overrideDealId !== undefined
        ? overrideDealId
        : (dealContext.data?.currentDeal?.id ?? dealContext.data?.graceDeal?.id ?? null);
    setMetaTemplatesLoading(true);
    try {
      const qs = new URLSearchParams({
        conversationId: chatId,
        templates: "1",
      });
      if (activeDealId) qs.set("dealId", activeDealId);
      const response = await fetch(`${BACKEND_URL}/api/whatsapp/meta-state?${qs.toString()}`, { credentials: "include" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Falha ao carregar templates da Meta");
      setMetaTemplates((data.templates || []).filter((item: { supported: boolean }) => item.supported));
      setMetaTemplateCustomGroups(Array.isArray(data.customGroups) ? data.customGroups : []);
      setMetaTemplatesStageFiltered(data.stageFilterActive === true);
      if (data.window) {
        metaWindowCacheRef.current.set(chatId, data.window);
      }
      setMetaWindowState({ chatId, window: data.window || null });
    } catch (error: any) {
      toast.error(error.message || "Falha ao consultar templates aprovados");
    } finally {
      setMetaTemplatesLoading(false);
    }
  };

  useEffect(() => {
    if (showMetaTemplateModal && isMetaWhatsappChat && activeChat?.id) {
      void loadMetaTemplates(dealContext.data?.currentDeal?.id ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealContext.data?.currentDeal?.id]);

  const handleSendMetaTemplate = async (template: ApprovedMetaTemplate, parameters: string[]) => {
    if (!ensureActiveDealBeforeOutbound()) return false;
    const sent = await sendMessage("", false, undefined, null, {
      name: template.name,
      language: template.language,
      parameters: parameters.map((value) => value.trim()),
    });
    return !!sent;
  };

  const [msgMode, setMsgMode] = useState<"client" | "internal" | "task">(initialTransientState?.msgMode ?? "client");
  const [showClosedWindowTaskComposer, setShowClosedWindowTaskComposer] = useState(false);
  const [showInlineAnnotationComposer, setShowInlineAnnotationComposer] = useState(false);
  useEffect(() => {
    setShowClosedWindowTaskComposer(false);
    setShowInlineAnnotationComposer(false);
  }, [activeChat?.id]);
  useEffect(() => {
    if (msgMode === "task" && (!canManageTags || activeChat?.id === "valentina")) {
      setMsgMode("client");
    }
  }, [msgMode, canManageTags, activeChat?.id]);
  const noteConversationRef = useRef(activeChat?.id);
  noteConversationRef.current = activeChat?.id;
  const openingNote = useRef(false);
  const openInternalNote = async () => {
    if (msgMode === "internal") return true;
    if (!activeChat || openingNote.current) return false;
    openingNote.current = true;
    try {
      const context = await dealContext.refresh();
      if (!context) throw new Error("Não foi possível carregar o contexto do atendimento.");
      const response = await fetch(`${BACKEND_URL}/api/chats/${encodeURIComponent(activeChat.id)}/events`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType: "note.form_opened", actionId: crypto.randomUUID(), expectedContextVersion: context.version }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível registrar a abertura da nota.");
      if (noteConversationRef.current !== activeChat.id) return false;
      draftContextVersion.current = context.version;
      setMsgMode("internal");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao abrir a nota.");
      return false;
    } finally { openingNote.current = false; }
  };
  useEffect(() => {
    const syncVersion = () => {
      draftContextVersion.current = dealContext.data?.version;
      void dealContext.refresh().then((ctx) => {
        if (ctx?.version !== undefined) {
          draftContextVersion.current = ctx.version;
        }
      });
    };
    window.addEventListener("conversation-deal-context-changed", syncVersion);
    return () => window.removeEventListener("conversation-deal-context-changed", syncVersion);
  }, [dealContext]);
  useEffect(() => {
    if (msgMode !== "internal") {
      draftContextVersion.current = undefined;
    } else if (dealContext.data?.version !== undefined) {
      draftContextVersion.current = dealContext.data.version;
    }
  }, [text, msgMode, dealContext.data?.version, dealContext.data?.hasCurrentDeal, dealContext.data?.gracePeriodActive]);
  useEffect(() => {
    if (
      noteScope === "general" &&
      (dealContext.data?.hasCurrentDeal || dealContext.data?.gracePeriodActive)
    ) {
      setNoteScope("current");
    }
  }, [noteScope, dealContext.data?.hasCurrentDeal, dealContext.data?.gracePeriodActive]);
  const [showValentinaModal, setShowValentinaModal] = useState(false);
  const [isCatalogOpen, setIsCatalogOpen] = useState(false);
  const [showFinishConfirmModal, setShowFinishConfirmModal] = useState(false);
  const [markingEvidenceMsg, setMarkingEvidenceMsg] = useState<{ id: string; text: string; author?: string; time?: string } | null>(null);

  const handleApplyValentinaText = async (newText: string, asInternalNote: boolean = false) => {
    if (asInternalNote) {
      if (!await openInternalNote()) return;
      setText(newText);
    } else {
      setMsgMode("client");
      setText(newText);
    }
    setIsCatalogOpen(false);
    setShowValentinaModal(false);
    setShowMetaTemplateModal(false);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 100);
  };

  const handleAttachCatalogFiles = (newFiles: File[]) => {
    setAttachments((prev) => appendUniqueFiles(prev, newFiles));
    setIsCatalogOpen(false);
    setMsgMode("client");
    setTimeout(() => {
      inputRef.current?.focus();
    }, 100);
  };
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [showTransferDropdown, setShowTransferDropdown] = useState(false);
  const [selectedTransferSectorId, setSelectedTransferSectorId] = useState<string | null>(null);
  const [highlightedTransferOpId, setHighlightedTransferOpId] = useState<string | null>(null);
  const [transferInitialMeta, setTransferInitialMeta] = useState<OperatorInitialMatchMeta | null>(null);
  const transferDropdownListRef = useRef<HTMLDivElement | null>(null);

  const closeTransferDropdown = useCallback(() => {
    setShowTransferDropdown(false);
    setSelectedTransferSectorId(null);
    setHighlightedTransferOpId(null);
    setTransferInitialMeta(null);
  }, []);

  const [showTransferModal, setShowTransferModal] = useState(false);
  const [pendingTransferIntent, setPendingTransferIntent] =
    useState<PendingChatTransferIntent | null>(null);
  const [transferDealSelection, setTransferDealSelection] = useState<{ dealId: string; expectedVersion: number } | undefined>();
  useEffect(() => { setTransferDealSelection(undefined); }, [showTransferModal, activeChat?.id]);

  const initiateChatTransfer = useCallback(
    async (params: {
      conversationId: string;
      contactName?: string | null;
      sectorName: string | null;
      targetOperatorId: string;
      targetLabel: string;
      dealSelection?: { dealId: string; expectedVersion: number };
    }): Promise<boolean> => {
      if (!params.targetOperatorId) {
        toast.error("Selecione um operador responsável para transferir o atendimento.");
        return false;
      }
      let resolvedContext =
        activeChat?.id === params.conversationId ? dealContext.data : undefined;
      if (!resolvedContext && tenant && currentOperatorId) {
        resolvedContext =
          cachedDealContext(tenant, currentOperatorId, params.conversationId) ||
          (await fetchDealContext(tenant, currentOperatorId, params.conversationId).catch(
            () => undefined,
          ));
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
        isManualTransferReasonRequired(tenant) && params.targetOperatorId !== currentOperatorId;

      if ((currentDeal && dealPerms.hasAnyAction) || shouldPromptTransferReason) {
        setPendingTransferIntent({
          conversationId: params.conversationId,
          contactName: params.contactName ?? activeChat?.name ?? null,
          sectorName: params.sectorName,
          targetOperatorId: params.targetOperatorId,
          targetLabel: params.targetLabel,
          dealSelection: params.dealSelection,
          currentDeal: currentDeal && dealPerms.hasAnyAction ? currentDeal : null,
        });
        return true;
      }

      return transferChat(
        params.conversationId,
        params.sectorName,
        params.targetOperatorId,
        params.dealSelection,
      );
    },
    [
      activeChat?.id,
      activeChat?.name,
      dealContext.data,
      tenant,
      currentOperatorId,
      canViewCrm,
      canCloseDeals,
      canEditDeals,
      canMoveStages,
      permissions?.crm?.canSendToHiddenStagesOrPipelines,
      transferChat,
    ],
  );
  const [transferModalSearch, setTransferModalSearch] = useState("");
  const [transferModalSubmitting, setTransferModalSubmitting] = useState(false);
  const [highlightedModalOpId, setHighlightedModalOpId] = useState<string | null>(null);
  const [modalInitialMeta, setModalInitialMeta] = useState<OperatorInitialMatchMeta | null>(null);
  const transferModalListRef = useRef<HTMLDivElement | null>(null);

  const scrollOpRowIntoContainer = useCallback((container: HTMLElement | null, opId: string) => {
    if (!container || !opId) return;
    requestAnimationFrame(() => {
      const rows = container.querySelectorAll<HTMLElement>("[data-transfer-op-id]");
      for (const row of Array.from(rows)) {
        if (row.getAttribute("data-transfer-op-id") === opId) {
          row.scrollIntoView({ block: "nearest", behavior: "smooth" });
          break;
        }
      }
    });
  }, []);

  const sortedTransferSectors = useMemo(() => sortAlphabeticallyByName(sectors), [sectors]);

  const sortedTransferDirectOps = useMemo(
    () => sortAlphabeticallyByName(operators.filter((op) => op.id !== currentOperatorId)),
    [operators, currentOperatorId],
  );

  const sortedTransferDropdownOps = useMemo(() => {
    if (!selectedTransferSectorId) return [];
    if (selectedTransferSectorId === "__direct__") return sortedTransferDirectOps;
    const sec = sectors.find((s) => s.id === selectedTransferSectorId);
    if (!sec) return [];
    return sortAlphabeticallyByName(operators.filter((op) => sec.operatorIds.includes(op.id)));
  }, [selectedTransferSectorId, sortedTransferDirectOps, sectors, operators]);

  const transferDropdownInitials = useMemo(
    () => getAvailableInitials(sortedTransferDropdownOps),
    [sortedTransferDropdownOps],
  );

  const handleCycleTransferDropdownInitial = useCallback(
    (letter: string) => {
      if (!selectedTransferSectorId) {
        const match = cycleItemByInitial({
          items: sortedTransferDirectOps,
          letter,
          currentActiveId: null,
        });
        if (match) {
          setSelectedTransferSectorId("__direct__");
          setHighlightedTransferOpId(match.id);
          setTransferInitialMeta({
            letter: match.letter,
            position: match.matchPosition,
            total: match.matchCount,
          });
          setTimeout(() => scrollOpRowIntoContainer(transferDropdownListRef.current, match.id), 16);
        }
        return;
      }

      const match = cycleItemByInitial({
        items: sortedTransferDropdownOps,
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
        scrollOpRowIntoContainer(transferDropdownListRef.current, match.id);
      }
    },
    [
      selectedTransferSectorId,
      sortedTransferDirectOps,
      sortedTransferDropdownOps,
      highlightedTransferOpId,
      scrollOpRowIntoContainer,
    ],
  );

  useEffect(() => {
    if (!showTransferDropdown || !activeChat) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        closeTransferDropdown();
        return;
      }

      if (e.key === "Backspace" && selectedTransferSectorId !== null) {
        e.preventDefault();
        setSelectedTransferSectorId(null);
        setHighlightedTransferOpId(null);
        setTransferInitialMeta(null);
        return;
      }

      if (
        selectedTransferSectorId !== null &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        e.preventDefault();
        const next = stepActiveItem({
          items: sortedTransferDropdownOps,
          direction: e.key === "ArrowDown" ? 1 : -1,
          currentActiveId: highlightedTransferOpId,
        });
        if (next) {
          setHighlightedTransferOpId(next.id);
          setTransferInitialMeta(null);
          scrollOpRowIntoContainer(transferDropdownListRef.current, next.id);
        }
        return;
      }

      if (
        selectedTransferSectorId !== null &&
        e.key === "Enter" &&
        highlightedTransferOpId
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.getAttribute("data-transfer-nav-action") === "true") {
          return;
        }
        const targetOp = sortedTransferDropdownOps.find(
          (op) => op.id === highlightedTransferOpId,
        );
        if (targetOp) {
          e.preventDefault();
          const directTransfer = selectedTransferSectorId === "__direct__";
          const selectedSector = sectors.find((s) => s.id === selectedTransferSectorId);
          closeTransferDropdown();
          void initiateChatTransfer({
            conversationId: activeChat.id,
            sectorName: directTransfer ? null : selectedSector?.name || "Sem Nome",
            targetOperatorId: targetOp.id,
            targetLabel: targetOp.name,
          });
        }
        return;
      }

      const initialKey = extractInitialKeyFromKeyboardEvent(e);
      if (initialKey) {
        e.preventDefault();
        handleCycleTransferDropdownInitial(initialKey);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    showTransferDropdown,
    activeChat,
    selectedTransferSectorId,
    sortedTransferDropdownOps,
    highlightedTransferOpId,
    sectors,
    initiateChatTransfer,
    closeTransferDropdown,
    scrollOpRowIntoContainer,
    handleCycleTransferDropdownInitial,
  ]);

  const [selectedModalSectorId, setSelectedModalSectorId] = useState<string | null>(null);

  const selectedModalSector = useMemo(
    () => (selectedModalSectorId ? sectors.find((s) => s.id === selectedModalSectorId) || null : null),
    [sectors, selectedModalSectorId],
  );

  const sortedModalOperators = useMemo(() => {
    const term = transferModalSearch.trim().toLowerCase();
    const baseOps = selectedModalSector
      ? sortedTransferDirectOps.filter((op) => selectedModalSector.operatorIds.includes(op.id))
      : sortedTransferDirectOps;
    return baseOps.filter((op) => !term || op.name.toLowerCase().includes(term));
  }, [sortedTransferDirectOps, selectedModalSector, transferModalSearch]);

  const modalInitials = useMemo(
    () => getAvailableInitials(sortedModalOperators),
    [sortedModalOperators],
  );

  const handleCycleModalInitial = useCallback(
    (letter: string) => {
      const match = cycleItemByInitial({
        items: sortedModalOperators,
        letter,
        currentActiveId: highlightedModalOpId,
      });
      if (match) {
        setHighlightedModalOpId(match.id);
        setModalInitialMeta({
          letter: match.letter,
          position: match.matchPosition,
          total: match.matchCount,
        });
        scrollOpRowIntoContainer(transferModalListRef.current, match.id);
      }
    },
    [sortedModalOperators, highlightedModalOpId, scrollOpRowIntoContainer],
  );

  const executeModalOperatorTransfer = useCallback(
    async (op: { id: string; name: string }) => {
      if (transferModalSubmitting || !activeChat) return;
      setTransferModalSubmitting(true);
      try {
        const ok = await initiateChatTransfer({
          conversationId: activeChat.id,
          sectorName: selectedModalSector?.name ?? null,
          targetOperatorId: op.id,
          targetLabel: op.name,
          dealSelection: transferDealSelection,
        });
        if (ok) {
          setShowTransferModal(false);
          setTransferModalSearch("");
          setSelectedModalSectorId(null);
          setHighlightedModalOpId(null);
          setModalInitialMeta(null);
        }
      } finally {
        setTransferModalSubmitting(false);
      }
    },
    [
      transferModalSubmitting,
      activeChat,
      initiateChatTransfer,
      selectedModalSector,
      transferDealSelection,
    ],
  );
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [attachments, setAttachments] = useState<File[]>(initialTransientState?.attachments ?? []);
  const [attachmentPreviewUrls, setAttachmentPreviewUrls] = useState<string[]>([]);

  useEffect(() => {
    const urls = attachments.map((file) =>
      file.type.startsWith("image/") ? URL.createObjectURL(file) : ""
    );
    setAttachmentPreviewUrls(urls);
    return () => {
      for (const u of urls) {
        if (u) URL.revokeObjectURL(u);
      }
    };
  }, [attachments]);
  type OutgoingQueueItem = BrowserIntent;
  const [localPending, setLocalPending] = useState<BrowserIntent[]>([]);
  useEffect(() => {
    let active = true;
    void readBrowserIntents(tenant, currentOperatorId || "")
      .then((rows) => {
        if (active) setLocalPending(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tenant, currentOperatorId, activeChat?.id]);
  const sendQueueRef = useRef<OutgoingQueueItem[]>([]);
  const isQueueProcessingRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [msgSearch, setMsgSearch] = useState(initialTransientState?.msgSearch ?? "");
  const [showMsgSearch, setShowMsgSearch] = useState(initialTransientState?.showMsgSearch ?? false);
  const [showSystemInfo, setShowSystemInfo] = useState(initialTransientState?.showSystemInfo ?? false);
  const [searchMatchIndex, setSearchMatchIndex] = useState<number>(0);

  const prevTransientChatIdRef = useRef<string | undefined>(activeChat?.id);
  const prevTransientTenantRef = useRef<string | null | undefined>(tenant);
  const syncedDraftKeyRef = useRef<string | null>(
    tenant && activeChat?.id ? `${tenant}:${activeChat.id}` : null,
  );
  useEffect(() => {
    if (prevTransientChatIdRef.current !== activeChat?.id || prevTransientTenantRef.current !== tenant) {
      prevTransientChatIdRef.current = activeChat?.id;
      prevTransientTenantRef.current = tenant;
      syncedDraftKeyRef.current = null;
      const cached = activeChat?.id ? transientChatPanelCache.get(activeChat.id) : undefined;
      const persistedDraft = readChatDraft(tenant, activeChat?.id);
      setText(cached?.text !== undefined && cached.text.length > 0 ? cached.text : persistedDraft);
      setReplyingTo(cached?.replyingTo ?? null);
      setAttachments(cached?.attachments ?? []);
      setMsgMode(cached?.msgMode ?? "client");
      setNoteScope(cached?.noteScope ?? "current");
      setMsgSearch(cached?.msgSearch ?? "");
      setShowMsgSearch(cached?.showMsgSearch ?? false);
      setShowSystemInfo(cached?.showSystemInfo ?? false);
      draftContextVersion.current = undefined;
      setShowValentinaModal(false);
      setIsCatalogOpen(false);
    }
  }, [activeChat?.id, tenant]);

  // Persiste o rascunho de texto por conversa (isolado por tenant) para sobreviver a recarregamentos pós-deploy
  useEffect(() => {
    const chatId = activeChat?.id;
    const draftKey = tenant && chatId ? `${tenant}:${chatId}` : null;
    if (!draftKey) return;
    if (syncedDraftKeyRef.current !== draftKey) {
      syncedDraftKeyRef.current = draftKey;
      return;
    }
    if (!text) {
      clearChatDraft(tenant, chatId);
      return;
    }
    const timer = setTimeout(() => {
      writeChatDraft(tenant, chatId, text);
    }, 200);
    return () => {
      clearTimeout(timer);
      if (syncedDraftKeyRef.current === draftKey) {
        writeChatDraft(tenant, chatId, text);
      }
    };
  }, [tenant, activeChat?.id, text]);

  useEffect(() => {
    if (!activeChat?.id) return;
    transientChatPanelCache.set(activeChat.id, {
      text,
      replyingTo,
      attachments,
      msgMode,
      noteScope,
      msgSearch,
      showMsgSearch,
      showSystemInfo,
    });
  }, [activeChat?.id, text, replyingTo, attachments, msgMode, noteScope, msgSearch, showMsgSearch, showSystemInfo]);
  const [showValWarnings, setShowValWarnings] = useState(true);
  const [showValResponses, setShowValResponses] = useState(true);
  const [currentBrtDateStr, setCurrentBrtDateStr] = useState<string>(() => getBrtTodayDateStr());
  const [showOlderValentinaDays, setShowOlderValentinaDays] = useState(false);
  const [showValOlderPrompt, setShowValOlderPrompt] = useState(false);
  const [loadingOlderValentina, setLoadingOlderValentina] = useState(false);
  const [history, setHistory] = useState<{ chatId: string; messages: Message[]; nextCursor: string | null } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Sempre que o dia virar (meia-noite BRT), oculta automaticamente o chat do dia anterior e reinicia a visão do dia
  useEffect(() => {
    const handleDayChanged = (e: Event) => {
      const custom = e as CustomEvent<{ date?: string }>;
      setCurrentBrtDateStr(custom.detail?.date || getBrtTodayDateStr());
      setShowOlderValentinaDays(false);
      setShowValOlderPrompt(false);
    };
    const syncDate = () => {
      const today = getBrtTodayDateStr();
      setCurrentBrtDateStr((prev) => {
        if (prev !== today) {
          setShowOlderValentinaDays(false);
          setShowValOlderPrompt(false);
        }
        return today;
      });
    };
    window.addEventListener("valentina:day-changed", handleDayChanged);
    window.addEventListener("focus", syncDate);
    return () => {
      window.removeEventListener("valentina:day-changed", handleDayChanged);
      window.removeEventListener("focus", syncDate);
    };
  }, []);

  useEffect(() => {
    setShowValOlderPrompt(false);
    setShowOlderValentinaDays(false);
    setCurrentBrtDateStr(getBrtTodayDateStr());
  }, [activeChat?.id]);

  useEffect(() => {
    if (!activeChat || activeChat.id === "valentina") {
      setHistory(null);
      return;
    }
    const chatId = activeChat.id;
    const controller = new AbortController();
    setHistory(null);
    const loadHistory = () => {
      setLoadingHistory(true);
      fetch(`${BACKEND_URL}/api/chats/${encodeURIComponent(chatId)}/messages?limit=100`, {
        credentials: "include",
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Não foi possível carregar o histórico.");
          return response.json();
        })
        .then((data) => {
          if (controller.signal.aborted) return;
          if (Array.isArray(data?.messages) && data.messages.length > 0) {
            syncConversationMessages(chatId, data.messages as Message[]);
          }
          setHistory((current) => {
            if (current?.chatId !== chatId) return { chatId, messages: data.messages, nextCursor: data.nextCursor };
            const byId = new Map(current.messages.map((message) => [message.id, message]));
            for (const message of data.messages as Message[]) byId.set(message.id, message);
            const messages = Array.from(byId.values()).sort((a, b) =>
              (a.sentAtISO || "").localeCompare(b.sentAtISO || "") || a.id.localeCompare(b.id));
            return { chatId, messages, nextCursor: current.nextCursor || data.nextCursor };
          });
        })
        .catch((error) => { if (error.name !== "AbortError") toast.error(error.message); })
        .finally(() => { if (!controller.signal.aborted) setLoadingHistory(false); });
    };
    loadHistory();
    window.addEventListener("chat:reconnected", loadHistory);
    return () => {
      window.removeEventListener("chat:reconnected", loadHistory);
      controller.abort();
    };
  }, [activeChat?.id]);

  const allMessages = useMemo(() => {
    if (!activeChat) return [];
    if (history?.chatId !== activeChat.id) return activeChat.messages;
    const map = new Map<string, Message>();
    for (const message of unifiedHistory.messages) map.set(message.id, message);
    for (const message of history.messages) {
      map.set(message.id, { ...map.get(message.id), ...message, conversationId: activeChat.id });
    }
    for (const message of activeChat.messages) {
      const prev = map.get(message.id);
      map.set(message.id, { ...prev, ...message, sentAtISO: prev?.sentAtISO || message.sentAtISO, time: prev?.time || message.time, date: prev?.date || message.date, conversationId: activeChat.id, reactions: message.reactions ?? prev?.reactions });
    }
    return Array.from(map.values()).sort((a, b) => {
      if (!a.sentAtISO) return 1;
      if (!b.sentAtISO) return -1;
      return a.sentAtISO.localeCompare(b.sentAtISO) || a.id.localeCompare(b.id);
    });
  }, [activeChat?.id, activeChat?.messages, history, unifiedHistory.messages]);

  // Mapa O(1) de mensagens para busca instantânea de citações (elimina busca quadrática O(N²))
  const messageMap = useMemo(() => {
    const map = new Map<string, Message>();
    for (const msg of allMessages) {
      map.set(msg.id, msg);
      if (msg.externalId) map.set(msg.externalId, msg);
    }
    return map;
  }, [allMessages]);

  useEffect(() => {
    if (!isMetaWhatsappChat || !activeChat?.id || metaTemplates.length > 0 || metaTemplatesLoading) {
      return;
    }
    const hasExperimentFailure = allMessages.some((msg) => {
      const ov = messageStatusOverrides[msg.id];
      const st = ov?.status || msg.status;
      const err = ov?.error ?? msg.errorMessage;
      return st === "failed" && isMetaExperimentError(err);
    });
    if (hasExperimentFailure) {
      void loadMetaTemplates(dealContext.data?.currentDeal?.id ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isMetaWhatsappChat,
    activeChat?.id,
    allMessages,
    messageStatusOverrides,
    metaTemplates.length,
    metaTemplatesLoading,
  ]);

  const handleBubbleClick = useCallback((e: React.MouseEvent, id: string) => {
    if ((e.target as HTMLElement).closest("a, button")) return;
    setExpandedMsgId((prev) => (prev === id ? null : id));
  }, []);

  const handleMessageContextMenu = useCallback((e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMessageContextMenu({ messageId: id, x: e.clientX, y: e.clientY });
  }, []);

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

  const handleScrollToQuoted = useCallback((e: React.MouseEvent, targetId: string) => {
    e.stopPropagation();
    const el = document.getElementById(`msg-dom-${targetId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("ring-2", "ring-primary", "transition-all");
      setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 1500);
    }
  }, []);

  const handleToggleReactionCallback = useCallback(
    (chatId: string, msgId: string, emoji: string) => {
      toggleReaction(chatId, msgId, emoji);
    },
    [toggleReaction]
  );

  const handleOpenWarningChat = useCallback(
    (clientId: string, clientName?: string) => {
      const cleanId = clientId?.trim() || "";
      const cleanName = clientName?.trim() || "";
      if (!cleanId && !cleanName) return;

      const target =
        (cleanId ? conversations.find((c) => c.id === cleanId) : undefined) ||
        (cleanName
          ? conversations.find(
              (c) =>
                c.id !== "valentina" &&
                c.name.trim().toLocaleLowerCase("pt-BR") === cleanName.toLocaleLowerCase("pt-BR"),
            )
          : undefined);
      const resolvedId = target?.id || cleanId;
      if (!resolvedId) return;

      if (target && target.queue && target.queue !== activeQueue && activeQueue !== "todos") {
        setActiveQueue(target.queue);
      }
      setSelectedChatId(resolvedId);
      markAsRead(resolvedId);
      if (!embedded) setActiveView("chat");
      if (!target) {
        refreshConversations(resolvedId).then(() => {
          setSelectedChatId(resolvedId);
        });
      }
    },
    [
      embedded,
      conversations,
      activeQueue,
      setActiveQueue,
      setSelectedChatId,
      markAsRead,
      setActiveView,
      refreshConversations,
    ]
  );

  const handleSendWelcomeSuggestion = useCallback(
    (text: string) => {
      sendMessage(text);
    },
    [sendMessage]
  );

  const handleApplyUnsupportedReply = useCallback((replyText: string) => {
    setIsCatalogOpen(false);
    setShowMetaTemplateModal(false);
    setShowValentinaModal(false);
    setMsgMode("client");
    setText(replyText);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, []);

  // ── Presença em tempo real ────────────────────────────────────────────────
  // Só o responsável pela conversa capturada gera efeitos visíveis ao cliente.
  // O backend valida de novo (tenant da sessão + responsável) e decide se chama a Meta.
  const canEmitPresence =
    !!activeChat &&
    activeChat.id !== "valentina" &&
    activeChat.channel === "whatsapp" &&
    activeChat.queue === "meus" &&
    isOwner;

  const lastInboundId = useMemo(() => {
    for (let i = allMessages.length - 1; i >= 0; i--) {
      const message = allMessages[i];
      if (message.side === "in" && !message.isWarning && !message.isInternalNote) return message.id;
    }
    return null;
  }, [allMessages]);

  const postPresence = useCallback((conversationId: string, action: "read" | "typing") => {
    fetch(`${BACKEND_URL}/api/whatsapp/presence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ conversationId, action }),
    }).catch(() => {});
  }, []);

  // "Lido": cliente vê ✓✓ azul assim que o responsável realmente visualiza a mensagem
  // (conversa aberta + aba do navegador visível). Só existe confirmação real na Meta Cloud API.
  const readSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeProvider !== "meta" || !canEmitPresence || !activeChat || !lastInboundId) return;
    const conversationId = activeChat.id;
    const key = `${conversationId}:${lastInboundId}`;
    if (readSentRef.current === key) return;

    const trySend = () => {
      if (document.visibilityState !== "visible" || readSentRef.current === key) return;
      readSentRef.current = key;
      postPresence(conversationId, "read");
    };
    trySend();
    if (readSentRef.current === key) return;

    document.addEventListener("visibilitychange", trySend);
    return () => document.removeEventListener("visibilitychange", trySend);
  }, [activeProvider, canEmitPresence, activeChat?.id, lastInboundId, postPresence]);

  // "Digitando": no máximo 1 sinal a cada 4s; o servidor renova o indicador da Meta a cada ~20s
  // (a Meta o encerra sozinha em 25s ou quando a mensagem é enviada).
  const lastTypingPingRef = useRef(0);
  useEffect(() => {
    lastTypingPingRef.current = 0;
  }, [activeChat?.id]);

  const isLoadingOlderRef = useRef(false);

  const loadOlderMessages = async () => {
    if (!history?.nextCursor || loadingHistory) return;
    const { chatId, nextCursor } = history;
    isLoadingOlderRef.current = true;
    setLoadingHistory(true);
    try {
      const response = await fetch(`${BACKEND_URL}/api/chats/${encodeURIComponent(chatId)}/messages?limit=100&before=${encodeURIComponent(nextCursor)}`, { credentials: "include" });
      if (!response.ok) throw new Error("Não foi possível carregar mensagens anteriores.");
      const data = await response.json();
      setHistory((current) => current?.chatId === chatId
        ? { chatId, messages: [...data.messages, ...current.messages], nextCursor: data.nextCursor }
        : current);
    } catch (error: any) {
      toast.error(error.message);
    } finally {
      setLoadingHistory(false);
      requestAnimationFrame(() => {
        isLoadingOlderRef.current = false;
      });
    }
  };

  const hasOlderValentinaMessages = useMemo(() => {
    if (activeChat?.id !== "valentina") return false;
    return allMessages.some((m) => {
      if (m.id === "val_welcome") return false;
      if (m.isWarning && !showValWarnings) return false;
      if (!m.isWarning && !showValResponses) return false;
      return isValentinaMessageArchived(m, currentBrtDateStr, valentinaResetAt);
    });
  }, [activeChat?.id, allMessages, currentBrtDateStr, valentinaResetAt, showValWarnings, showValResponses]);

  const handleLoadOlderValentina = useCallback(async () => {
    if (loadingOlderValentina) return;
    isLoadingOlderRef.current = true;
    setLoadingOlderValentina(true);
    try {
      await reloadValentinaHistory(250);
      setShowOlderValentinaDays(true);
      setShowValOlderPrompt(false);
    } finally {
      setLoadingOlderValentina(false);
      requestAnimationFrame(() => {
        const el = messagesContainerRef.current;
        if (el) {
          el.scrollTop = 0;
        }
        isLoadingOlderRef.current = false;
      });
    }
  }, [loadingOlderValentina, reloadValentinaHistory]);

  const matches = useMemo(() => {
    if (!msgSearch.trim() || !activeChat) return [];
    return allMessages.filter((m) => {
      // Se for a Valentina, respeita os filtros ativos de aviso/conversa
      if (activeChat.id === "valentina") {
        if (m.isWarning) {
          if (!showValWarnings) return false;
        } else {
          if (!showValResponses) return false;
        }
      } else if (!showSystemInfo) {
        if (m.author === "Sistema" || m.senderType === "system") return false;
      }
      return m.text.toLowerCase().includes(msgSearch.toLowerCase());
    });
  }, [msgSearch, activeChat, allMessages, showValWarnings, showValResponses, showSystemInfo]);

  useEffect(() => {
    setSearchMatchIndex(0);
  }, [msgSearch, activeChat?.id]);

  useEffect(() => {
    if (matches.length > 0 && matches[searchMatchIndex]) {
      const activeMatchId = matches[searchMatchIndex].id;
      const element = document.getElementById(`msg-dom-${activeMatchId}`);
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [searchMatchIndex, matches]);

  const [expandedMsgId, setExpandedMsgId] = useState<string | null>(null);
  const [messageContextMenu, setMessageContextMenu] = useState<MessageContextMenuState | null>(null);
  const [activeMedia, setActiveMedia] = useState<{ type: "image" | "video"; url: string } | null>(
    null,
  );

  useEffect(() => {
    setMessageContextMenu(null);
  }, [activeChat?.id]);

  const contextMenuMessage = messageContextMenu
    ? (messageMap.get(messageContextMenu.messageId) ?? null)
    : null;
  const contextMenuDownloadMedia = useMemo(
    () => extractDownloadableMediaFromMessage(contextMenuMessage?.text, BACKEND_URL),
    [contextMenuMessage?.text],
  );
  useTrainingSurface("chat", (step) => {
    if (!activeChat) return false;
    const id = step.id;
    setTrainingStepId(id);
    setShowValOlderPrompt(id === "chat.assistant-history");
    setChoosingWhatsappNumber(["chat.sender", "chat.sender-history"].includes(id));
    setShowMsgSearch(id === "chat.search-thread");
    setShowSystemInfo(["chat.system-toggle", "chat.system-details"].includes(id));
    setShowTransferModal(id === "chat.transfer");
    setShowFinishConfirmModal(id === "chat.finish");
    setShowEmojiPicker(id === "chat.emoji");
    setShowQuickMenu(id.startsWith("chat.quick-"));
    setShowValentinaModal(id.startsWith("chat.inline-"));
    setIsCatalogOpen(["chat.catalog", "chat.catalog-attach"].includes(id));
    const isMetaStep = ["chat.meta-search", "chat.meta-preview", "chat.meta-send"].includes(id);
    setShowMetaTemplateModal(isMetaStep);
    if (isMetaStep && !metaTemplates.length && !metaTemplatesLoading) void loadMetaTemplates();
    setShow24hInfoModal(id === "chat.meta-help");
    if (id === "chat.inline-grammar") setText("ola posso confirmar os detalhes do equipamento");
    setMsgMode(id === "chat.internal-note" ? "internal" : "client");
    setMarkingEvidenceMsg(id === "chat.message-evidence" ? activeChat.messages.find((m) => !m.isInternalNote) || null : null);
    setExpandedMsgId(id === "chat.system-details" ? activeChat.messages.find((m) => m.isInternalNote)?.id || null : null);
    return true;
  });

  const handleMediaClick = useCallback((type: "image" | "video", url: string) => {
    setActiveMedia({ type, url });
  }, []);

  const handleSaveSticker = useCallback((messageId: string, url: string) => {
    try {
      const saved = localStorage.getItem("saved_stickers");
      let list = saved ? JSON.parse(saved) : [];
      if (!Array.isArray(list)) list = [];
      
      const exists = list.some((item: any) => item.id === messageId || item.url === url);
      if (exists) {
        toast.info("Figurinha já está salva!");
        return;
      }
      
      list.push({ id: messageId, url });
      localStorage.setItem("saved_stickers", JSON.stringify(list));
      toast.success("Figurinha salva!");
    } catch (err) {
      console.error("Erro ao salvar figurinha:", err);
      toast.error("Erro ao salvar figurinha");
    }
  }, []);

  const handleSendSticker = useCallback(async (stickerUrl: string) => {
    try {
      setShowEmojiPicker(false);
      const response = await fetch(stickerUrl);
      const blob = await response.blob();
      const file = new File([blob], `sticker-${Date.now()}.webp`, { type: "image/webp" });
      await sendMessage("", false, [file]);
    } catch (err: any) {
      console.error("Erro ao enviar figurinha:", err);
      toast.error("Erro ao enviar figurinha: " + (err.message || "Erro desconhecido"));
    }
  }, [sendMessage]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveMedia(null);
      }
    };
    if (activeMedia) {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeMedia]);

  // ── Call (WebRTC) state ────────────────────────────────────────────────────
  type CallModalStatus = "idle" | "waiting" | "active" | "transcribing" | "done" | "error";
  const [callStatus, setCallStatus] = React.useState<CallModalStatus>("idle");
  const [callDuration, setCallDuration] = React.useState(0);
  const [callRoomId, setCallRoomId] = React.useState<string | null>(null);
  const callPcRef = React.useRef<RTCPeerConnection | null>(null);
  const callStreamRef = React.useRef<MediaStream | null>(null);
  const callTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const callPollRef = React.useRef<ReturnType<typeof setInterval> | null>(null); // polling interval
  const callLastTsRef = React.useRef<number>(0); // último timestamp de sinal recebido
  const callRecorderRef = React.useRef<MediaRecorder | null>(null);
  const callChunksRef = React.useRef<Blob[]>([]);
  const remoteAudioRef = React.useRef<HTMLAudioElement | null>(null);

  const ICE_SERVERS: RTCIceServer[] = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    {
      urls: `turn:${import.meta.env.VITE_METERED_DOMAIN ?? "tecfagchat.metered.live"}:80`,
      username: "openrelayproject",
      credential: import.meta.env.VITE_METERED_SECRET ?? "",
    },
    {
      urls: `turns:${import.meta.env.VITE_METERED_DOMAIN ?? "tecfagchat.metered.live"}:443`,
      username: "openrelayproject",
      credential: import.meta.env.VITE_METERED_SECRET ?? "",
    },
  ];

  const fmtCallDuration = (s: number) => {
    const m = Math.floor(s / 60).toString().padStart(2, "0");
    const sec = (s % 60).toString().padStart(2, "0");
    return `${m}:${sec}`;
  };

  const cleanupCall = useCallback(() => {
    if (callTimerRef.current) clearInterval(callTimerRef.current);
    if (callPollRef.current) clearInterval(callPollRef.current);
    callStreamRef.current?.getTracks().forEach((t) => t.stop());
    callPcRef.current?.close();
    callPcRef.current = null;
    callPollRef.current = null;
    callStreamRef.current = null;
    callLastTsRef.current = 0;
  }, []);

  const handleStartCall = useCallback(async () => {
    if (!activeChat) return;
    setCallStatus("waiting");
    setCallDuration(0);
    callChunksRef.current = [];
    callLastTsRef.current = Date.now();

    const operatorName = operatorProfile?.name || operators.find((op) => op.id === currentOperatorId)?.name || "Agente";

    // ── 1. Criar sala via API (CRÍTICO — aborta se falhar) ─────────────────
    let roomId: string;
    let callLink: string;
    try {
      const res = await fetch(`${BACKEND_URL}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tenant, conversationId: activeChat.id, operatorId: currentOperatorId, operatorName }),
      });
      if (!res.ok) throw new Error(`API retornou ${res.status}`);
      const data = await res.json();
      roomId = data.roomId;
      callLink = data.callLink;
      setCallRoomId(roomId);
    } catch (err) {
      console.error("[Call] Falha ao criar sala:", err);
      setCallStatus("error");
      return;
    }

    // ── 2. Solicitar microfone (CRÍTICO — aborta se negado) ────────────────
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      callStreamRef.current = stream;
    } catch (err) {
      console.warn("[Call] Microfone negado:", err);
      // Encerrar sala no servidor
      fetch(`${BACKEND_URL}/api/calls?action=end`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId }),
      }).catch(() => {});
      setCallStatus("error");
      return;
    }

    // ── 3. Enviar link pelo WhatsApp (não crítico) ─────────────────────────
    fetch(`${BACKEND_URL}/api/baileys/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenantId: tenant,
        phone: activeChat.phone,
        conversationId: activeChat.id,
        senderName: operatorName,
        text: `${operatorName} está te ligando!\n\nToque no link para atender pelo navegador:\n${callLink}\n\nLink expira em 10 minutos.`,
      }),
    }).catch((e) => console.warn("[Call] WhatsApp send falhou:", e));

    // ── 4. Nota interna no chat (não crítico) ──────────────────────────────
    sendMessage(
      `*Ligação iniciada por ${operatorName}*\n\nLink enviado para ${activeChat.name}:\n${callLink}`,
      true
    ).catch((e) => console.warn("[Call] Nota interna falhou:", e));

    // ── 5. Criar RTCPeerConnection ─────────────────────────────────────────
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    callPcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));

    pc.ontrack = (e) => {
      if (remoteAudioRef.current) remoteAudioRef.current.srcObject = e.streams[0];
      try {
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        ctx.createMediaStreamSource(stream).connect(dest);
        ctx.createMediaStreamSource(e.streams[0]).connect(dest);
        const recorder = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus" });
        callRecorderRef.current = recorder;
        recorder.ondataavailable = (ev) => { if (ev.data.size > 0) callChunksRef.current.push(ev.data); };
        recorder.start(1000);
      } catch {}
    };

    // ICE candidates → polling API
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      fetch(`${BACKEND_URL}/api/calls?action=signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId, role: "agent", type: "webrtc:ice", data: e.candidate }),
      }).catch(() => {});
    };

    // ── 6. Polling — verifica sinais do cliente a cada 600ms ───────────────
    callPollRef.current = setInterval(async () => {
      try {
        const r = await fetch(
          `${BACKEND_URL}/api/calls?action=signal&roomId=${roomId}&after=${callLastTsRef.current}&role=agent`
        );
        if (!r.ok) return;
        const { signals, status } = await r.json();

        if (status === "ended") { handleEndCall(roomId, true); return; }

        for (const sig of signals as Array<{ type: string; data: any; timestamp: number }>) {
          callLastTsRef.current = Math.max(callLastTsRef.current, sig.timestamp);

          if (sig.type === "client:joined") {
            setCallStatus("active");
            callTimerRef.current = setInterval(() => setCallDuration((d) => d + 1), 1000);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            await fetch(`${BACKEND_URL}/api/calls?action=signal`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ roomId, role: "agent", type: "webrtc:offer", data: offer }),
            });
          }

          if (sig.type === "webrtc:answer") {
            await pc.setRemoteDescription(new RTCSessionDescription(sig.data));
          }

          if (sig.type === "webrtc:ice") {
            try { await pc.addIceCandidate(new RTCIceCandidate(sig.data)); } catch {}
          }

          if (sig.type === "call:ended") {
            handleEndCall(roomId, true);
            return;
          }
        }
      } catch {}
    }, 600);

  }, [activeChat, tenant, currentOperatorId, operators, operatorProfile, sendMessage, cleanupCall]);

  const handleEndCall = useCallback(async (roomId: string | null, fromRemote = false) => {
    // Sinalizar encerramento para o cliente (se não veio do remoto)
    if (!fromRemote && roomId) {
      await fetch(`${BACKEND_URL}/api/calls?action=signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId, role: "agent", type: "call:ended", data: null }),
      }).catch(() => {});
    }

    // Parar gravação
    const recorder = callRecorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();

    const duration = callDuration;
    cleanupCall();
    setCallStatus("transcribing");

    await new Promise((r) => setTimeout(r, 800));

    const operatorName = operatorProfile?.name || operators.find((op) => op.id === currentOperatorId)?.name || "Agente";

    const chunks = callChunksRef.current;
    if (chunks.length > 0 && roomId) {
      try {
        const blob = new Blob(chunks, { type: "audio/webm" });
        const formData = new FormData();
        formData.append("audio", blob, "recording.webm");
        formData.append("roomId", roomId);
        formData.append("duration", String(duration));
        formData.append("operatorName", operatorName);
        await fetch(`${BACKEND_URL}/api/calls?action=transcribe`, { method: "POST", body: formData });
      } catch (e) {
        console.error("[Call] Erro ao transcrever:", e);
      }
    } else if (roomId) {
      await fetch(`${BACKEND_URL}/api/calls?action=end`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId }),
      });
    }

    setCallStatus("done");
    setTimeout(() => setCallStatus("idle"), 3000);
  }, [callDuration, currentOperatorId, operators, operatorProfile, cleanupCall]);

  // ── Voice recorder state ────────────────────────────────────────────────────
  const [recordingState, setRecordingState] = React.useState<"idle" | "recording" | "preview">("idle");
  const [audioBlob, setAudioBlob] = React.useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = React.useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = React.useState(0);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  // Segura o recarregamento automático pós-deploy enquanto houver áudio ou chamada ativa
  useDeployReloadHold(recordingState === "recording", "chat-panel-audio-recording", "audio_recording");
  useDeployReloadHold(recordingState === "preview", "chat-panel-audio-preview", "audio_preview");
  useDeployReloadHold(
    callStatus === "waiting" || callStatus === "active" || callStatus === "transcribing",
    "chat-panel-active-call",
    "active_call",
  );
  useEffect(() => {
    return () => {
      releaseDeployReloadHold("chat-panel-send-queue");
    };
  }, []);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const chatPanelSectionRef = useRef<HTMLElement>(null);

  const focusInput = useCallback(() => {
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
      }
    });
  }, []);

  // ── Voice recorder logic ────────────────────────────────────────────────────
  const fmtSec = (s: number) =>
    `${Math.floor(s / 60)
      .toString()
      .padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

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
      const mr = new MediaRecorder(stream, recorderOptions);
      chunksRef.current = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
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
      alert("Não foi possível acessar o microfone. Verifique as permissões do navegador.");
    }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const discardRecording = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioBlob(null);
    setAudioUrl(null);
    setRecordingSeconds(0);
    setRecordingState("idle");
  };

  // ── Drag & Drop ────────────────────────────────────────────────────────────
  const isReadonlyWhatsappConnection = Boolean(
    activeChat?.whatsappConnectionId &&
      connectionsState.connections.find((c) => c.id === activeChat.whatsappConnectionId)?.canSend !==
        true,
  );
  const canFinishActiveChat = Boolean(
    activeChat &&
      !isLookupReadOnly &&
      !isReadonlyWhatsappConnection &&
      (!isDedicatedMetaBlocked || isOwner) &&
      activeChat.id !== "valentina" &&
      activeChat.queue !== "finalizados" &&
      canFinish &&
      (isOwner || (!activeChat.operatorId && canCapture)),
  );
  const isMeta24hWindowClosed = Boolean(
    isMetaWhatsappChat && metaWindow !== null && !metaWindow.open,
  );
  const isNormalComposerBlocked = Boolean(
    activeChat &&
      (activeChat.queue === "finalizados" ||
        isReadonlyWhatsappConnection ||
        dealRequirement.pending ||
        (!isOwner && Boolean(activeChat.operatorId)) ||
        (!activeChat.operatorId && activeChat.queue !== "automacao") ||
        activeChat.queue === "automacao" ||
        isMeta24hWindowClosed),
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!hasDraggedFiles(e.dataTransfer)) return;
      if (
        isNormalComposerBlocked &&
        (!canSendInternalNotes || !activeChat || activeChat.id === "valentina")
      ) {
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setIsDragging(true);
    },
    [isNormalComposerBlocked, canSendInternalNotes, activeChat],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    const rootNode = chatPanelSectionRef.current || composerRef.current;
    if (!rootNode?.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      setIsDragging(false);
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length === 0) return;

      if (isNormalComposerBlocked) {
        if (!canSendInternalNotes || !activeChat || activeChat.id === "valentina") return;
        enqueueInlineNoteFiles(activeChat.id, files);
        setShowMetaTemplateModal(false);
        setShowClosedWindowTaskComposer(false);
        setShowInlineAnnotationComposer(true);
        return;
      }

      setAttachments((prev) => appendUniqueFiles(prev, files));
    },
    [isNormalComposerBlocked, canSendInternalNotes, activeChat],
  );

  // ── Ctrl+V para colar arquivos da área de transferência ───────────────────
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '[data-inline-chat-note-composer="true"], [role="dialog"], [data-radix-popper-content-wrapper]',
        )
      ) {
        return;
      }
      const files = extractFilesFromClipboard(e.clipboardData);
      if (files.length === 0) return;

      if (isNormalComposerBlocked) {
        if (!canSendInternalNotes || !activeChat || activeChat.id === "valentina") return;
        e.preventDefault();
        enqueueInlineNoteFiles(activeChat.id, files);
        setShowMetaTemplateModal(false);
        setShowClosedWindowTaskComposer(false);
        setShowInlineAnnotationComposer(true);
        return;
      }

      e.preventDefault();
      setAttachments((prev) => appendUniqueFiles(prev, files));
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [isNormalComposerBlocked, canSendInternalNotes, activeChat]);

  // ── Helpers ────────────────────────────────────────────────────────────────
  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const getFileIcon = (file: File) => {
    if (file.type.startsWith("image/")) return <Image className="h-4 w-4" />;
    if (file.type.startsWith("video/")) return <Film className="h-4 w-4" />;
    if (file.type.startsWith("audio/")) return <Music className="h-4 w-4" />;
    return <FileIcon className="h-4 w-4" />;
  };

  const getFileColor = (file: File) => {
    if (file.type.startsWith("image/")) return "bg-blue-100 text-blue-600";
    if (file.type.startsWith("video/")) return "bg-purple-100 text-purple-600";
    if (file.type.startsWith("audio/")) return "bg-green-100 text-green-600";
    return "bg-red-100 text-red-600";
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  };

  // Auto scroll ao rodapé (de baixo para cima) sempre ao abrir conversa, carregar histórico ou receber nova mensagem/imagem
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const prevChatIdRef = useRef<string | null>(null);
  const prevHistoryChatIdRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const chatOpenedAtRef = useRef<number>(0);
  const shouldStickToBottomRef = useRef<boolean>(true);

  const scrollToBottom = useCallback((instant = true) => {
    const el = messagesContainerRef.current;
    if (el) {
      if (instant) {
        el.scrollTop = el.scrollHeight;
      } else {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      }
    }
    messagesEndRef.current?.scrollIntoView({ behavior: instant ? "auto" : "smooth", block: "end" });
  }, []);

  const lastScrollTopRef = useRef<number>(0);
  const touchStartYRef = useRef<number | null>(null);

  const handleMessagesContainerScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      shouldStickToBottomRef.current = distanceFromBottom <= 180;

      const prevTop = lastScrollTopRef.current;
      lastScrollTopRef.current = el.scrollTop;

      if (activeChat?.id === "valentina" && !showOlderValentinaDays) {
        if (el.scrollTop < prevTop && el.scrollTop <= 100) {
          setShowValOlderPrompt(true);
        } else if (el.scrollTop > prevTop && el.scrollTop > 180) {
          setShowValOlderPrompt(false);
        }
      }
    },
    [activeChat?.id, showOlderValentinaDays]
  );

  const handleMessagesWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (activeChat?.id !== "valentina" || showOlderValentinaDays) return;
      const el = e.currentTarget;
      if (e.deltaY < 0 && el.scrollTop <= 140) {
        setShowValOlderPrompt(true);
      } else if (e.deltaY > 20 && el.scrollTop > 140) {
        setShowValOlderPrompt(false);
      }
    },
    [activeChat?.id, showOlderValentinaDays]
  );

  const handleMessagesTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (activeChat?.id !== "valentina" || showOlderValentinaDays) return;
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    },
    [activeChat?.id, showOlderValentinaDays]
  );

  const handleMessagesTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (activeChat?.id !== "valentina" || showOlderValentinaDays) return;
      if (touchStartYRef.current === null) return;
      const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
      const deltaY = currentY - touchStartYRef.current;
      if (deltaY > 24 && e.currentTarget.scrollTop <= 40) {
        setShowValOlderPrompt(true);
      }
    },
    [activeChat?.id, showOlderValentinaDays]
  );

  const handleMediaLoadScroll = useCallback(
    (e: React.SyntheticEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target || (target.tagName !== "IMG" && target.tagName !== "VIDEO")) return;
      if (isLoadingOlderRef.current) return;
      if (Date.now() - chatOpenedAtRef.current < 3000 || shouldStickToBottomRef.current) {
        scrollToBottom(true);
        requestAnimationFrame(() => scrollToBottom(true));
      }
    },
    [scrollToBottom],
  );

  useEffect(() => {
    const currentChatId = activeChat?.id || null;
    if (!currentChatId) {
      prevChatIdRef.current = null;
      prevHistoryChatIdRef.current = null;
      prevLastMsgIdRef.current = null;
      return;
    }

    const isNewChat = currentChatId !== prevChatIdRef.current;
    const historyLoadedForCurrent =
      history?.chatId === currentChatId && prevHistoryChatIdRef.current !== currentChatId;
    const lastMsg = allMessages.length > 0 ? allMessages[allMessages.length - 1] : null;
    const lastMsgId = lastMsg ? lastMsg.clientMessageId || lastMsg.id : null;
    const hasNewLastMsg = lastMsgId !== null && lastMsgId !== prevLastMsgIdRef.current;

    prevChatIdRef.current = currentChatId;
    if (history?.chatId === currentChatId) {
      prevHistoryChatIdRef.current = currentChatId;
    }
    prevLastMsgIdRef.current = lastMsgId;

    if (isLoadingOlderRef.current) return;

    if (isNewChat || historyLoadedForCurrent) {
      chatOpenedAtRef.current = Date.now();
      shouldStickToBottomRef.current = true;
      scrollToBottom(true);
      const rafId = requestAnimationFrame(() => scrollToBottom(true));
      const t1 = setTimeout(() => scrollToBottom(true), 60);
      const t2 = setTimeout(() => scrollToBottom(true), 180);
      const t3 = setTimeout(() => scrollToBottom(true), 350);
      return () => {
        cancelAnimationFrame(rafId);
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
    }

    if (hasNewLastMsg) {
      shouldStickToBottomRef.current = true;
      scrollToBottom(false);
      const t1 = setTimeout(() => scrollToBottom(true), 100);
      return () => clearTimeout(t1);
    }
  }, [activeChat?.id, history?.chatId, history?.messages?.length, allMessages, scrollToBottom]);

  // Auto-redimensionar o campo de texto conforme o conteúdo
  useEffect(() => {
    const textarea = inputRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  }, [text]);

  // Foco automático imediato ao abrir ou trocar de conversa
  useEffect(() => {
    if (activeChat && (activeChat.queue === "meus" || activeChat.id === "valentina")) {
      focusInput();
      const timer = setTimeout(focusInput, 80);
      return () => clearTimeout(timer);
    }
  }, [activeChat?.id, activeChat?.queue, focusInput]);

  if (!activeChat) {
    const isHydratingSelected = Boolean(
      hydratingChatId && selectedChatId && hydratingChatId === selectedChatId,
    );
    return (
      <section className="flex h-full min-w-0 flex-1 flex-col items-center justify-center rounded-3xl bg-chat-panel border border-border shadow-soft text-muted-foreground select-none">
        <div className="text-center max-w-sm p-6">
          <div className="grid h-16 w-16 place-items-center rounded-full bg-muted mx-auto mb-4">
            {isHydratingSelected ? (
              <Loader2 className="h-7 w-7 text-primary animate-spin" />
            ) : (
              <Zap className="h-8 w-8 text-muted-foreground/30 animate-pulse" />
            )}
          </div>
          <h3 className="text-lg font-bold text-foreground">
            {isHydratingSelected ? "Abrindo Atendimento..." : "Nenhum Atendimento Ativo"}
          </h3>
          <p className="text-sm mt-2">
            {isHydratingSelected
              ? "Carregando histórico e contexto completo desta conversa."
              : "Selecione uma conversa na barra lateral esquerda ou capture uma da Fila de Espera para iniciar o atendimento."}
          </p>
        </div>
      </section>
    );
  }

  const logVigosPhoneCall = () => {
    if (!activeChat) return;
    const operatorName = operatorProfile?.name || operators.find((op) => op.id === currentOperatorId)?.name || "Agente";
    logSystemEvent(activeChat.id, `Clique no botão de ligação para o cliente por ${operatorName}`);
  };

  const processSendQueue = async () => {
    if (isQueueProcessingRef.current) return;
    isQueueProcessingRef.current = true;
    acquireDeployReloadHold("chat-panel-send-queue", "sending_message");

    try {
      while (sendQueueRef.current.length > 0) {
        const task = sendQueueRef.current.shift();
        if (!task) continue;

        try {
          if (task.audioBlob) {
            const ext = task.audioBlob.type.includes("ogg")
              ? "ogg"
              : task.audioBlob.type.includes("mp4")
                ? "mp4"
                : "webm";
            const mimeType = task.audioBlob.type || "audio/webm";
            const fileName = `audio-${Date.now()}.${ext}`;
            const audioFile =
              typeof File !== "undefined"
                ? new File([task.audioBlob], fileName, { type: mimeType, lastModified: Date.now() })
                : Object.assign(new Blob([task.audioBlob], { type: mimeType }), {
                    name: fileName,
                    lastModified: Date.now(),
                  });
            const extras = task.attachments?.length
              ? [...task.attachments, audioFile as File]
              : [audioFile as File];
            const accepted = await sendMessage(
              task.text,
              false,
              extras,
              task.quoted,
              undefined,
              task,
            );
            if (!accepted) break;
          } else {
            const accepted = await sendMessage(
              task.text,
              task.isInternal,
              task.attachments,
              task.quoted,
              undefined,
              task,
            );
            if (!accepted) break;
          }
          await removeBrowserIntent(task.id);
          setLocalPending((rows) => rows.filter((row) => row.id !== task.id));
        } catch (err: any) {
          console.error("[ChatPanel] Erro ao enviar mensagem da fila:", err);
          break;
        }
      }
    } finally {
      isQueueProcessingRef.current = false;
      releaseDeployReloadHold("chat-panel-send-queue");
    }
  };

  const handleSend = async () => {
    if (msgMode === "task") return;
    if (isMetaWhatsappChat && msgMode === "client" && metaWindow && !metaWindow.open) {
      toast.error("A janela de 24 horas terminou. Use um template aprovado pela Meta.");
      setIsCatalogOpen(false);
      setShowMetaTemplateModal(true);
      void loadMetaTemplates();
      return;
    }

    // Se estiver gravando áudio, para a gravação
    if (recordingState === "recording") {
      stopRecording();
      return;
    }

    const currentText = text;
    const currentAttachments = attachments.length > 0 ? [...attachments] : undefined;
    const currentAudioBlob = recordingState === "preview" && audioBlob ? audioBlob : null;

    if (!currentText.trim() && !currentAttachments?.length && !currentAudioBlob) {
      focusInput();
      return;
    }

    const quoted = replyingTo
      ? {
          id: replyingTo.id,
          sender: replyingTo.author,
          content: getFriendlyQuotedContent(replyingTo.text),
        }
      : null;

    const isInternal = msgMode === "internal";

    if (!activeChat || !currentOperatorId) return;
    if (!isInternal && !ensureActiveDealBeforeOutbound()) {
      return;
    }
    const hasActiveOrGraceDeal = Boolean(
      dealContext.data?.hasCurrentDeal || dealContext.data?.gracePeriodActive,
    );
    const effectiveNoteScope = isInternal
      ? hasActiveOrGraceDeal
        ? "current"
        : noteScope
      : undefined;
    const effectiveContextVersion = draftContextVersion.current ?? dealContext.data?.version;
    if (
      isInternal &&
      effectiveNoteScope === "current" &&
      (!hasActiveOrGraceDeal || effectiveContextVersion === undefined)
    ) {
      toast.error("Selecione a negociação do atendimento ou marque a nota como geral.");
      return;
    }
    const intent: BrowserIntent = {
      id: crypto.randomUUID(),
      tenantId: tenant,
      operatorId: currentOperatorId,
      conversationId: activeChat.id,
      text: currentText,
      isInternal,
      expectedContextVersion: isInternal ? effectiveContextVersion : undefined,
      noteScope: effectiveNoteScope,
      attachments: currentAttachments,
      quoted,
      audioBlob: currentAudioBlob,
      createdAt: Date.now(),
    };
    try {
      await saveBrowserIntent(intent);
    } catch {
      toast.error("Não foi possível preservar o envio. O conteúdo continua no campo de mensagem.");
      return;
    }
    setLocalPending((rows) => [...rows, intent]);

    // 1. Limpeza otimista IMEDIATA do campo de texto (latência zero para o operador poder digitar a próxima)
    setText("");
    clearChatDraft(tenant, activeChat.id);
    setAttachments([]);
    setReplyingTo(null);
    setShowQuickMenu(false);
    setShowEmojiPicker(false);
    if (recordingState === "preview") {
      discardRecording();
    }
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
    }

    // 2. Foco IMEDIATO mantido no campo de texto para continuar digitando mensagens em sequência sem interrupção
    focusInput();

    // 3. Enfileira o item na fila sequencial e processa em background sem congelar o botão ou a digitação
    sendQueueRef.current.push(intent);
    void processSendQueue();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setText(val);

    // "digitando..." para o cliente (Meta) e para quem acompanha a conversa — notas internas não contam.
    if (canEmitPresence && activeChat && msgMode === "client" && val.trim() && !val.startsWith("/")) {
      const now = Date.now();
      if (now - lastTypingPingRef.current > 4000) {
        lastTypingPingRef.current = now;
        postPresence(activeChat.id, "typing");
      }
    }

    // Show quick replies menu if text starts with "/"
    if (val.startsWith("/")) {
      setShowQuickMenu(true);
    } else {
      setShowQuickMenu(false);
    }
  };

  const selectQuickResponse = (response: string) => {
    const parsedText = resolveTemplateVariables(response, {
      clientName: activeChat?.name || "Cliente",
      operatorName: operatorProfile.name,
      tenantId: tenant,
      clientCompanyName:
        (activeChat as any)?.companyName ||
        activeChat?.cnpjDetails?.nomeFantasia ||
        activeChat?.cnpjDetails?.razaoSocial ||
        null,
    });

    setText((prev) => {
      const trimmed = prev.trim();
      if (!trimmed || trimmed.startsWith("/")) {
        return parsedText;
      }
      return `${prev.trimEnd()} ${parsedText}`;
    });
    setShowQuickMenu(false);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  };

  return (
    <motion.section
      ref={chatPanelSectionRef}
      key={activeChat.id}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="flex h-full min-w-0 flex-1 flex-col rounded-3xl bg-chat-panel border border-border shadow-soft relative"
    >
      {isDragging && isNormalComposerBlocked && canSendInternalNotes && activeChat.id !== "valentina" && (
        <div className="absolute inset-2 z-50 flex flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-amber-500 bg-amber-500/10 backdrop-blur-xs pointer-events-none">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-500 shadow-sm">
            <Paperclip className="h-6 w-6 animate-bounce" />
          </div>
          <p className="text-sm font-bold text-amber-700 dark:text-amber-300">
            Solte os arquivos para anexar na Anotação Interna
          </p>
          <p className="text-xs text-muted-foreground">
            Visível apenas para a equipe · Não envia ao cliente
          </p>
        </div>
      )}
      {/* Header — flutuante com fundo sólido e sombra para melhor harmonia */}
      <header data-tour="chat.header" className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 px-3 md:px-6 py-2.5 md:py-3.5 border-b border-border/50 bg-card shadow-sm rounded-t-3xl z-10 shrink-0 min-h-[52px]">
        <div className="flex items-center gap-2.5 md:gap-3 min-w-0 w-full md:w-auto md:flex-1 overflow-hidden">
          <button
            type="button"
            onClick={() => setSelectedChatId(null)}
            aria-label="Voltar para lista de conversas"
            className="md:hidden grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-border bg-card text-foreground hover:bg-muted transition cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          {/* Avatar & Channel Badge */}
          <div className="relative shrink-0">
            {activeChat.id === "valentina" ? (
              <AiAvatar
                tenantId={tenant}
                className="h-9 w-9 md:h-10 md:w-10 rounded-full border border-border shadow-xs"
              />
            ) : activeChat.avatar ? (
              <img
                src={activeChat.avatar}
                alt={activeChat.name}
                className="h-9 w-9 md:h-10 md:w-10 rounded-full object-cover cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => setActiveMedia({ type: "image", url: activeChat.avatar })}
              />
            ) : (
              <div className="grid h-9 w-9 md:h-10 md:w-10 place-items-center rounded-full text-xs font-bold text-primary bg-primary/10 border border-primary/20">
                {activeChat.initials || "U"}
              </div>
            )}
            <span className="absolute -bottom-1 -right-1 flex h-4.5 w-4.5 items-center justify-center rounded-full border border-card text-primary-foreground shadow-soft bg-primary">
              {activeChat.id === "valentina" ? (
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-white"></span>
                </span>
              ) : (
                <>
                  {!isSiteChat && activeChat.channel === "whatsapp" && <WhatsappLogo className="h-2.5 w-2.5" />}
                  {activeChat.channel === "instagram" && <InstagramLogo className="h-2.5 w-2.5" />}
                  {activeChat.channel === "messenger" && <MessengerLogo className="h-2.5 w-2.5" />}
                  {isSiteChat && <SiteLogo className="h-2.5 w-2.5" />}
                </>
              )}
            </span>
          </div>

          <div className="min-w-0 flex-1 overflow-hidden">
            {activeChat.id !== "valentina" && isEditingHeaderName ? (
              <div className="flex items-center gap-1 max-w-xs">
                <input
                  ref={headerNameInputRef}
                  type="text"
                  aria-label="Editar nome do contato"
                  value={headerNameDraft}
                  disabled={savingHeaderName}
                  onChange={(e) => setHeaderNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveHeaderName();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setIsEditingHeaderName(false);
                      setHeaderNameDraft(activeChat.name || "");
                    }
                  }}
                  onBlur={() => {
                    void handleSaveHeaderName();
                  }}
                  placeholder="Nome do contato..."
                  className="h-7 md:h-6 flex-1 min-w-0 rounded-md bg-muted px-2 text-xs font-bold text-foreground border border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <SystemTooltip content="Salvar nome (Enter)">
                  <button
                    type="button"
                    aria-label="Salvar nome"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleSaveHeaderName()}
                    disabled={savingHeaderName}
                    className="grid h-7 w-7 md:h-5 md:w-5 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground hover:opacity-90 transition cursor-pointer"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                </SystemTooltip>
                <SystemTooltip content="Cancelar (Esc)">
                  <button
                    type="button"
                    aria-label="Cancelar edição do nome"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setIsEditingHeaderName(false);
                      setHeaderNameDraft(activeChat.name || "");
                    }}
                    disabled={savingHeaderName}
                    className="grid h-7 w-7 md:h-5 md:w-5 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </SystemTooltip>
              </div>
            ) : (
              <div className="flex items-center gap-1 min-w-0">
                {canEditHeaderClientInfo && activeChat.id !== "valentina" ? (
                  <SystemTooltip content="Clique para editar o nome do contato">
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof window !== "undefined" && window.innerWidth < 768) {
                          setRightSidebarOpen(true);
                        } else {
                          startHeaderNameEdit();
                        }
                      }}
                      className="min-w-0 text-sm font-bold text-foreground truncate text-left hover:text-primary transition-colors cursor-pointer"
                    >
                      {activeChat.name}
                    </button>
                  </SystemTooltip>
                ) : (
                  <h2 className="min-w-0 text-sm font-bold text-foreground truncate">{activeChat.name}</h2>
                )}
                {activeChat.id !== "valentina" && (
                  <div className="hidden md:flex items-center gap-0.5 shrink-0">
                    {canEditHeaderClientInfo && (
                      <SystemTooltip content="Editar nome do contato">
                        <button
                          type="button"
                          aria-label="Editar nome do contato"
                          onClick={startHeaderNameEdit}
                          className="grid h-5 w-5 place-items-center rounded-md text-muted-foreground/55 hover:text-primary hover:bg-muted/80 transition-colors cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </SystemTooltip>
                    )}
                    <SystemTooltip content="Copiar nome">
                      <button
                        type="button"
                        aria-label="Copiar nome do contato"
                        onClick={handleCopyHeaderName}
                        className="grid h-5 w-5 place-items-center rounded-md text-muted-foreground/55 hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
                      >
                        {copiedHeaderName ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </SystemTooltip>
                    {Array.isArray(activeChat.contactPhones) && activeChat.contactPhones.length > 1 ? (
                      <Popover open={headerPhonePopoverOpen} onOpenChange={setHeaderPhonePopoverOpen}>
                        <SystemTooltip content="Este contato possui múltiplos números (clique para alternar entre os atendimentos separados)">
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              aria-label="Alternar número de telefone deste contato"
                              className="ml-1 inline-flex items-center gap-1 rounded-lg border border-border bg-muted/60 hover:bg-muted hover:border-primary/40 px-1.5 py-0.5 text-[10px] font-bold text-foreground transition-colors cursor-pointer"
                            >
                              <ContactPhoneTypeBadge
                                type={activeChat.phoneType || "commercial"}
                                label={activeChat.phoneLabel}
                                compact
                              />
                              <span className="hidden sm:inline font-mono text-[10px] text-muted-foreground">
                                {activeChat.phone ? formatPhoneNumber(activeChat.phone) : ""}
                              </span>
                              <ChevronDown className="h-3 w-3 text-muted-foreground" />
                            </button>
                          </PopoverTrigger>
                        </SystemTooltip>
                        <PopoverContent align="start" sideOffset={6} className="w-72 p-2 rounded-2xl">
                          <div className="px-2 py-1 border-b border-border/60 mb-1.5">
                            <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                              Números deste contato ({activeChat.contactPhones.length})
                            </p>
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              Cada número possui um atendimento separado
                            </p>
                          </div>
                          <div className="space-y-1 max-h-56 overflow-y-auto scrollbar-thin">
                            {activeChat.contactPhones.map((p, pIdx) => {
                              const cleanActive = (activeChat.phone || "").replace(/\D/g, "");
                              const cleanP = (p.phone || "").replace(/\D/g, "");
                              const isCurrent =
                                (activeChat.contactPhoneId && p.id === activeChat.contactPhoneId) ||
                                (!activeChat.contactPhoneId &&
                                  cleanActive.length >= 8 &&
                                  cleanP.length >= 8 &&
                                  (cleanActive.endsWith(cleanP.slice(-8)) ||
                                    cleanP.endsWith(cleanActive.slice(-8))));
                              const isSwitchingThis = switchingHeaderPhoneId === (p.id || p.phone);

                              return (
                                <button
                                  key={p.id || `${p.phone}-${pIdx}`}
                                  type="button"
                                  disabled={isCurrent || isSwitchingThis}
                                  onClick={() => void handleSwitchHeaderPhoneChat(p)}
                                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                                    isCurrent
                                      ? "bg-primary/10 border border-primary/30 cursor-default"
                                      : "hover:bg-muted cursor-pointer border border-transparent"
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-xs font-bold text-foreground font-mono truncate">
                                        {formatPhoneNumber(p.phone)}
                                      </span>
                                      <ContactPhoneTypeBadge
                                        type={p.type}
                                        label={p.label}
                                        isPrimary={p.isPrimary}
                                        compact
                                      />
                                    </div>
                                  </div>
                                  {isCurrent ? (
                                    <span className="shrink-0 rounded-md bg-primary/15 px-1.5 py-0.5 text-[9px] font-bold text-primary border border-primary/25">
                                      Neste chat
                                    </span>
                                  ) : isSwitchingThis ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
                                  ) : (
                                    <MessageSquare className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </PopoverContent>
                      </Popover>
                    ) : null}
                  </div>
                )}
              </div>
            )}
            {activeChat.whatsappUsername && (
              <span className="block text-[11px] text-primary truncate">@{activeChat.whatsappUsername}</span>
            )}
            {activeChat.id === "valentina" && isValentinaTyping ? (
              <span className="text-[11px] font-bold text-primary animate-pulse flex items-center gap-1 mt-0.5 truncate">
                <Zap className="h-3 w-3 text-primary animate-bounce shrink-0" />
                <span className="truncate">
                  {typeof valentinaThoughtTrace?.taskTitle === "string" && valentinaThoughtTrace.taskTitle.trim()
                    ? valentinaThoughtTrace.taskTitle
                    : `${aiPersona.name} executando ações...`}
                </span>
              </span>
            ) : activeTyping ? (
              <span className="text-[11px] font-bold text-primary animate-pulse flex items-center gap-1 mt-0.5 truncate">
                {activeTyping.status === "recording" ? (
                  <>
                    <Mic className="h-3 w-3 text-red-500 shrink-0" />
                    <span className="truncate">gravando áudio...</span>
                  </>
                ) : (
                  <>
                    <Zap className="h-3 w-3 text-primary shrink-0" />
                    <span className="truncate">digitando...</span>
                  </>
                )}
              </span>
            ) : activeOperatorTyping ? (
              <span className="text-[11px] font-bold text-amber-500 animate-pulse flex items-center gap-1 mt-0.5 truncate">
                <Zap className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  {activeOperatorTyping.operatorName.split(" ")[0]} está digitando uma resposta...
                </span>
              </span>
            ) : (
              <span className="text-[10px] text-muted-foreground font-semibold uppercase flex items-center gap-1.5 mt-0.5 truncate">
                {activeChat.queue === "meus" &&
                  (isOwner ? (
                    <span className="flex items-center gap-1 text-primary truncate">
                      <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />{" "}
                      <span className="truncate">Meus Atendimentos</span>
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-amber-500 truncate">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />{" "}
                      <span className="truncate">
                        Atendimento com {ownerOperator?.name ?? "outro operador"}
                      </span>
                    </span>
                  ))}
                {activeChat.queue === "fila" && (
                  <span className="flex items-center gap-1 text-amber-500 truncate">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />{" "}
                    <span className="truncate">Fila de Espera</span>
                  </span>
                )}
                {activeChat.queue === "automacao" && (
                  <span className="flex items-center gap-1 text-primary font-bold animate-pulse truncate">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />{" "}
                    <span className="truncate">Com {aiPersona.name} (I.A)</span>
                  </span>
                )}
                {activeChat.queue === "finalizados" && (
                  <span className="flex items-center gap-1 text-gray-400 truncate">
                    <span className="h-1.5 w-1.5 rounded-full bg-gray-400 shrink-0" />{" "}
                    <span className="truncate">Atendimento Finalizado</span>
                  </span>
                )}
                {isLookupReadOnly && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
                    <Eye className="h-2.5 w-2.5" />
                    <span>Somente leitura</span>
                  </span>
                )}
                {!isLookupReadOnly && isDealSelectionReadOnly && isDealHubMinimized && (
                  <SystemTooltip content="Painel de negociação minimizado. Escolha ou vincule uma negociação para responder.">
                    <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-red-600 dark:text-red-400 shrink-0">
                      <Eye className="h-2.5 w-2.5" />
                      <span>Somente leitura</span>
                    </span>
                  </SystemTooltip>
                )}
              </span>
            )}
          </div>
        </div>

        {/* Handover Operations Actions */}
        <div className="flex items-center justify-end gap-1.5 md:gap-2 relative shrink-0 w-full md:w-auto pt-1.5 md:pt-0 border-t border-border/40 md:border-t-0">
          {!isLookupReadOnly &&
            activeChat.id !== "valentina" &&
            activeChat.channel === "whatsapp" &&
            connectionsState.enabled &&
            (sessionRole === "admin" ||
              connectionsState.canUseNumberPicker ||
              connectionsState.hasOwnBaileysConnection ||
              connectionsState.connections.some(
                (row) => !row.corporate && row.enabled && row.canSend === true,
              )) &&
            (sessionRole === "admin" ||
              isOwner ||
              ((!activeChat.operatorId || activeChat.queue === "finalizados") && canCapture)) && (
              <div className="shrink-0 [&_button[data-tour='chat.sender']]:max-md:h-10 [&_button[data-tour='chat.sender']]:max-md:w-10">
                <WhatsappNumberPicker
                  key={activeChat.id}
                  conversationId={activeChat.id}
                  version={activeChat.version ?? 1}
                  connectionId={activeChat.whatsappConnectionId}
                  onPrepared={async (id, queueState, preparedOperatorId) => {
                    await refreshConversations(id);
                    setActiveQueue(
                      queueState === "meus"
                        ? preparedOperatorId && preparedOperatorId !== currentOperatorId
                          ? "todos"
                          : "meus"
                        : queueState === "automacao"
                          ? "automacao"
                          : "fila",
                    );
                    setSelectedChatId(id);
                  }}
                  onChoosing={setChoosingWhatsappNumber}
                />
              </div>
            )}
          {activeChat.id !== "valentina" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-tour="chat.info-toggle"
                  aria-label={
                    rightSidebarOpen
                      ? "Ocultar painel de informações"
                      : "Mostrar painel de informações"
                  }
                  onClick={() => setRightSidebarOpen(!rightSidebarOpen)}
                  className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border transition cursor-pointer ${
                    rightSidebarOpen
                      ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                      : "border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`}
                >
                  {rightSidebarOpen ? (
                    <ChevronRight className="h-4.5 w-4.5" strokeWidth={2.5} />
                  ) : (
                    <ChevronLeft className="h-4.5 w-4.5" strokeWidth={2.5} />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {rightSidebarOpen
                  ? "Ocultar Painel de Informações"
                  : "Mostrar Painel de Informações"}
              </TooltipContent>
            </Tooltip>
          )}
          {activeChat.id !== "valentina" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-tour="chat.system-toggle" onClick={() => setShowSystemInfo((v) => !v)}
                  aria-pressed={showSystemInfo}
                  aria-label={
                    showSystemInfo
                      ? "Ocultar informações do sistema e número"
                      : "Mostrar informações do sistema e número"
                  }
                  className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border transition cursor-pointer ${
                    showSystemInfo
                      ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                      : "border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`}
                >
                  <CircleHelp className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {showSystemInfo
                  ? "Ocultar informações do sistema e número"
                  : "Mostrar informações do sistema e número"}
              </TooltipContent>
            </Tooltip>
          )}
          {activeChat.queue === "meus" ? (
            <>
              {/* Search button */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={showMsgSearch ? "Fechar busca de mensagens" : "Buscar mensagem na conversa"}
                    onClick={() => setShowMsgSearch((v) => !v)}
                    className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border border-border text-xs font-semibold transition cursor-pointer ${
                      showMsgSearch
                        ? "bg-primary text-primary-foreground"
                        : "bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    <Search className="h-4 w-4 md:h-3.5 md:w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Buscar mensagem</TooltipContent>
              </Tooltip>

              {/* Filtros de mensagens da Valentina */}
              {activeChat.id === "valentina" && (
                <>
                  {/* Filtrar Avisos */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-pressed={showValWarnings}
                        aria-label={`Filtrar avisos de ${aiPersona.name}`}
                        onClick={() => setShowValWarnings((v) => !v)}
                        className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border border-border text-xs font-semibold transition cursor-pointer ${
                          showValWarnings
                            ? "bg-primary text-primary-foreground"
                            : "bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                        }`}
                      >
                        <AlertCircle className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">Avisos de {aiPersona.name}</TooltipContent>
                  </Tooltip>

                  {/* Filtrar Respostas/Conversas */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-pressed={showValResponses}
                        aria-label={`Filtrar conversas de ${aiPersona.name}`}
                        onClick={() => setShowValResponses((v) => !v)}
                        className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border border-border text-xs font-semibold transition cursor-pointer ${
                          showValResponses
                            ? "bg-primary text-primary-foreground"
                            : "bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                        }`}
                      >
                        <MessageSquare className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      Respostas/Conversas de {aiPersona.name}
                    </TooltipContent>
                  </Tooltip>

                  {/* Resetar Conversa (Arquivar para Anteriores) */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Resetar conversa de ${aiPersona.name}`}
                        onClick={() => {
                          setShowOlderValentinaDays(false);
                          setShowValOlderPrompt(false);
                          void resetValentinaChat();
                        }}
                        className="grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted text-xs font-semibold transition cursor-pointer"
                      >
                        <RotateCcw className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      Resetar {aiPersona.name} (arquivar para anteriores)
                    </TooltipContent>
                  </Tooltip>
                </>
              )}

              {/* Local Dial Button (VigosPhone) */}
              {!isLookupReadOnly && activeChat.id !== "valentina" && !!activeChat.phone && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <a
                      href={getVigosPhoneLink(activeChat.phone)}
                      onClick={logVigosPhoneCall}
                      aria-label={`Ligar para ${activeChat.name}`}
                      className="grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl border border-border bg-card text-primary hover:bg-primary/10 hover:border-primary/30 transition cursor-pointer"
                    >
                      <PhoneCall className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    </a>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    Discar via VigosPhone ({formatVigosPhoneNumber(activeChat.phone) || "Softphone Local"})
                  </TooltipContent>
                </Tooltip>
              )}

              {/* Transferência direta exige transferência; atendimento alheio exige override. */}
              {!isLookupReadOnly && activeChat.id !== "valentina" && canTransfer && (isOwner || canOverride) && (
                <div className="relative">
                  <button
                    type="button"
                    aria-label="Transferir atendimento"
                    onClick={() => setShowTransferDropdown(!showTransferDropdown)}
                    className="grid md:flex h-10 w-10 md:h-9 md:w-auto place-items-center items-center gap-1.5 rounded-xl border border-border bg-card md:px-4 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
                  >
                    <ArrowRightLeft className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    <span className="hidden md:inline">Transferir</span>
                    <ChevronDown className="hidden md:inline h-3.5 w-3.5" />
                  </button>

                  {showTransferDropdown && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={closeTransferDropdown} />
                      <div
                        ref={transferDropdownListRef}
                        className="absolute right-0 mt-1.5 z-50 w-72 max-w-[calc(100vw-24px)] max-h-96 overflow-y-auto scrollbar-thin rounded-xl bg-card p-1.5 border border-border shadow-card animate-in fade-in zoom-in-95 duration-150"
                      >
                        {!selectedTransferSectorId ? (
                          <>
                            <div className="px-3 py-1.5 text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider border-b border-line mb-1">
                              Escolha o destino
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setHighlightedTransferOpId(null);
                                setTransferInitialMeta(null);
                                setSelectedTransferSectorId("__direct__");
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
                            >
                              <span className="flex items-center gap-2">
                                <UserPlus className="h-4 w-4 text-primary" />
                                Operador diretamente
                              </span>
                              <span className="text-[10px] text-muted-foreground font-normal">
                                A–Z
                              </span>
                            </button>
                            <div className="px-3 py-1.5 text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider border-t border-line mt-1">
                              Ou escolha um setor
                            </div>
                            {sortedTransferSectors.map((sec) => {
                              const validOpsCount = operators.filter((op) =>
                                sec.operatorIds.includes(op.id),
                              ).length;
                              return (
                                <button
                                  type="button"
                                  key={sec.id}
                                  onClick={() => {
                                    setHighlightedTransferOpId(null);
                                    setTransferInitialMeta(null);
                                    setSelectedTransferSectorId(sec.id);
                                  }}
                                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
                                >
                                  <span>{sec.name}</span>
                                  <span className="text-[10px] text-muted-foreground font-normal">
                                    {validOpsCount} atendente(s)
                                  </span>
                                </button>
                              );
                            })}
                          </>
                        ) : (
                          (() => {
                            const selectedSector = sectors.find(
                              (s) => s.id === selectedTransferSectorId,
                            );
                            const directTransfer = selectedTransferSectorId === "__direct__";
                            const sectorOps = sortedTransferDropdownOps;
                            const highlightedOp = highlightedTransferOpId
                              ? sectorOps.find((op) => op.id === highlightedTransferOpId) || null
                              : null;
                            const activeInitial = highlightedOp
                              ? normalizeInitialLetter(highlightedOp.name)
                              : null;

                            return (
                              <>
                                <div className="sticky top-0 z-10 bg-card pb-1.5 mb-1 border-b border-line space-y-1.5">
                                  <button
                                    type="button"
                                    data-transfer-nav-action="true"
                                    onClick={() => {
                                      setSelectedTransferSectorId(null);
                                      setHighlightedTransferOpId(null);
                                      setTransferInitialMeta(null);
                                    }}
                                    className="flex w-full items-center gap-1 px-2.5 py-1.5 rounded-lg text-left text-xs font-bold text-primary hover:bg-muted transition cursor-pointer"
                                  >
                                    <ChevronLeft className="h-3.5 w-3.5" />
                                    Voltar para Setores
                                  </button>

                                  <div className="px-2.5 flex items-center justify-between text-[9px] font-extrabold uppercase text-muted-foreground tracking-wider">
                                    <span>
                                      {directTransfer
                                        ? "Escolha o responsável (A–Z)"
                                        : `Atendentes em ${selectedSector?.name}`}
                                    </span>
                                    <span className="font-semibold lowercase text-[9px]">
                                      {sectorOps.length} op.
                                    </span>
                                  </div>

                                  {sectorOps.length > 0 && (
                                    <div className="[&_button]:max-md:min-h-8 [&_button]:max-md:min-w-8 [&_button]:max-md:h-8 [&_button]:max-md:px-2">
                                      <OperatorInitialQuickBar
                                        initials={transferDropdownInitials}
                                        activeLetter={activeInitial}
                                        matchMeta={transferInitialMeta}
                                        onSelectLetter={handleCycleTransferDropdownInitial}
                                        compact
                                      />
                                    </div>
                                  )}
                                </div>

                                {sectorOps.length === 0 ? (
                                  <div className="px-3 py-2 text-xs text-muted-foreground italic">
                                    Nenhum atendente neste setor
                                  </div>
                                ) : (
                                  <div className="space-y-0.5">
                                    {sectorOps.map((op) => {
                                      const isHighlighted = op.id === highlightedTransferOpId;
                                      return (
                                        <button
                                          type="button"
                                          key={op.id}
                                          data-transfer-op-id={op.id}
                                          onMouseEnter={() => {
                                            if (highlightedTransferOpId && highlightedTransferOpId !== op.id) {
                                              setTransferInitialMeta(null);
                                            }
                                          }}
                                          onClick={() => {
                                            closeTransferDropdown();
                                            void initiateChatTransfer({
                                              conversationId: activeChat.id,
                                              sectorName: directTransfer ? null : selectedSector?.name || "Sem Nome",
                                              targetOperatorId: op.id,
                                              targetLabel: op.name,
                                            });
                                          }}
                                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition cursor-pointer ${
                                            isHighlighted
                                              ? "bg-primary/15 text-foreground ring-1 ring-primary/40 shadow-2xs"
                                              : "text-foreground hover:bg-muted"
                                          }`}
                                        >
                                          <div className="flex items-center gap-2.5 min-w-0">
                                            <OperatorAvatarWithInitial
                                              name={op.name}
                                              avatar={op.avatar}
                                              sizeClassName="h-6 w-6 text-[10px]"
                                              highlighted={isHighlighted}
                                            />
                                            <div className="flex flex-col min-w-0">
                                              <span className="truncate">{op.name}</span>
                                              <span className="text-[9px] text-muted-foreground font-normal capitalize">
                                                {op.status === "disponivel"
                                                  ? "Disponível"
                                                  : op.status === "pausa"
                                                    ? "Em Pausa"
                                                    : "Desconectado"}
                                              </span>
                                            </div>
                                          </div>
                                          {isHighlighted && (
                                            <span className="text-[9px] font-bold text-primary shrink-0 px-1.5 py-0.5 rounded bg-primary/10 border border-primary/25">
                                              Enter
                                            </span>
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </>
                            );
                          })()
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Finish Chat — permitido mesmo sem negociação vinculada/selecionada */}
              {canFinishActiveChat && (
                <SystemTooltip content="Finalizar atendimento mesmo sem negociação">
                  <button
                    type="button"
                    aria-label="Finalizar atendimento"
                    onClick={() => setShowFinishConfirmModal(true)}
                    className="grid md:flex h-10 w-10 md:h-9 md:w-auto place-items-center items-center gap-1.5 rounded-xl bg-primary md:px-4 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft"
                  >
                    <CheckCircle className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    <span className="hidden md:inline">Finalizar</span>
                  </button>
                </SystemTooltip>
              )}
            </>
          ) : (
            /* Claim / Finish Chat — fila/automação (nunca em modo consulta) */
            <>
              {!isLookupReadOnly &&
                activeChat.queue !== "finalizados" &&
                !activeChat.operatorId &&
                canCapture && (
                  <button
                    type="button"
                    aria-label="Capturar atendimento"
                    disabled={choosingWhatsappNumber}
                    onClick={() => captureChat(activeChat.id)}
                    className="flex min-h-10 md:min-h-0 h-10 md:h-9 items-center justify-center gap-1.5 rounded-xl bg-primary px-3 md:px-4 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer"
                  >
                    <UserPlus className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    <span className="hidden sm:inline">Capturar Atendimento</span>
                    <span className="sm:hidden">Capturar</span>
                  </button>
                )}
              {canFinishActiveChat && (
                <SystemTooltip content="Finalizar atendimento mesmo sem negociação">
                  <button
                    type="button"
                    aria-label="Finalizar atendimento"
                    onClick={() => setShowFinishConfirmModal(true)}
                    className="grid md:flex h-10 w-10 md:h-9 md:w-auto place-items-center items-center gap-1.5 rounded-xl border border-border bg-card md:px-3.5 text-xs font-bold text-foreground hover:bg-muted transition cursor-pointer"
                  >
                    <CheckCircle className="h-4 w-4 md:h-3.5 md:w-3.5 text-primary" />
                    <span className="hidden md:inline">Finalizar</span>
                  </button>
                </SystemTooltip>
              )}
            </>
          )}
        </div>
      </header>

      {/* ── Call Modal Overlay ─────────────────────────────────────────────── */}
      <audio ref={remoteAudioRef} autoPlay playsInline style={{ display: "none" }} />
      {callStatus !== "idle" && (
        <div className="absolute inset-0 z-50 flex items-center justify-center rounded-3xl bg-black/80 backdrop-blur-md">
          <div className="flex flex-col items-center gap-4 rounded-2xl bg-card border border-border p-8 shadow-2xl w-80 text-center">
            {/* Avatar */}
            <div className="h-16 w-16 rounded-full bg-primary/10 border-2 border-primary/30 grid place-items-center text-2xl overflow-hidden">
              {activeChat?.id === "valentina" ? (
                <AiAvatar tenantId={tenant} className="h-full w-full rounded-full" />
              ) : activeChat?.avatar ? (
                <img
                  src={activeChat.avatar}
                  alt={activeChat.name}
                  className="h-full w-full rounded-full object-cover"
                />
              ) : (
                <span>{activeChat?.initials ?? "?"}</span>
              )}
            </div>

            <div>
              <h3 className="text-base font-bold text-foreground">{activeChat?.name}</h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                {callStatus === "waiting" && "Aguardando cliente atender..."}
                {callStatus === "active" && "Em chamada"}
                {callStatus === "transcribing" && "Transcrevendo chamada..."}
                {callStatus === "done" && "Transcrição inserida no chat"}
                {callStatus === "error" && "Microfone bloqueado ou erro ao conectar."}
              </p>
            </div>

            {callStatus === "active" && (
              <>
                <div className="text-4xl font-mono font-bold text-primary tabular-nums">
                  {fmtCallDuration(callDuration)}
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/10 px-3 py-1 text-xs font-semibold text-red-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
                  Gravando
                </span>
              </>
            )}

            {(callStatus === "waiting" || callStatus === "transcribing") && (
              <div className="h-8 w-8 rounded-full border-2 border-primary border-t-transparent animate-spin" />
            )}

            {(callStatus === "waiting" || callStatus === "active") && (
              <button
                onClick={() => handleEndCall(callRoomId)}
                className="flex items-center gap-2 rounded-xl bg-red-500 px-6 py-3 text-sm font-bold text-white hover:bg-red-600 transition cursor-pointer mt-2"
              >
                <PhoneOff className="h-4 w-4" />
                Encerrar chamada
              </button>
            )}

            {(callStatus === "error" || callStatus === "done") && (
              <div className="flex gap-2 mt-2">
                {callStatus === "error" && (
                  <button
                    onClick={handleStartCall}
                    className="flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white hover:bg-primary/90 transition cursor-pointer"
                  >
                    <Phone className="h-4 w-4" />
                    Tentar de novo
                  </button>
                )}
                <button
                  onClick={() => setCallStatus("idle")}
                  className="flex items-center gap-2 rounded-xl bg-muted px-5 py-2.5 text-sm font-semibold text-foreground hover:bg-muted/80 transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                  Fechar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* In-chat search bar */}
      {showMsgSearch && (
        <div className="flex items-center gap-2 border-b border-border/60 bg-muted/30 px-3 md:px-6 py-2.5 animate-in slide-in-from-top-2 duration-150">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            aria-label="Buscar mensagem na conversa"
            value={msgSearch}
            onChange={(e) => setMsgSearch(e.target.value)}
            placeholder="Buscar mensagem..."
            className="flex-1 min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
          />
          {msgSearch && (
            <button
              type="button"
              aria-label="Limpar busca"
              onClick={() => setMsgSearch("")}
              className="grid h-8 w-8 md:h-auto md:w-auto place-items-center text-muted-foreground hover:text-foreground transition cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Contadores e navegação entre ocorrências */}
          {msgSearch.trim() && (
            <div className="flex items-center gap-1.5 border-l border-border/60 pl-2.5 md:pl-3 mr-1 select-none shrink-0">
              <span className="text-[11px] font-bold text-muted-foreground min-w-[36px] text-center">
                {matches.length > 0 ? `${searchMatchIndex + 1}/${matches.length}` : "0/0"}
              </span>
              <SystemTooltip content="Mensagem anterior">
                <button
                  type="button"
                  aria-label="Mensagem anterior"
                  disabled={matches.length === 0}
                  onClick={() =>
                    setSearchMatchIndex((prev) => (prev - 1 + matches.length) % matches.length)
                  }
                  className={`grid h-8 w-8 md:h-auto md:w-auto place-items-center p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer ${
                    matches.length === 0 ? "opacity-30 cursor-not-allowed" : ""
                  }`}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
              </SystemTooltip>
              <SystemTooltip content="Próxima mensagem">
                <button
                  type="button"
                  aria-label="Próxima mensagem"
                  disabled={matches.length === 0}
                  onClick={() => setSearchMatchIndex((prev) => (prev + 1) % matches.length)}
                  className={`grid h-8 w-8 md:h-auto md:w-auto place-items-center p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer ${
                    matches.length === 0 ? "opacity-30 cursor-not-allowed" : ""
                  }`}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </SystemTooltip>
            </div>
          )}

          <button
            type="button"
            aria-label="Fechar busca"
            onClick={() => {
              setShowMsgSearch(false);
              setMsgSearch("");
            }}
            className="inline-flex min-h-8 md:min-h-0 items-center px-1.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground transition ml-1 cursor-pointer shrink-0"
          >
            Fechar
          </button>
        </div>
      )}
      {/* Messages Window */}
      <div
        data-tour="chat.message-list" ref={messagesContainerRef}
        onScroll={handleMessagesContainerScroll}
        onWheel={handleMessagesWheel}
        onTouchStart={handleMessagesTouchStart}
        onTouchMove={handleMessagesTouchMove}
        onLoadCapture={handleMediaLoadScroll}
        className="flex-1 min-h-0 overflow-y-auto px-3 pt-3 pb-5 scroll-pb-6 md:px-6 md:py-4 scrollbar-thin"
      >
        <AnimatePresence>
          {activeChat.id === "valentina" &&
            !showOlderValentinaDays &&
            (showValOlderPrompt || loadingOlderValentina) && (
              <motion.div
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.18 }}
                className="mb-3 flex justify-center sticky top-1 z-20"
              >
                <button
                  type="button"
                  onClick={handleLoadOlderValentina}
                  disabled={loadingOlderValentina}
                  className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-card/95 backdrop-blur-md px-4 py-1.5 text-xs font-semibold text-primary shadow-card hover:bg-primary hover:text-primary-foreground transition cursor-pointer disabled:opacity-60"
                >
                  {loadingOlderValentina ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Carregando anteriores...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Ver anteriores</span>
                    </>
                  )}
                </button>
              </motion.div>
            )}
        </AnimatePresence>

        {activeChat.id === "valentina" && showOlderValentinaDays && hasOlderValentinaMessages && (
          <div className="mb-3 flex justify-center">
            <button
              type="button"
              onClick={() => {
                setShowOlderValentinaDays(false);
                setShowValOlderPrompt(false);
                requestAnimationFrame(() => scrollToBottom(true));
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-3 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
            >
              <Clock className="h-3 w-3" />
              <span>Exibindo conversas anteriores · Ocultar anteriores</span>
            </button>
          </div>
        )}

        {activeChat.id !== "valentina" &&
          history?.chatId === activeChat.id &&
          history.nextCursor && (
            <div className="mb-4 text-center">
              <button
                type="button"
                onClick={loadOlderMessages}
                disabled={loadingHistory}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted disabled:opacity-50"
              >
                {loadingHistory ? "Carregando..." : "Carregar mensagens anteriores"}
              </button>
            </div>
          )}
        {connectionsState.enabled && showAllNumbers && unifiedHistory.error && <p role="alert" className="p-3 text-xs text-destructive">{unifiedHistory.error}</p>}
        {connectionsState.enabled && showAllNumbers && unifiedHistory.hasMore && <button className="m-3 rounded border px-3 py-2 text-xs" disabled={unifiedHistory.loading} onClick={() => void unifiedHistory.loadMore()}>Carregar histórico de todos os números</button>}
        {(() => {
          let displayed = allMessages;

          if (activeChat.id === "valentina") {
            displayed = displayed.filter((m) => {
              if (m.isWarning) {
                if (!showValWarnings) return false;
              } else {
                if (!showValResponses) return false;
              }
              if (!showOlderValentinaDays && !msgSearch.trim()) {
                if (m.id === "val_welcome") return true;
                return !isValentinaMessageArchived(m, currentBrtDateStr, valentinaResetAt);
              }
              return true;
            });
          } else if (!showSystemInfo) {
            displayed = displayed.filter(
              (m) => !(m.author === "Sistema" || m.senderType === "system"),
            );
          }

          if (
            activeChat.id !== "valentina" &&
            loadingHistory &&
            history?.chatId !== activeChat.id &&
            displayed.length <= 1
          ) {
            return <ChatMessagesSkeleton />;
          }

          if (displayed.length === 0) {
            if (loadingHistory && activeChat.id !== "valentina") {
              return <ChatMessagesSkeleton />;
            }
            return (
              <div className="flex h-full flex-col items-center justify-center text-muted-foreground py-16 animate-fade-in">
                <Clock className="h-8 w-8 text-muted-foreground/30 mb-2" />
                <p className="text-xs">Nenhuma mensagem encontrada.</p>
              </div>
            );
          }

          // Parse "HH:MM" → minutos desde meia-noite
          const toMin = (t: string) => {
            const [h, m] = (t || "0:0").split(":").map(Number);
            return (h || 0) * 60 + (m || 0);
          };

          // ── Helper de Data por Período / Dia (Ex: 07/10/2026, 08/10/2026) no fuso de Brasília ──
          const extractRawMessageDateStr = (msg: (typeof displayed)[0] | null | undefined): string | null => {
            if (!msg) return null;
            if (msg.date && /^\d{2}\/\d{2}\/\d{4}$/.test(msg.date)) return msg.date;
            if (msg.sentAtISO) {
              try {
                const d = new Date(msg.sentAtISO);
                if (!isNaN(d.getTime())) {
                  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
                }
              } catch {
                // ignore
              }
            }
            if ((msg as any).sentAt) {
              try {
                const d = new Date((msg as any).sentAt);
                if (!isNaN(d.getTime())) {
                  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
                }
              } catch {
                // ignore
              }
            }
            return msg.date || null;
          };

          const getMessageDateStr = (msg: (typeof displayed)[0] | null | undefined): string | null => {
            if (!msg) return null;
            return extractRawMessageDateStr(msg);
          };

          const isSystemMsg = (msg: (typeof displayed)[0] | null | undefined): boolean =>
            Boolean(msg && (msg.author === "Sistema" || msg.senderType === "system"));

          const resolveMessageConnectionInfo = (msg: (typeof displayed)[0] | null | undefined) => {
            if (
              !msg ||
              !connectionsState.enabled ||
              activeChat.channel !== "whatsapp" ||
              activeChat.id === "valentina" ||
              isSystemMsg(msg) ||
              msg.isInternalNote ||
              msg.isWarning ||
              msg.id === "val_welcome" ||
              isSiteOriginMessage(msg)
            ) {
              return null;
            }

            const isForeign = Boolean(msg.conversationId && msg.conversationId !== activeChat.id);
            const effectiveConnId =
              msg.whatsappConnectionId ||
              (!isForeign ? activeChat.whatsappConnectionId || null : null);

            const matchedConn = effectiveConnId
              ? connectionsState.connections.find((c) => c.id === effectiveConnId)
              : connectionsState.connections.find((c) => c.corporate);

            const connName =
              msg.connectionName ||
              (effectiveConnId ? matchedConn?.name : "Empresa · histórico principal") ||
              "Empresa · histórico principal";

            const connPhone = msg.connectionPhone ?? matchedConn?.phone ?? null;

            const isCorporate =
              !effectiveConnId && connName === "Empresa · histórico principal";

            const rawProvider = isCorporate
              ? matchedConn?.provider ||
                (msg.provider === "meta" || msg.provider === "baileys"
                  ? msg.provider
                  : activeProvider) ||
                "meta"
              : msg.provider || matchedConn?.provider || "baileys";

            const providerLabel =
              rawProvider === "meta"
                ? "Meta"
                : rawProvider === "baileys"
                ? "Baileys"
                : "Interno";

            const key = effectiveConnId
              ? `conn:${effectiveConnId}`
              : !isCorporate
              ? `name:${connName}:${connPhone || ""}`
              : "corporate";

            const label = `${connName}${connPhone ? ` · ${connPhone}` : ""} · ${providerLabel}`;

            return {
              key,
              label,
              foreignConversationId: isForeign ? msg.conversationId || null : null,
            };
          };

          // Decide se duas mensagens adjacentes pertencem ao mesmo grupo visual
          const canLink = (
            a: (typeof displayed)[0],
            b: (typeof displayed)[0],
          ) => {
            const dateA = getMessageDateStr(a);
            const dateB = getMessageDateStr(b);
            if (dateA && dateB && dateA !== dateB) return false;
            if (isSiteOriginMessage(a) !== isSiteOriginMessage(b)) return false;
            const connA = showSystemInfo ? (resolveMessageConnectionInfo(a)?.key ?? null) : null;
            const connB = showSystemInfo ? (resolveMessageConnectionInfo(b)?.key ?? null) : null;
            if (connA !== connB) return false;
            return (
              a.side === b.side &&
              a.author === b.author &&
              !isSystemMsg(a) &&
              !isSystemMsg(b) &&
              a.id !== "val_welcome" &&
              b.id !== "val_welcome" &&
              !a.isWarning &&
              !b.isWarning &&
              !a.isInternalNote &&
              !b.isInternalNote &&
              !a.vtexProductPreview &&
              !b.vtexProductPreview &&
              !b.quotedMessageContent &&
              Math.abs(toMin(a.time) - toMin(b.time)) <= 3
            );
          };

          const channelBoundaries = computeChannelBoundaryMarkers(displayed, activeChat);
          let lastRenderedDate: string | null = null;
          const renderedDates = new Set<string>();
          let lastRenderedConnectionKey: string | null = null;

          return displayed.map((m, i) => {
            const prev = i > 0 ? displayed[i - 1] : null;
            const next = i < displayed.length - 1 ? displayed[i + 1] : null;
            const isSystem = isSystemMsg(m);
            const currDate = getMessageDateStr(m);
            const boundary = channelBoundaries[i];

            // Se for mensagem de sistema e a anterior imediata (no mesmo dia) também for de sistema,
            // ela já foi agrupada no primeiro ícone (?) da sequência.
            if (isSystem && prev && isSystemMsg(prev) && getMessageDateStr(prev) === currDate) {
              return null;
            }

            let systemGroup: Array<{ id: string; text: string; time: string }> | undefined;
            let systemAfterDivider = boundary?.afterDivider ?? null;
            if (isSystem) {
              systemGroup = [];
              for (let j = i; j < displayed.length; j++) {
                const candidate = displayed[j];
                if (!isSystemMsg(candidate)) break;
                if (getMessageDateStr(candidate) !== currDate) break;
                if (channelBoundaries[j]?.afterDivider) {
                  systemAfterDivider = channelBoundaries[j].afterDivider;
                }
                systemGroup.push({
                  id: candidate.clientMessageId || candidate.id || `sys-${j}`,
                  text: candidate.text,
                  time: candidate.time,
                });
              }
            }

            const prevLinked = prev ? canLink(prev, m) : false;
            const nextLinked = next ? canLink(m, next) : false;

            const isFirst = !prevLinked; // primeira do grupo
            const isLast  = !nextLinked; // última do grupo
            const isMe     = m.side === "out";
            const isExpanded = expandedMsgId === m.id;

            // Espaçamento: 3px dentro do grupo, compacto para anotações de sistema, 12px entre grupos, extra para avisos
            const gap = m.isWarning || (i > 0 && displayed[i - 1].isWarning)
              ? "mt-6"
              : isSystem && prev && isSystemMsg(prev)
              ? "mt-0.5"
              : isSystem
              ? "mt-1"
              : prevLinked
              ? "mt-[3px]"
              : i > 0
              ? "mt-3"
              : "";

            // ── Separador de Data por Período / Dia (Ex: 22/10/2026, 23/10/2026) — Único por dia ──
            const showDateSeparator = Boolean(
              currDate &&
              (!lastRenderedDate || currDate !== lastRenderedDate) &&
              !renderedDates.has(currDate)
            );
            if (currDate) {
              lastRenderedDate = currDate;
              renderedDates.add(currDate);
            }
            const dateLabel = showDateSeparator ? currDate : null;

            // ── Balão Centralizado de Conexão/Número (estilo Data: só exibe no início ou quando trocar de número) ──
            const connInfo = showSystemInfo ? resolveMessageConnectionInfo(m) : null;
            let connectionBanner: { label: string; foreignConversationId?: string | null } | null = null;
            if (connInfo) {
              if (connInfo.key !== lastRenderedConnectionKey) {
                connectionBanner = {
                  label: connInfo.label,
                  foreignConversationId: connInfo.foreignConversationId,
                };
                lastRenderedConnectionKey = connInfo.key;
              }
            }

            const quotedTarget = m.quotedMessageId ? messageMap.get(m.quotedMessageId) : null;
            const displayQuotedContent =
              (m.quotedMessageContent && !m.quotedMessageContent.startsWith("[LOCAL_MEDIA:")
                ? m.quotedMessageContent
                : quotedTarget?.text || m.quotedMessageContent) || null;
            const displayQuotedSender =
              m.quotedMessageSender ||
              (quotedTarget
                ? quotedTarget.side === "out"
                  ? "Você"
                  : quotedTarget.author || activeChat.name
                : "Mensagem");

            const isMatch = matches.length > 0 && matches[searchMatchIndex]?.id === m.id;
            const liveStatus = messageStatusOverrides[m.id];
            const effectiveStatus = liveStatus?.status || m.status;
            const effectiveError = liveStatus?.error ?? m.errorMessage;

            const deliveryNoticeCollapsed =
              effectiveStatus === "failed" &&
              (isMetaUndeliverableError(effectiveError) || isMetaExperimentError(effectiveError))
                ? displayed.slice(i + 1).some((later) => {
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
                    const laterStatus = laterOv?.status || later.status;
                    const laterErr = laterOv?.error ?? later.errorMessage;
                    if (["accepted", "delivered", "read"].includes(laterStatus || "")) {
                      return true;
                    }
                    if (laterStatus === "failed") {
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

            const foreignConversation = Boolean(m.conversationId && m.conversationId !== activeChat.id);
            const canUseUnsupportedReply =
              !foreignConversation &&
              activeChat.id !== "valentina" &&
              activeChat.queue !== "finalizados" &&
              isOwner &&
              !dealRequirement.pending &&
              !(
                activeChat.whatsappConnectionId &&
                connectionsState.connections.find((c) => c.id === activeChat.whatsappConnectionId)?.canSend !== true
              ) &&
              !(isMetaWhatsappChat && metaWindow !== null && !metaWindow.open);
            return (
              <ChatMessageBubble
                key={m.clientMessageId || m.id}
                m={m}
                prevLinked={prevLinked}
                nextLinked={nextLinked}
                isFirst={isFirst}
                isLast={isLast}
                gap={gap}
                dateLabel={dateLabel}
                connectionBanner={connectionBanner}
                isSiteOriginInWhatsapp={boundary?.isSiteOriginInWhatsapp ?? false}
                channelDividerBefore={boundary?.beforeDivider ?? null}
                channelDividerAfter={isSystem ? systemAfterDivider : boundary?.afterDivider ?? null}
                systemGroup={systemGroup}
                groupKnowledgeSources={
                  activeChat.id === "valentina" && !isMe && !isSystem && isLast && prevLinked
                    ? (() => {
                        const groupMsgs: (typeof displayed)[0][] = [];
                        let k = i;
                        while (k >= 0) {
                          groupMsgs.unshift(displayed[k]);
                          if (k > 0 && canLink(displayed[k - 1], displayed[k])) {
                            k--;
                          } else {
                            break;
                          }
                        }
                        const seenIds = new Set<string>();
                        const merged: NonNullable<typeof m.knowledgeSources> = [];
                        for (const gm of groupMsgs) {
                          if (Array.isArray(gm.knowledgeSources)) {
                            for (const src of gm.knowledgeSources) {
                              const key = src.id || `${src.kind}:${src.title}`;
                              if (!seenIds.has(key)) {
                                seenIds.add(key);
                                merged.push(src);
                              }
                            }
                          }
                        }
                        return merged.length > 0 ? merged : m.knowledgeSources;
                      })()
                    : m.knowledgeSources
                }
                isMe={isMe}
                isSystem={isSystem}
                isExpanded={isExpanded}
                isMatch={isMatch}
                displayQuotedContent={displayQuotedContent}
                displayQuotedSender={displayQuotedSender}
                quotedTargetId={m.quotedMessageId || quotedTarget?.id || null}
                activeChat={activeChat}
                aiPersona={aiPersona}
                tenant={tenant}
                operatorName={operatorProfile?.name || "Atendente"}
                metaTemplates={metaTemplates}
                metaTemplatesLoading={metaTemplatesLoading}
                deliveryNoticeCollapsed={deliveryNoticeCollapsed}
                onSendExperimentFallbackTemplate={isChatInteractionReadOnly ? undefined : handleSendMetaTemplate}
                onOpenMetaTemplatesModal={() => {
                  if (isLookupReadOnly) return;
                  if (isDealSelectionReadOnly) { toast.info(dealReadOnlyMessage); return; }
                  setShowMetaTemplateModal(true);
                  if (metaTemplates.length === 0 && !metaTemplatesLoading) {
                    void loadMetaTemplates();
                  }
                }}
                reactingMsgId={reactingMsgId}
                effectiveStatus={effectiveStatus}
                effectiveError={effectiveError}
                onOpenSourceConversation={(convId) => {
                  void openSourceConversation(convId).catch(() =>
                    toast.error("Conversa indisponível."),
                  );
                }}
                onReconcile={async (id, action, uncertain) => {
                  if (isLookupReadOnly) { toast.info("Modo somente leitura: ações indisponíveis neste atendimento."); return; }
                  if (isDealSelectionReadOnly) { toast.info(dealReadOnlyMessage); return; }
                  if (foreignConversation) { toast.info("Abra a conversa deste número para revisar o envio."); return; }
                  const resolvedClientMessageId = extractPendingClientMessageId(id, m.clientMessageId);
                  try {
                    const outcome = await reconcileOrRetryMessage({
                      messageId: id,
                      clientMessageId: m.clientMessageId,
                      action,
                      uncertain,
                      confirmPrompt: (prompt) => window.confirm(prompt),
                      callReconcileApi: async (payload) => {
                        const response = await fetch(`${BACKEND_URL}/api/chats/reconcile-message`, {
                          method: "POST",
                          credentials: "include",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify(payload),
                        });
                        const body = await response.json().catch(() => ({}));
                        return { status: response.status, ok: response.ok, body };
                      },
                      resendLocally: async (clientId) => {
                        const matchingIntent = localPending.find(
                          (row) => row.id === clientId && row.conversationId === activeChat.id,
                        );
                        const retryIntent = matchingIntent || {
                          id: clientId,
                          conversationId: activeChat.id,
                          tenantId: tenant,
                        };
                        const retryQuoted =
                          matchingIntent?.quoted ??
                          (m.quotedMessageId
                            ? {
                                id: m.quotedMessageId,
                                sender: m.quotedMessageSender || "",
                                content: m.quotedMessageContent || "",
                              }
                            : null);
                        return sendMessage(
                          matchingIntent ? matchingIntent.text : m.text,
                          false,
                          matchingIntent?.attachments,
                          retryQuoted,
                          undefined,
                          retryIntent,
                        );
                      },
                    });

                    if (outcome.outcome === "cancelled") return;
                    if (outcome.outcome === "local_resend_failed") return;

                    if (outcome.outcome === "not_found_on_server_for_confirm") {
                      toast.error(outcome.error);
                      return;
                    }

                    if (outcome.outcome === "error") {
                      toast.error(outcome.error);
                      return;
                    }

                    if (resolvedClientMessageId) {
                      await removeBrowserIntent(resolvedClientMessageId);
                      setLocalPending((rows) =>
                        rows.filter((row) => row.id !== resolvedClientMessageId),
                      );
                    }

                    if (outcome.outcome === "resent_locally") {
                      toast.success("Mensagem reenviada com sucesso.");
                      return;
                    }

                    if (isOptimisticPendingMessageId(id)) {
                      dismissPendingMessage(activeChat.id, id);
                    }
                    toast.success(
                      action === "confirm_sent"
                        ? "Confirmação registrada."
                        : "Resultado do reenvio atualizado.",
                    );
                    window.dispatchEvent(new Event("chat:reconnected"));
                  } catch (error) {
                    const rawMessage =
                      error instanceof Error ? error.message : "Não foi possível reconciliar.";
                    toast.error(formatMetaErrorMessagePt(rawMessage) || rawMessage);
                  }
                }}
                onBubbleClick={handleBubbleClick}
                onMessageContextMenu={handleMessageContextMenu}
                onScrollToQuoted={handleScrollToQuoted}
                onSetReactingMsgId={(id) => { if (isLookupReadOnly) { toast.info("Modo somente leitura: ações indisponíveis neste atendimento."); return; } if (isDealSelectionReadOnly) { toast.info(dealReadOnlyMessage); return; } if (foreignConversation) { toast.info("Abra a conversa deste número para reagir."); return; } setReactingMsgId(id); }}
                onSetMarkingEvidenceMsg={(message) => { if (isLookupReadOnly) { toast.info("Modo somente leitura: ações indisponíveis neste atendimento."); return; } if (isDealSelectionReadOnly) { toast.info(dealReadOnlyMessage); return; } if (foreignConversation) { toast.info("Abra a conversa de origem para marcar a evidência."); return; } setMarkingEvidenceMsg(message); }}
                onSetReplyingTo={(message) => { if (isLookupReadOnly) { toast.info("Modo somente leitura: ações indisponíveis neste atendimento."); return; } if (isDealSelectionReadOnly) { toast.info(dealReadOnlyMessage); return; } if (foreignConversation) { toast.info("Abra a conversa deste número para citar a mensagem."); return; } setReplyingTo(message); }}
                onToggleReaction={(chatId, msgId, emoji) => { if (!isChatInteractionReadOnly && !foreignConversation) handleToggleReactionCallback(chatId, msgId, emoji); }}
                onMediaClick={handleMediaClick}
                onSaveSticker={handleSaveSticker}
                onOpenWarningChat={handleOpenWarningChat}
                onAcknowledgeWhisper={acknowledgeWhisper}
                onSendWelcomeSuggestion={isChatInteractionReadOnly ? undefined : handleSendWelcomeSuggestion}
                onUseSuggestedReply={!isChatInteractionReadOnly && canUseUnsupportedReply ? handleApplyUnsupportedReply : undefined}
                interactionReadOnly={isChatInteractionReadOnly}
              />
            );
          });
        })()}

        {localPending.filter((item) => item.conversationId === activeChat.id).length > 0 && (
          <div className="m-3 rounded-xl border border-amber-500/40 p-3 text-xs space-y-2">
            <p>
              Envios preservados neste navegador. Confira o histórico antes de recuperar uma
              tentativa sem confirmação.
            </p>
            {localPending
              .filter((item) => item.conversationId === activeChat.id)
              .map((item) => (
                <div key={item.id} className="flex items-center gap-2">
                  <span className="truncate flex-1">{item.text || "Anexo pendente"}</span>
                  {item.isInternal && item.noteScope !== "general" && dealContext.data?.currentDeal && item.expectedContextVersion !== dealContext.data.version && <button className="underline text-primary" onClick={async () => {
                    if (isQueueProcessingRef.current || !dealContext.data) return;
                    const reviewed = { ...item, expectedContextVersion: dealContext.data.version };
                    await saveBrowserIntent(reviewed);
                    setLocalPending(rows => rows.map(row => row.id === item.id ? reviewed : row));
                    sendQueueRef.current.push(reviewed);
                    void processSendQueue();
                  }}>Enviar para: {dealContext.data.currentDeal.title}</button>}
                  <button
                    className="underline"
                    onClick={() => {
                      if (isQueueProcessingRef.current) return;
                      sendQueueRef.current.push(item);
                      void processSendQueue();
                    }}
                  >
                    Recuperar envio
                  </button>
                  <button
                    className="underline"
                    onClick={async () => {
                      await removeBrowserIntent(item.id);
                      setLocalPending((rows) => rows.filter((row) => row.id !== item.id));
                      dismissPendingMessage(activeChat.id, item.id);
                    }}
                  >
                    Descartar
                  </button>
                </div>
              ))}
          </div>
        )}

        {/* Árvore Agêntica de Pensamento e Ações em Tempo Real (Estilo Antigravity) */}
        <AnimatePresence>
          {activeChat.id === "valentina" && isValentinaTyping && valentinaThoughtTrace && (
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.25 }}
              className="flex items-start gap-2.5 my-2.5 w-full"
            >
              <AiAvatar
                tenantId={tenant}
                className="h-7 w-7 rounded-full border border-border shrink-0 shadow-soft mt-0.5"
              />
              <div className="flex-1 min-w-0">
                <AgenticThoughtTrace
                  trace={valentinaThoughtTrace}
                  mode="live"
                  onStepReveal={() => {
                    if (shouldStickToBottomRef.current) {
                      scrollToBottom(false);
                    }
                  }}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Indicador do Cliente Digitando / Gravando Áudio */}
        <AnimatePresence>
          {activeTyping && (
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.2 }}
              className="flex items-end gap-2 my-2.5 w-full"
            >
              {activeChat.avatar ? (
                <img
                  src={activeChat.avatar}
                  alt=""
                  className="h-7 w-7 shrink-0 rounded-full object-cover border border-border"
                />
              ) : (
                <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-bold text-primary bg-primary/10 border border-primary/20">
                  {activeChat.initials || "U"}
                </div>
              )}
              <div className="rounded-2xl rounded-bl-[5px] bg-primary-soft border border-primary/20 px-4 py-2 text-xs font-bold text-primary shadow-soft flex items-center gap-2">
                {activeTyping.status === "recording" ? (
                  <>
                    <Mic className="h-3.5 w-3.5 text-red-500 animate-pulse" />
                    <span>gravando áudio...</span>
                  </>
                ) : (
                  <>
                    <span>digitando</span>
                    <motion.span
                      animate={{ opacity: [0.3, 1, 0.3] }}
                      transition={{ duration: 1.2, repeat: Infinity }}
                    >
                      ...
                    </motion.span>
                  </>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div ref={messagesEndRef} className="h-2 md:h-0 shrink-0" />
      </div>

      {/* Message Composer */}
      {activeChat.queue !== "finalizados" ? (
        <div
          ref={composerRef}
          className="block px-2.5 pb-2.5 md:px-5 md:pb-5 shrink-0"
        >
          {/* ── BLOQUEIO: usuário exclusivo Baileys visualizando conversa no WhatsApp Oficial ── */}
          {isDedicatedMetaBlocked ? (
            <div className="mx-auto max-w-2xl space-y-2.5">
              {showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs md:text-sm text-foreground"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <Smartphone className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-foreground">
                      Envio bloqueado pelo WhatsApp Oficial
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Seu usuário opera exclusivamente pelo seu WhatsApp dedicado
                      {dedicatedConnection?.name ? ` (${dedicatedConnection.name})` : ""}. Clique ao lado para continuar este atendimento no seu número.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={openingDedicatedFromMeta}
                    onClick={async () => {
                      if (!connectionsState.dedicatedConnectionId) return;
                      setOpeningDedicatedFromMeta(true);
                      try {
                        const prepared = await whatsappConnectionAction({
                          action: "prepare",
                          sourceConversationId: activeChat.id,
                          expectedVersion: activeChat.version ?? 1,
                          connectionId: connectionsState.dedicatedConnectionId,
                          allowDisconnectedOwner: true,
                        });
                        await refreshConversations(prepared.conversationId);
                        setActiveQueue(prepared.queueState === "meus" ? "meus" : "todos");
                        setSelectedChatId(prepared.conversationId);
                        toast.success(
                          `Conversa aberta no seu WhatsApp dedicado${dedicatedConnection?.name ? ` (${dedicatedConnection.name})` : ""}.`,
                        );
                      } catch (err) {
                        toast.error(
                          err instanceof Error
                            ? err.message
                            : "Não foi possível abrir a conversa no seu WhatsApp dedicado.",
                        );
                      } finally {
                        setOpeningDedicatedFromMeta(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer disabled:opacity-60"
                  >
                    {openingDedicatedFromMeta ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Smartphone className="h-3.5 w-3.5" />
                    )}
                    <span>Continuar no meu WhatsApp</span>
                  </button>
                  {canSendInternalNotes && activeChat.id !== "valentina" && (
                    <button
                      type="button"
                      data-chat-annotation-trigger="dedicated-meta-blocked"
                      onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0 ${
                        showInlineAnnotationComposer
                          ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                      }`}
                    >
                      <Lock className="h-3.5 w-3.5 text-amber-500" />
                      <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : activeChat.whatsappConnectionId && connectionsState.connections.find(c => c.id === activeChat.whatsappConnectionId)?.canSend !== true ? (
            <div className="mx-auto max-w-2xl space-y-2.5">
              {showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}
              <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
                <span>Este número está disponível somente para visualização. Seu grupo não tem permissão para enviar mensagens por ele.</span>
                {canSendInternalNotes && activeChat.id !== "valentina" && (
                  <button
                    type="button"
                    data-chat-annotation-trigger="readonly-connection"
                    onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0 ${
                      showInlineAnnotationComposer
                        ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                        : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5 text-amber-500" />
                    <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                  </button>
                )}
              </div>
            </div>
          ) : !isLookupReadOnly && dealRequirement.pending ? (
            <ConversationDealRequirement
              conversationId={activeChat.id}
              contactId={activeChat.contactId}
              customerName={activeChat.name}
              error={dealRequirement.error}
              selectionRequired={dealRequirement.currentRequired}
              minimized={isDealHubMinimized}
              onMinimizedChange={setIsDealHubMinimized}
              onRequestFinish={canFinishActiveChat ? () => setShowFinishConfirmModal(true) : undefined}
            />
          ) : !isOwner && activeChat.operatorId ? (
            <div className="mx-auto max-w-2xl space-y-2.5">
              {!isLookupReadOnly && showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}
              <div className="rounded-xl border border-border/80 border-l-[6px] border-l-primary bg-card p-3.5 md:p-5 shadow-xs">
                <div className="flex items-start gap-2.5 md:gap-3.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    {isLookupReadOnly ? <Eye className="h-4.5 w-4.5" /> : <Lock className="h-4.5 w-4.5" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-foreground">
                      {isLookupReadOnly
                        ? `Atendimento com ${ownerOperator?.name ?? "outro operador"} (Somente Leitura)`
                        : `Atendimento com ${ownerOperator?.name ?? "outro operador"}`}
                    </h4>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {isLookupReadOnly
                        ? `Este atendimento está em andamento com ${ownerOperator?.name ?? "outro operador"}. Você abriu esta conversa apenas para consulta e não pode responder ou executar ações.`
                        : `Este atendimento está sob responsabilidade de ${ownerOperator?.name ?? "outro operador"}. Somente o operador responsável pode responder mensagens nesta conversa.`}
                    </p>
                  </div>
                </div>
                {!isLookupReadOnly && (canOverride || (canSendInternalNotes && activeChat.id !== "valentina")) && (
                  <div className="mt-3 grid grid-cols-2 gap-2 md:pl-[42px] md:flex md:flex-wrap md:items-center md:gap-3 [&>button:first-child:nth-last-child(3)]:max-md:col-span-2 [&>button:only-child]:max-md:col-span-2">
                    {canOverride && (
                      <button
                        type="button"
                        disabled={choosingWhatsappNumber}
                        onClick={() => captureChat(activeChat.id)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 max-md:bg-primary max-md:text-primary-foreground max-md:border-primary px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <UserCheck className="h-3.5 w-3.5 shrink-0 text-primary max-md:text-primary-foreground" />
                        <span>Assumir Atendimento</span>
                      </button>
                    )}
                    {canSendInternalNotes && activeChat.id !== "valentina" && (
                      <button
                        type="button"
                        data-chat-annotation-trigger="other-operator"
                        onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                          showInlineAnnotationComposer
                            ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                            : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                        }`}
                      >
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                      </button>
                    )}
                    {canTransfer && canOverride && (
                      <button
                        type="button"
                        onClick={() => setShowTransferModal(true)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>Transferir Atendimento</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : !activeChat.operatorId && activeChat.queue !== "automacao" ? (
            /* ── BLOQUEIO: fila de espera ── */
            <div className="mx-auto max-w-2xl space-y-2.5">
              {!isLookupReadOnly && showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}
              <div className="rounded-xl border border-border/80 border-l-[6px] border-l-primary bg-card p-3.5 md:p-5 shadow-xs">
                <div className="flex items-start gap-2.5 md:gap-3.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    {isLookupReadOnly ? <Eye className="h-4.5 w-4.5" /> : <Clock className="h-4.5 w-4.5" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-foreground">
                      {isLookupReadOnly
                        ? "Cliente aguardando na fila de espera (Somente Leitura)"
                        : "Cliente aguardando na fila de espera"}
                    </h4>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {isLookupReadOnly
                        ? "Este atendimento está na fila de espera. Você abriu esta conversa apenas para consulta e não pode capturar, responder ou transferir."
                        : "Este atendimento está na fila aguardando atribuição. Capture o atendimento para começar a responder o cliente ou direcione-o para outro operador."}
                    </p>
                  </div>
                </div>
                {!isLookupReadOnly && (
                  <div className="mt-3 grid grid-cols-2 gap-2 md:pl-[42px] md:flex md:flex-wrap md:items-center md:gap-3 [&>button:first-child:nth-last-child(3)]:max-md:col-span-2 [&>button:only-child]:max-md:col-span-2">
                    {canCapture && (
                      <button
                        type="button"
                        disabled={choosingWhatsappNumber}
                        onClick={() => captureChat(activeChat.id)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 max-md:bg-primary max-md:text-primary-foreground max-md:border-primary px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <UserCheck className="h-3.5 w-3.5 shrink-0 text-primary max-md:text-primary-foreground" />
                        <span>Capturar Atendimento</span>
                      </button>
                    )}
                    {canSendInternalNotes && activeChat.id !== "valentina" && (
                      <button
                        type="button"
                        data-chat-annotation-trigger="fila"
                        onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                          showInlineAnnotationComposer
                            ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                            : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                        }`}
                      >
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                      </button>
                    )}
                    {canTransfer && (
                      <button
                        type="button"
                        onClick={() => setShowTransferModal(true)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>Direcionar Atendimento</span>
                      </button>
                    )}
                    {canFinishActiveChat && (
                      <button
                        type="button"
                        onClick={() => setShowFinishConfirmModal(true)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <CheckCircle className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>Finalizar Atendimento</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : activeChat.queue === "automacao" ? (
            /* ── BLOQUEIO: automação ── */
            <div className="mx-auto max-w-2xl space-y-2.5">
              {!isLookupReadOnly && showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}
              <div className="rounded-xl border border-border/80 border-l-[6px] border-l-primary bg-card p-3.5 md:p-5 shadow-xs">
                <div className="flex items-start gap-2.5 md:gap-3.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    {isLookupReadOnly ? <Eye className="h-4.5 w-4.5" /> : <Bot className="h-4.5 w-4.5" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-foreground">
                      {isLookupReadOnly
                        ? `Com ${aiPersona.name} (I.A) — Somente Leitura`
                        : `Com ${aiPersona.name} (I.A)`}
                    </h4>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {isLookupReadOnly
                        ? `${aiPersona.name} está conduzindo o atendimento inicial deste cliente. Você abriu esta conversa apenas para consulta e não pode assumir, responder ou transferir.`
                        : `${aiPersona.name} está conduzindo o atendimento inicial deste cliente. Você pode assumir a qualquer momento para continuar o atendimento de forma humana.`}
                    </p>
                  </div>
                </div>
                {!isLookupReadOnly && (
                  <div className="mt-3 grid grid-cols-2 gap-2 md:pl-[42px] md:flex md:flex-wrap md:items-center md:gap-3 [&>button:first-child:nth-last-child(3)]:max-md:col-span-2 [&>button:only-child]:max-md:col-span-2">
                    {canCapture && (
                      <button
                        type="button"
                        disabled={choosingWhatsappNumber}
                        onClick={() => captureChat(activeChat.id)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 max-md:bg-primary max-md:text-primary-foreground max-md:border-primary px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <UserCheck className="h-3.5 w-3.5 shrink-0 text-primary max-md:text-primary-foreground" />
                        <span>Assumir Atendimento</span>
                      </button>
                    )}
                    {canSendInternalNotes && activeChat.id !== "valentina" && (
                      <button
                        type="button"
                        data-chat-annotation-trigger="automacao"
                        onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                          showInlineAnnotationComposer
                            ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                            : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                        }`}
                      >
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                      </button>
                    )}
                    {canTransfer && (
                      <button
                        type="button"
                        onClick={() => setShowTransferModal(true)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>Transferir Atendimento</span>
                      </button>
                    )}
                    {canFinishActiveChat && (
                      <button
                        type="button"
                        onClick={() => setShowFinishConfirmModal(true)}
                        className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                      >
                        <CheckCircle className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>Finalizar Atendimento</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : isMetaWhatsappChat &&
            metaWindow !== null &&
            !metaWindow.open ? (
            /* ── BLOQUEIO: fora da janela de 24 horas da Meta ── */
            <div className="mx-auto max-w-2xl space-y-2.5">
              {activeChat.id !== "valentina" && (
                <ConversationDealContext
                  conversationId={activeChat.id}
                  hideWhenSelected={false}
                  onSelected={(version) => {
                    draftContextVersion.current = version;
                  }}
                />
              )}

              <MetaTemplateSelectModal
                isOpen={showMetaTemplateModal}
                onClose={() => setShowMetaTemplateModal(false)}
                templates={metaTemplates}
                customGroups={metaTemplateCustomGroups}
                customerName={activeChat?.name || "Cliente"}
                operatorName={operatorProfile?.name || "Atendente"}
                onSend={handleSendMetaTemplate}
                loading={metaTemplatesLoading}
                inline={true}
                stageFilterActive={metaTemplatesStageFiltered}
                activeDealLabel={dealContext.data?.currentDeal?.title || null}
              />

              {showInlineAnnotationComposer && canSendInternalNotes && activeChat.id !== "valentina" && (
                <InlineChatNoteComposer
                  conversationId={activeChat.id}
                  onClose={() => setShowInlineAnnotationComposer(false)}
                />
              )}

              {showClosedWindowTaskComposer && canManageTags && activeChat.id !== "valentina" && (
                <InlineChatTaskComposer
                  conversationId={activeChat.id}
                  tags={activeChat.tags}
                  onUpdateTags={updateTags}
                />
              )}

              <div className="rounded-xl border border-border/80 border-l-[6px] border-l-primary bg-card p-3.5 md:p-5 shadow-xs">
                <div className="flex items-start gap-2.5 md:gap-3.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Clock className="h-4.5 w-4.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-foreground">
                      Janela de 24 horas encerrada
                    </h4>
                    <p className="mt-0.5 md:mt-1 text-[11px] md:text-xs leading-relaxed text-muted-foreground">
                      O prazo de 24 horas desde a última interação do cliente expirou (ou a conversa ainda não foi iniciada). Envie um template aprovado pela Meta para iniciar ou retomar o atendimento.
                    </p>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 md:pl-[42px] md:flex md:flex-wrap md:items-center md:gap-3 [&>button:first-child:nth-last-child(3)]:max-md:col-span-2 [&>button:only-child]:max-md:col-span-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!showMetaTemplateModal && !ensureActiveDealBeforeOutbound()) {
                        return;
                      }
                      const next = !showMetaTemplateModal;
                      if (next) {
                        setShowClosedWindowTaskComposer(false);
                        setShowInlineAnnotationComposer(false);
                      }
                      setShowMetaTemplateModal(next);
                      if (next) void loadMetaTemplates();
                    }}
                    className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-1.5 md:gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 max-md:bg-primary max-md:text-primary-foreground max-md:border-primary px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                  >
                    <LayoutTemplate className="h-3.5 w-3.5 shrink-0 text-primary max-md:text-primary-foreground" />
                    <span>
                      {showMetaTemplateModal ? "Fechar Templates" : "Enviar Template"}
                    </span>
                  </button>
                  {canSendInternalNotes && activeChat.id !== "valentina" && (
                    <button
                      type="button"
                      data-chat-annotation-trigger="meta-24h-closed"
                      onClick={() => {
                        const next = !showInlineAnnotationComposer;
                        if (next) {
                          setShowMetaTemplateModal(false);
                          setShowClosedWindowTaskComposer(false);
                        }
                        setShowInlineAnnotationComposer(next);
                      }}
                      className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-1.5 md:gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                        showInlineAnnotationComposer
                          ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                      }`}
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span>
                        {showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}
                      </span>
                    </button>
                  )}
                  {canManageTags && activeChat.id !== "valentina" && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !showClosedWindowTaskComposer;
                        if (next) {
                          setShowMetaTemplateModal(false);
                          setShowInlineAnnotationComposer(false);
                          void dealContext.refresh();
                        }
                        setShowClosedWindowTaskComposer(next);
                      }}
                      className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-1.5 md:gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                        showClosedWindowTaskComposer
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 text-foreground"
                      }`}
                    >
                      <ListTodo className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>
                        {showClosedWindowTaskComposer ? "Fechar Tarefas" : "Tarefas"}
                      </span>
                    </button>
                  )}
                  {canTransfer && (
                    <button
                      type="button"
                      onClick={() => setShowTransferModal(true)}
                      className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-1.5 md:gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>Transferir Atendimento</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* ── COMPOSER NORMAL: sou o dono ── */
            <div className="relative rounded-3xl border border-white/60 dark:border-white/10 bg-white/70 dark:bg-card/65 backdrop-blur-xl shadow-lg p-3 md:p-3.5 transition-all duration-200">
              {/* Drag overlay */}
              {isDragging && (
                <div className="absolute inset-0 z-50 flex flex-col items-center justify-center rounded-3xl bg-primary/10 border-2 border-dashed border-primary pointer-events-none backdrop-blur-xs">
                  <Paperclip className="h-10 w-10 text-primary mb-2 animate-bounce" />
                  <p className="text-sm font-bold text-primary">Solte os arquivos aqui</p>
                </div>
              )}

              {/* ── 1a. Aviso de Chat do Site + atalho direto para abrir conversa no WhatsApp ── */}
              {isSiteChat && msgMode === "client" && (
                <div className="mb-2.5 rounded-xl border border-sky-500/25 bg-sky-500/8 dark:bg-sky-500/12 px-3.5 py-2 text-xs backdrop-blur-xs shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <SiteLogo className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                      <span>
                        Conversa do <strong className="text-foreground">Chat do Site</strong> — entrega somente texto no widget (templates Meta são exclusivos do WhatsApp).
                      </span>
                    </div>
                    {activeChat.contactId && (activeChat.phone || "").replace(/\D/g, "").length >= 8 && (
                      <button
                        type="button"
                        disabled={openingWhatsappFromSite}
                        onClick={() => void handleOpenWhatsappFromSiteChat()}
                        className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {openingWhatsappFromSite ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <WhatsappLogo className="h-3 w-3" />
                        )}
                        <span>Abrir no WhatsApp</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* ── 1b. Alerta de WhatsApp pessoal/dedicado desconectado ── */}
              {isActivePersonalDisconnected && msgMode === "client" && (
                <div
                  role="alert"
                  className="mb-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200 backdrop-blur-xs shadow-2xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>
                        {connectionsState.dedicatedRoutingEnabled ? (
                          <>
                            Seu WhatsApp dedicado{" "}
                            <strong className="font-bold">
                              {activePersonalConnection?.name || "pessoal"}
                            </strong>{" "}
                            está desconectado. Reconecte o QR Code pelo ícone de celular no topo do
                            chat (ou em <strong className="font-semibold">Configurações → WhatsApp</strong>) para
                            enviar mensagens (este atendimento não será desviado para a API Oficial).
                          </>
                        ) : (
                          <>
                            Seu WhatsApp{" "}
                            <strong className="font-bold">
                              {activePersonalConnection?.name || "pessoal"}
                            </strong>{" "}
                            está desconectado. Clique no ícone de celular no topo do chat para
                            reconectar via QR Code ou alterne para o WhatsApp da empresa.
                          </>
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* ── 1. Aviso de Janela Meta 24h (Posicionado no topo para perfeita simetria — oculto no chat interno de Fagner/Valentina) ── */}
              {isMetaWhatsappChat &&
                msgMode === "client" && (
                  <div data-tour="meta.window" className="mb-2.5 rounded-xl border border-primary/20 bg-primary/5 dark:bg-primary/10 px-3.5 py-2 text-xs backdrop-blur-xs shadow-2xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <Clock className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>
                          {metaWindow === null
                            ? "Consultando janela de atendimento da Meta..."
                            : metaWindow.open
                              ? `Janela Meta ativa até ${new Date(metaWindow.expiresAt!).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}. Mensagens livres permitidas.`
                              : "Janela de 24 horas encerrada. Para continuar, envie um template aprovado."}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (showMetaTemplateModal) {
                            setShowMetaTemplateModal(false);
                            return;
                          }
                          if (!ensureActiveDealBeforeOutbound()) return;
                          setIsCatalogOpen(false);
                          setShowValentinaModal(false);
                          setShowMetaTemplateModal(true);
                          void loadMetaTemplates();
                        }}
                        className="font-semibold text-primary hover:underline cursor-pointer text-xs"
                      >
                        {showMetaTemplateModal ? "Fechar Templates" : "Templates Meta"}
                      </button>
                    </div>
                  </div>
                )}

              {/* ── 2. Seletor de Categorias / Modos (Enviar Mensagem vs Fagner/Valentina vs Nota vs Catálogo vs Templates Meta) ── */}
              {activeChat.id !== "valentina" && (
                <div
                  className={
                    (!dealContext.data?.hasCurrentDeal &&
                      !dealContext.data?.gracePeriodActive &&
                      dealContext.data) ||
                    trainingStepId === "chat.deal-context"
                      ? "mb-2"
                      : ""
                  }
                >
                  <ConversationDealContext
                    conversationId={activeChat.id}
                    hideWhenSelected={trainingStepId !== "chat.deal-context"}
                    onSelected={(version) => {
                      draftContextVersion.current = version;
                    }}
                  />
                  {msgMode === "internal" &&
                    dealContext.data &&
                    !dealContext.data.hasCurrentDeal &&
                    !dealContext.data.gracePeriodActive && (
                      <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={noteScope === "general"}
                          onChange={(event) =>
                            setNoteScope(event.target.checked ? "general" : "current")
                          }
                        />
                        Permitir salvar sem card atual (vínculo pendente)
                      </label>
                    )}
                </div>
              )}
              <div className="flex flex-nowrap md:flex-wrap items-center gap-1.5 md:gap-3 pl-0.5 md:pl-1 mb-2 text-[11px] font-bold select-none overflow-x-auto scrollbar-none">
                <button
                  type="button"
                  onClick={() => {
                    setMsgMode("client");
                    setIsCatalogOpen(false);
                    setShowMetaTemplateModal(false);
                    setShowValentinaModal(false);
                    focusInput();
                  }}
                  className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap inline-flex items-center transition cursor-pointer ${
                    !isCatalogOpen && !showMetaTemplateModal && !showValentinaModal && msgMode === "client"
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Enviar Mensagem
                </button>
                <button
                  type="button"
                  data-tour="inline.open" onClick={() => {
                    const next = !showValentinaModal;
                    setIsCatalogOpen(false);
                    setShowMetaTemplateModal(false);
                    setShowValentinaModal(next);
                  }}
                  className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1.5 ${
                    showValentinaModal
                      ? "border-primary text-primary font-extrabold"
                      : "border-transparent text-primary hover:opacity-85"
                  }`}
                >
                  <AiAvatar
                    tenantId={tenant}
                    className="h-3.5 w-3.5 rounded-full border border-primary/30"
                  />
                  <span>{aiPersona.name}</span>
                </button>
                {canSendInternalNotes && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!await openInternalNote()) return;
                      setIsCatalogOpen(false);
                      setShowMetaTemplateModal(false);
                      setShowValentinaModal(false);
                      focusInput();
                    }}
                    className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1 ${
                      !isCatalogOpen && !showMetaTemplateModal && !showValentinaModal && msgMode === "internal"
                        ? "border-primary text-primary font-bold"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Lock className="h-3 w-3 text-primary" />
                    <span>Nota Interna</span>
                  </button>
                )}
                {canManageTags && activeChat.id !== "valentina" && (
                  <button
                    type="button"
                    data-chat-task-tab="true"
                    onClick={() => {
                      setMsgMode("task");
                      setIsCatalogOpen(false);
                      setShowMetaTemplateModal(false);
                      setShowValentinaModal(false);
                      void dealContext.refresh();
                    }}
                    className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1 ${
                      !isCatalogOpen && !showMetaTemplateModal && !showValentinaModal && msgMode === "task"
                        ? "border-primary text-primary font-bold"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <ListTodo className="h-3 w-3 text-primary" />
                    <span>Tarefas</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowMetaTemplateModal(false);
                    setShowValentinaModal(false);
                    setIsCatalogOpen((v) => !v);
                  }}
                  className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1 ${
                    isCatalogOpen
                      ? "border-primary text-primary font-extrabold"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Package className="h-3 w-3" />
                  <span>{tenant === "tecfag" ? "Catálogo" : "Válvulas"}</span>
                </button>
                {isMetaWhatsappChat && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!showMetaTemplateModal && !ensureActiveDealBeforeOutbound()) {
                        return;
                      }
                      const next = !showMetaTemplateModal;
                      setIsCatalogOpen(false);
                      setShowValentinaModal(false);
                      setShowMetaTemplateModal(next);
                      if (next) void loadMetaTemplates();
                    }}
                    className={`min-h-9 md:min-h-0 px-2.5 md:px-1 py-1.5 md:py-0 md:pb-1 border-b-2 shrink-0 whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1 ${
                      showMetaTemplateModal
                        ? "border-primary text-primary font-extrabold"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <LayoutTemplate className="h-3 w-3" />
                    <span>Templates Meta</span>
                  </button>
                )}
              </div>

              {/* Painel Expansível do Assistente Fagner / Valentina (extensão inline do campo de escrita) */}
              <ValentinaAssistantModal
                isOpen={showValentinaModal}
                onClose={() => setShowValentinaModal(false)}
                conversationId={activeChat?.id || ""}
                contactName={activeChat?.name}
                currentDraftText={text}
                recentMessages={activeChat?.messages}
                tenantId={tenant}
                operatorName={operatorProfile?.name || "Vendedor"}
                onApplyText={handleApplyValentinaText}
                inline={true}
              />

              {/* Painel Expansível de Templates Meta (expande a partir do campo de mensagem sem ofuscar a tela) */}
              {isMetaWhatsappChat && (
                <MetaTemplateSelectModal
                  isOpen={showMetaTemplateModal}
                  onClose={() => setShowMetaTemplateModal(false)}
                  templates={metaTemplates}
                  customGroups={metaTemplateCustomGroups}
                  customerName={activeChat?.name || "Cliente"}
                  operatorName={operatorProfile?.name || "Atendente"}
                  onSend={handleSendMetaTemplate}
                  loading={metaTemplatesLoading}
                  inline={true}
                  stageFilterActive={metaTemplatesStageFiltered}
                  activeDealLabel={dealContext.data?.currentDeal?.title || null}
                />
              )}

              {isCatalogOpen ? (
                <ProductCatalogPicker
                  tenantId={tenant}
                  onAttachFiles={handleAttachCatalogFiles}
                  onClose={() => setIsCatalogOpen(false)}
                />
              ) : msgMode === "task" && canManageTags && activeChat.id !== "valentina" ? (
                <InlineChatTaskComposer
                  conversationId={activeChat.id}
                  tags={activeChat.tags}
                  onUpdateTags={updateTags}
                />
              ) : (
                <>
                  {/* Audio preview panel */}
                  {recordingState === "preview" && audioUrl && (
                    <div className="flex items-center gap-3 mb-3 px-1 animate-in slide-in-from-bottom-2 duration-200">
                      <div className="flex-1">
                        <AudioBubble src={audioUrl} fileName="Áudio gravado" isMe={true} />
                      </div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="Descartar gravação de áudio"
                            onClick={discardRecording}
                            className="grid h-10 w-10 md:h-9 md:w-9 shrink-0 place-items-center rounded-xl border border-border bg-card text-muted-foreground hover:text-destructive hover:border-destructive transition cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top">Descartar gravação</TooltipContent>
                      </Tooltip>
                    </div>
                  )}

                  {/* Attachment Previews */}
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2 px-1">
                      {attachments.map((file, i) => (
                        <div
                          key={i}
                          className="relative group flex items-center gap-2 rounded-xl border border-border bg-muted/60 px-3 py-2 max-w-[200px]"
                        >
                          {/* Image preview thumbnail */}
                          {file.type.startsWith("image/") && attachmentPreviewUrls[i] ? (
                            <div className="h-10 w-10 shrink-0 rounded-lg overflow-hidden bg-black/5">
                              <img
                                src={attachmentPreviewUrls[i]}
                                alt={file.name}
                                className="h-full w-full object-cover"
                              />
                            </div>
                          ) : (
                            <div
                              className={`h-9 w-9 shrink-0 grid place-items-center rounded-lg ${getFileColor(file)}`}
                            >
                              {getFileIcon(file)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-[11px] font-semibold text-foreground max-w-[100px]">
                              {file.name}
                            </p>
                            <p className="text-[10px] text-muted-foreground">
                              {formatBytes(file.size)}
                            </p>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remover anexo ${file.name}`}
                            onClick={() => removeAttachment(i)}
                            className="absolute -top-1.5 -right-1.5 h-6 w-6 md:h-4.5 md:w-4.5 grid place-items-center rounded-full bg-destructive text-white opacity-100 md:opacity-0 md:group-hover:opacity-100 transition shadow-sm cursor-pointer"
                          >
                            <X className="h-3 w-3 md:h-2.5 md:w-2.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Reply preview panel */}
                  {replyingTo && (
                    <div className="flex items-center justify-between gap-3 mb-2 rounded-xl bg-muted/60 border border-border px-3.5 py-2 text-xs leading-relaxed animate-in slide-in-from-bottom-2 duration-150 border-l-4 border-l-primary">
                      <QuotedMessagePreview
                        sender={replyingTo.author}
                        content={replyingTo.text}
                        variant="composer"
                      />
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="Cancelar resposta citada"
                            onClick={() => setReplyingTo(null)}
                            className="grid h-9 w-9 md:h-auto md:w-auto place-items-center p-1 rounded-full hover:bg-muted text-muted-foreground transition shrink-0 cursor-pointer"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top">Cancelar resposta</TooltipContent>
                      </Tooltip>
                    </div>
                  )}

                  {/* Input container com acabamento glassmorphic translúcido */}
                  <div
                    className={`relative rounded-2xl border transition-all duration-200 ${
                      recordingState === "recording"
                        ? "flex items-center gap-3 px-3.5 py-2.5 md:px-4 md:py-3 border-primary/40 bg-primary/5 backdrop-blur-md"
                        : `flex flex-col md:flex-row md:items-end gap-2 md:gap-3 px-3 py-2.5 md:px-4 md:py-3 ${
                            msgMode === "internal"
                              ? "bg-amber-500/15 border-amber-500/35 dark:bg-amber-950/40 dark:border-amber-500/40 backdrop-blur-md"
                              : isDragging
                                ? "border-primary bg-primary/10 backdrop-blur-md"
                                : "bg-white/80 dark:bg-muted/40 border-border/70 backdrop-blur-md focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10 shadow-xs"
                          }`
                    }`}
                  >
                    {/* Popover de Respostas Rápidas ancorado acima do input */}
                    <AnimatePresence>
                      {showQuickMenu && (
                        <QuickResponsesPopover
                          isOpen={showQuickMenu}
                          onClose={() => setShowQuickMenu(false)}
                          onSelectResponse={selectQuickResponse}
                          quickResponses={quickResponses}
                          templates={templates || []}
                          slashFilterText={text.startsWith("/") ? text.slice(1) : ""}
                          canManageGlobalTemplates={canManageGlobalTemplates}
                          operatorName={operatorProfile.name}
                          customerName={activeChat.name}
                          onCreateIndividual={createTemplate}
                          onUpdateIndividual={updateTemplate}
                          onDeleteIndividual={deleteTemplate}
                          onCreateGlobal={async (response) => { await createQuickResponse({ ...response, description: response.description ?? "" }); }}
                          onUpdateGlobal={async (id, fields) => { await updateQuickResponse(id, fields); }}
                          onDeleteGlobal={async (id) => { await deleteQuickResponse(id); }}
                          onOpenFullManager={() => {
                            setShowQuickMenu(false);
                            const targetView = canManageGlobalTemplates ? "groups" : "wallet";
                            setRememberedTabForView(targetView, "templates");
                            setActiveView(targetView);
                          }}
                        />
                      )}
                    </AnimatePresence>

                    {/* Hidden file input */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept="*/*"
                      className="hidden"
                      onChange={(e) => {
                        const files = Array.from(e.target.files || []);
                        if (files.length > 0) setAttachments((prev) => appendUniqueFiles(prev, files));
                        e.target.value = "";
                      }}
                    />

                    {/* Recording: inline waveform */}
                    {recordingState === "recording" ? (
                      <>
                        <div className="flex items-center gap-[3px] shrink-0">
                          {[0.5, 0.9, 0.65, 1, 0.7, 1.15, 0.55, 0.85, 0.6].map((h, i) => (
                            <div
                              key={i}
                              className="w-[3px] rounded-full bg-primary animate-pulse"
                              style={{
                                height: `${h * 18}px`,
                                animationDelay: `${i * 75}ms`,
                                animationDuration: `${550 + i * 65}ms`,
                              }}
                            />
                          ))}
                        </div>
                        <span className="text-sm font-bold text-primary tabular-nums flex-1">
                          {fmtSec(recordingSeconds)}
                        </span>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              aria-label="Parar gravação de áudio"
                              onClick={stopRecording}
                              className="grid h-10 w-10 md:h-8 md:w-8 place-items-center rounded-xl bg-primary text-primary-foreground hover:opacity-90 transition shadow-soft cursor-pointer shrink-0"
                            >
                              <Square className="h-3.5 w-3.5 fill-current" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="top">Parar gravação</TooltipContent>
                        </Tooltip>
                        <motion.button
                          type="button"
                          aria-label="Concluir gravação de áudio"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={handleSend}
                          whileHover={{ scale: 1.06 }}
                          whileTap={{ scale: 0.94 }}
                          className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl transition cursor-pointer text-white hover:opacity-90 shadow-soft shrink-0 ${
                            msgMode === "internal" ? "bg-amber-500" : "bg-primary"
                          }`}
                        >
                          {msgMode === "internal" ? (
                            <Lock className="h-4 w-4" />
                          ) : (
                            <Send className="h-4 w-4" />
                          )}
                        </motion.button>
                      </>
                    ) : (
                      <>
                        <textarea
                          ref={inputRef}
                          data-tour="composer.text"
                          aria-label={
                            msgMode === "internal"
                              ? "Escrever nota interna"
                              : "Escrever mensagem"
                          }
                          placeholder={
                            msgMode === "internal"
                              ? "Escreva uma nota interna (visível apenas para vendedores)..."
                              : "Escreva sua mensagem... (digite '/' para respostas rápidas)"
                          }
                          value={text}
                          onChange={handleInputChange}
                          onKeyDown={handleKeyDown}
                          rows={1}
                          className="w-full md:flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none resize-none overflow-y-auto leading-relaxed py-1.5 md:py-2 max-h-[140px] md:max-h-[160px] min-h-[40px] md:min-h-[36px] scrollbar-thin"
                        />

                        {/* Barra de ações (2ª linha no mobile; alinhada à direita na mesma linha no desktop) */}
                        <div className="flex w-full md:w-auto items-center justify-between md:justify-end gap-1.5 md:gap-3 shrink-0 pt-1.5 md:pt-0 border-t border-border/40 md:border-t-0">
                          <div className="flex items-center gap-1 md:gap-3 md:h-9">
                            {/* Quick Template Icon */}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <motion.button
                                  type="button"
                                  aria-label="Respostas rápidas"
                                  data-tour="quick.open" data-quick-responses-trigger="true"
                                  onClick={() => setShowQuickMenu((prev) => !prev)}
                                  whileHover={{ scale: 1.15 }}
                                  whileTap={{ scale: 0.88 }}
                                  animate={{ rotate: showQuickMenu ? -15 : 0 }}
                                  className={`grid h-10 w-10 md:h-auto md:w-auto place-items-center rounded-xl md:rounded-none hover:bg-muted/60 md:hover:bg-transparent transition cursor-pointer ${
                                    showQuickMenu
                                      ? "text-primary"
                                      : msgMode === "internal"
                                        ? "text-amber-500 hover:text-amber-700"
                                        : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <Zap className="h-4.5 w-4.5" strokeWidth={2} />
                                </motion.button>
                              </TooltipTrigger>
                              <TooltipContent side="top">Respostas Rápidas</TooltipContent>
                            </Tooltip>
                            {/* Emoji Picker Trigger */}
                            <div className="relative flex items-center">
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <motion.button
                                    type="button"
                                    aria-label="Inserir emoji ou figurinha"
                                    data-tour="composer.emoji" onClick={() => setShowEmojiPicker((v) => !v)}
                                    whileHover={{ scale: 1.15 }}
                                    whileTap={{ scale: 0.88 }}
                                    animate={{ rotate: showEmojiPicker ? 15 : 0 }}
                                    className="grid h-10 w-10 md:h-auto md:w-auto place-items-center rounded-xl md:rounded-none hover:bg-muted/60 md:hover:bg-transparent text-muted-foreground hover:text-foreground cursor-pointer transition"
                                  >
                                    <Smile className="h-4.5 w-4.5" strokeWidth={1.75} />
                                  </motion.button>
                                </TooltipTrigger>
                                <TooltipContent side="top">Emojis</TooltipContent>
                              </Tooltip>
                              <AnimatePresence>
                                {showEmojiPicker && (
                                  <EmojiPicker
                                    onSelect={(emoji) => {
                                      setText((prev) => prev + emoji);
                                      inputRef.current?.focus();
                                    }}
                                    onClose={() => setShowEmojiPicker(false)}
                                    onSelectSticker={handleSendSticker}
                                  />
                                )}
                              </AnimatePresence>
                            </div>
                            {/* Attachment Button */}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <motion.button
                                  type="button"
                                  aria-label="Anexar arquivo"
                                  data-tour="composer.attachments" onClick={() => fileInputRef.current?.click()}
                                  whileHover={{ scale: 1.15 }}
                                  whileTap={{ scale: 0.88 }}
                                  className={`grid h-10 w-10 md:h-auto md:w-auto place-items-center rounded-xl md:rounded-none hover:bg-muted/60 md:hover:bg-transparent cursor-pointer transition relative ${
                                    attachments.length > 0
                                      ? "text-primary"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <Paperclip className="h-4.5 w-4.5" strokeWidth={1.75} />
                                  {attachments.length > 0 && (
                                    <span className="absolute top-0.5 right-0.5 md:-top-1.5 md:-right-1.5 h-3.5 w-3.5 grid place-items-center rounded-full bg-primary text-[8px] font-bold text-white">
                                      {attachments.length}
                                    </span>
                                  )}
                                </motion.button>
                              </TooltipTrigger>
                              <TooltipContent side="top">Anexar arquivo</TooltipContent>
                            </Tooltip>
                            {/* Mic button */}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <motion.button
                                  type="button"
                                  aria-label="Gravar áudio"
                                  data-tour="composer.record" onClick={startRecording}
                                  whileHover={{ scale: 1.15 }}
                                  whileTap={{ scale: 0.88 }}
                                  className="grid h-10 w-10 md:h-auto md:w-auto place-items-center rounded-xl md:rounded-none hover:bg-muted/60 md:hover:bg-transparent text-muted-foreground hover:text-primary transition cursor-pointer"
                                >
                                  <Mic className="h-4.5 w-4.5" strokeWidth={1.75} />
                                </motion.button>
                              </TooltipTrigger>
                              <TooltipContent side="top">Gravar áudio</TooltipContent>
                            </Tooltip>
                          </div>

                          {/* Send — always visible & immediately responsive */}
                          <motion.button
                            type="button"
                            aria-label={msgMode === "internal" ? "Salvar nota interna" : "Enviar mensagem"}
                            onMouseDown={(e) => {
                              // Impede que o clique do mouse tire o foco do campo de texto
                              e.preventDefault();
                            }}
                            onClick={handleSend}
                            whileHover={{ scale: 1.06 }}
                            whileTap={{ scale: 0.94 }}
                            className={`grid h-10 w-10 md:h-9 md:w-9 place-items-center rounded-xl transition cursor-pointer text-white hover:opacity-90 shadow-soft shrink-0 ${
                              msgMode === "internal" ? "bg-amber-500" : "bg-primary"
                            }`}
                          >
                            {msgMode === "internal" ? (
                              <Lock className="h-4 w-4" />
                            ) : (
                              <Send className="h-4 w-4" />
                            )}
                          </motion.button>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      ) : (() => {
        const canReactivateClosed = !isLookupReadOnly && (isOwner || canCapture);
        const canTransferClosed = !isLookupReadOnly && canTransfer;
        const canAnnotateClosed = !isLookupReadOnly && canSendInternalNotes && activeChat.id !== "valentina";
        return (
        <div className="px-2.5 pb-2.5 md:px-5 md:pb-5">
          <div className="mx-auto max-w-2xl space-y-2.5">
            {showInlineAnnotationComposer && canAnnotateClosed && (
              <InlineChatNoteComposer
                conversationId={activeChat.id}
                onClose={() => setShowInlineAnnotationComposer(false)}
              />
            )}
            <div className="rounded-xl border border-border/80 border-l-[6px] border-l-primary bg-card p-3.5 md:p-5 shadow-xs">
              <div className="flex items-start gap-2.5 md:gap-3.5">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <CheckCircle2 className="h-4.5 w-4.5" />
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-sm font-bold text-foreground">
                    {canReactivateClosed
                      ? "Atendimento Finalizado"
                      : "Histórico Finalizado (Somente Leitura)"}
                  </h4>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {canReactivateClosed
                      ? "Este atendimento foi encerrado. Você pode reiniciar uma nova conversa com o cliente ou transferir este contato para outro operador ou setor."
                      : "Este atendimento foi encerrado. Seu grupo possui acesso somente leitura a este histórico."}
                  </p>
                </div>
              </div>
              {(canReactivateClosed || canAnnotateClosed || canTransferClosed) && (
                <div className="mt-3 grid grid-cols-2 gap-2 md:pl-[42px] md:flex md:flex-wrap md:items-center md:gap-3 [&>button:first-child:nth-last-child(3)]:max-md:col-span-2 [&>button:only-child]:max-md:col-span-2">
                  {canReactivateClosed && (
                    <button
                      type="button"
                      disabled={choosingWhatsappNumber}
                      onClick={() => captureChat(activeChat.id)}
                      className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 max-md:bg-primary max-md:text-primary-foreground max-md:border-primary px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5 shrink-0 text-primary max-md:text-primary-foreground" />
                      <span>Reativar Atendimento</span>
                    </button>
                  )}
                  {canAnnotateClosed && (
                    <button
                      type="button"
                      data-chat-annotation-trigger="finalizados"
                      onClick={() => setShowInlineAnnotationComposer((prev) => !prev)}
                      className={`inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border px-2.5 md:px-4 py-2 text-xs font-semibold text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer ${
                        showInlineAnnotationComposer
                          ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                      }`}
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span>{showInlineAnnotationComposer ? "Fechar Anotação" : "Anotação"}</span>
                    </button>
                  )}
                  {canTransferClosed && (
                    <button
                      type="button"
                      onClick={() => setShowTransferModal(true)}
                      className="inline-flex min-h-11 md:min-h-0 items-center justify-center md:justify-start gap-2 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 md:px-4 py-2 text-xs font-semibold text-foreground text-center md:text-left leading-tight shadow-xs transition-colors cursor-pointer"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>Transferir Atendimento</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {activeMedia && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-xs transition-all duration-200 animate-in fade-in"
          onClick={() => setActiveMedia(null)}
        >
          {/* Close button */}
          <SystemTooltip content="Fechar">
            <button
              type="button"
              aria-label="Fechar visualização de mídia"
              className="absolute top-4 right-4 z-50 p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition-all cursor-pointer hover:scale-105 active:scale-95"
              onClick={() => setActiveMedia(null)}
            >
              <X className="h-6 w-6" />
            </button>
          </SystemTooltip>

          {/* Media container */}
          <div
            className="relative max-w-[90vw] max-h-[85vh] flex flex-col items-center justify-center animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {activeMedia.type === "image" ? (
              <ZoomableImageModal url={activeMedia.url} onClose={() => setActiveMedia(null)} />
            ) : (
              <video
                src={activeMedia.url}
                controls
                autoPlay
                className="max-w-full max-h-[80vh] rounded-xl shadow-2xl"
              />
            )}

            {/* Download Button */}
            <div className="mt-4 flex justify-center">
              <a
                href={activeMedia.url}
                download
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs border border-white/10 backdrop-blur-xs transition-all hover:scale-102 active:scale-98 cursor-pointer shadow-soft"
                onClick={(e) => e.stopPropagation()}
              >
                <Download className="h-4 w-4" />
                Baixar Mídia
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Marcação de Evidência Comercial */}
      {activeChat && (
        <MarkEvidenceModal
          isOpen={!!markingEvidenceMsg}
          onClose={() => setMarkingEvidenceMsg(null)}
          message={markingEvidenceMsg}
          conversationId={activeChat.id}
        />
      )}

      {/* Modal de Confirmação de Finalização de Atendimento */}
      <AnimatePresence>
        {showFinishConfirmModal && activeChat && (
          <div
            data-tour="chat.finish-confirm" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 select-none animate-in fade-in duration-150"
            onClick={() => setShowFinishConfirmModal(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Finalizar atendimento"
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ type: "spring", damping: 25, stiffness: 300 }}
              className="w-full max-w-md rounded-3xl bg-card border border-border p-5 sm:p-6 shadow-card flex flex-col gap-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-4">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary/10 border border-primary/20 text-primary">
                  <CheckCircle className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-extrabold text-foreground">
                    Finalizar Atendimento?
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Você está prestes a encerrar o atendimento com{" "}
                    <strong className="text-foreground font-bold">{activeChat.name}</strong>. A
                    conversa será movida para a aba de{" "}
                    <span className="text-primary font-semibold">Finalizados</span>.
                  </p>
                </div>
              </div>

              <div className="rounded-2xl bg-muted/40 border border-border p-3.5 flex items-center gap-3">
                <div className="h-2 w-2 rounded-full bg-emerald-500 shrink-0 animate-pulse" />
                <span className="text-[11px] text-muted-foreground font-medium">
                  Você poderá reativar ou transferir este atendimento a qualquer momento no
                  histórico.
                </span>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowFinishConfirmModal(false)}
                  className="h-10 rounded-xl border border-border bg-card px-4 text-xs font-bold text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                >
                  Continuar Atendendo
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowFinishConfirmModal(false);
                    finishChat(activeChat.id);
                  }}
                  className="h-10 rounded-xl bg-primary px-5 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft flex items-center gap-1.5"
                >
                  <CheckCircle className="h-4 w-4" />
                  Sim, Finalizar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Modal Explicativo da Janela de 24 Horas da Meta */}
      <Meta24hInfoModal isOpen={show24hInfoModal} onClose={() => setShow24hInfoModal(false)} />

      {/* Modal Unificado de Transferência de Atendimento */}
      <Dialog
        open={showTransferModal}
        onOpenChange={(isOpen) => {
          setShowTransferModal(isOpen);
          if (!isOpen) {
            setTransferModalSearch("");
            setSelectedModalSectorId(null);
            setHighlightedModalOpId(null);
            setModalInitialMeta(null);
          }
        }}
      >
        <DialogContent
          data-tour="chat.transfer"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (isEditableKeyboardTarget(e.target)) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = stepActiveItem({
                items: sortedModalOperators,
                direction: e.key === "ArrowDown" ? 1 : -1,
                currentActiveId: highlightedModalOpId,
              });
              if (next) {
                setHighlightedModalOpId(next.id);
                setModalInitialMeta(null);
                scrollOpRowIntoContainer(transferModalListRef.current, next.id);
              }
              return;
            }
            if (e.key === "Enter" && highlightedModalOpId) {
              const targetOp = sortedModalOperators.find((op) => op.id === highlightedModalOpId);
              if (targetOp) {
                e.preventDefault();
                void executeModalOperatorTransfer(targetOp);
              }
              return;
            }
            const initialKey = extractInitialKeyFromKeyboardEvent(e);
            if (initialKey) {
              e.preventDefault();
              handleCycleModalInitial(initialKey);
            }
          }}
          className="flex flex-col w-[calc(100vw-16px)] max-w-[calc(100vw-16px)] sm:w-full sm:max-w-md max-h-[88dvh] min-w-0 overflow-hidden p-4 sm:p-5 gap-3 bg-card text-foreground border border-border shadow-2xl [&>button:last-child]:h-10 [&>button:last-child]:w-10 [&>button:last-child]:sm:h-7 [&>button:last-child]:sm:w-7 [&>button:last-child]:grid [&>button:last-child]:place-items-center [&>button:last-child]:right-3 [&>button:last-child]:top-3"
        >
          <DialogHeader className="text-left pr-10 min-w-0 shrink-0">
            <DialogTitle className="flex items-center gap-2 text-sm font-bold min-w-0">
              <ArrowRightLeft className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate">Transferir Atendimento</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground whitespace-normal break-words text-left">
              Selecione o operador responsável para transferir a conversa com{" "}
              <strong className="text-foreground">{activeChat?.name}</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-1 flex-1 min-h-0 min-w-0 overflow-y-auto space-y-2.5 pr-0.5 scrollbar-thin">
            {activeChat && (
              <div className="w-full max-w-full min-w-0 overflow-hidden [&_button]:w-full [&_button]:max-w-full [&_button]:min-w-0 [&_button]:max-md:min-h-10 [&_button]:max-md:h-auto [&_button]:max-md:py-2 [&_button>span]:min-w-0 [&_button>span]:flex-1 [&_button>span]:max-md:whitespace-normal [&_button>span]:max-md:break-words [&_button>span]:max-md:line-clamp-2 [&_button>span]:text-left [&>div>span:last-child]:whitespace-normal [&>div>span:last-child]:break-words">
                <ConversationDealTransferContext conversationId={activeChat.id} onChange={setTransferDealSelection} />
              </div>
            )}
            <div className="relative min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <input
                aria-label="Buscar operador por nome"
                value={transferModalSearch}
                onChange={(e) => {
                  setTransferModalSearch(e.target.value);
                  setHighlightedModalOpId(null);
                  setModalInitialMeta(null);
                }}
                placeholder="Buscar operador por nome..."
                className="h-10 md:h-8.5 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary/60 focus:ring-1 focus:ring-primary/20"
              />
            </div>

            {sortedTransferSectors.length > 0 && (
              <div className="flex flex-wrap gap-1.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedModalSectorId(null);
                    setHighlightedModalOpId(null);
                    setModalInitialMeta(null);
                  }}
                  className={`inline-flex min-h-9 md:min-h-0 items-center justify-center rounded-full px-3 md:px-2.5 py-1.5 md:py-1 text-[11px] md:text-[10px] font-bold transition cursor-pointer ${
                    selectedModalSectorId === null
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/80"
                  }`}
                >
                  Todos os setores
                </button>
                {sortedTransferSectors.map((sec) => {
                  const active = selectedModalSectorId === sec.id;
                  return (
                    <button
                      type="button"
                      key={sec.id}
                      onClick={() => {
                        setSelectedModalSectorId(active ? null : sec.id);
                        setHighlightedModalOpId(null);
                        setModalInitialMeta(null);
                      }}
                      className={`inline-flex min-h-9 md:min-h-0 items-center justify-center rounded-full px-3 md:px-2.5 py-1.5 md:py-1 text-[11px] md:text-[10px] font-bold transition cursor-pointer ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-muted/80"
                      }`}
                    >
                      {sec.name}
                    </button>
                  );
                })}
              </div>
            )}

            {sortedModalOperators.length > 0 && (
              <div className="w-full max-w-full min-w-0 [&_button]:max-md:min-h-8 [&_button]:max-md:min-w-8 [&_button]:max-md:h-8 [&_button]:max-md:px-2 [&_button]:max-md:text-[11px]">
                <OperatorInitialQuickBar
                  initials={modalInitials}
                  activeLetter={
                    highlightedModalOpId
                      ? normalizeInitialLetter(
                          sortedModalOperators.find((op) => op.id === highlightedModalOpId)?.name,
                        )
                      : null
                  }
                  matchMeta={modalInitialMeta}
                  onSelectLetter={handleCycleModalInitial}
                />
              </div>
            )}

            <div
              ref={transferModalListRef}
              className="max-h-64 overflow-y-auto space-y-3 pr-1 scrollbar-thin min-w-0"
            >
              {/* Seção Operadores */}
              <div className="min-w-0">
                <div className="px-1 py-1 text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider mb-1 truncate">
                  {selectedModalSector
                    ? `Operadores em ${selectedModalSector.name} (A–Z)`
                    : "Operadores (A–Z)"}
                </div>
                <div className="space-y-1">
                  {sortedModalOperators.map((op) => {
                    const isHighlighted = op.id === highlightedModalOpId;
                    return (
                      <button
                        key={op.id}
                        type="button"
                        data-transfer-op-id={op.id}
                        onClick={() => void executeModalOperatorTransfer(op)}
                        disabled={transferModalSubmitting}
                        className={`flex w-full min-h-11 md:min-h-0 min-w-0 items-center justify-between gap-2 rounded-lg p-2 text-left transition cursor-pointer disabled:opacity-50 ${
                          isHighlighted
                            ? "bg-primary/15 ring-1 ring-primary/40 shadow-2xs"
                            : "hover:bg-muted/80"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <OperatorAvatarWithInitial
                            name={op.name}
                            avatar={op.avatar}
                            sizeClassName="h-7 w-7 text-[11px]"
                            highlighted={isHighlighted}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-foreground">
                              {op.name}
                            </div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {(op as any).role === "admin" ? "Administrador" : "Operador"}
                            </div>
                          </div>
                        </div>
                        <span className="text-[10px] font-bold text-primary flex items-center gap-1 shrink-0">
                          {transferModalSubmitting ? (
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
                  {sortedModalOperators.length === 0 && (
                    <div className="py-2 text-center text-xs text-muted-foreground italic">
                      Nenhum operador encontrado
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Pop-up de Ação / Transferência na Negociação Atual ao Transferir Conversa */}
      <ChatTransferDealActionModal
        open={Boolean(pendingTransferIntent)}
        intent={pendingTransferIntent}
        onClose={() => setPendingTransferIntent(null)}
      />

      {/* Menu de Contexto (botão direito) em mensagens e mídias */}
      <MessageContextMenu
        menu={messageContextMenu}
        isExpanded={Boolean(messageContextMenu && expandedMsgId === messageContextMenu.messageId)}
        showInfoOption={!contextMenuMessage?.isInternalNote}
        downloadMedia={contextMenuDownloadMedia}
        onToggleInfo={handleToggleMessageInfo}
        onDownloadMedia={(media) => void handleDownloadContextMedia(media)}
        onClose={handleCloseMessageContextMenu}
      />
    </motion.section>
  );
}
